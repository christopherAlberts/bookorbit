import {
  type HardcoverUnmatchedBook,
  type HardcoverUnmatchedBooksCounts,
  type HardcoverUnmatchedBooksResponse,
  type HardcoverUnmatchedShelfStatus,
} from '@bookorbit/types';
import { Injectable, Logger } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { LibraryService } from '../library/library.service';
import { HARDCOVER_STATUS } from './hardcover.constants';
import { HardcoverClientService } from './hardcover-client.service';
import { parseHardcoverBookId } from './hardcover-id.utils';
import { HardcoverImportFuzzyIndex } from './hardcover-import-fuzzy-index';
import { type HardcoverImportLocalBook, HardcoverRepository } from './hardcover.repository';
import { HardcoverSettingsService } from './hardcover-settings.service';
import { HardcoverUnmatchedCache } from './hardcover-unmatched.cache';

const PAGE_SIZE = 100;
const HARDCOVER_BOOK_URL_PREFIX = 'https://hardcover.app/books/';

const STATUS_MAP: Record<number, HardcoverUnmatchedShelfStatus> = {
  [HARDCOVER_STATUS.WANT_TO_READ]: 'want_to_read',
  [HARDCOVER_STATUS.CURRENTLY_READING]: 'reading',
  [HARDCOVER_STATUS.READ]: 'read',
  [HARDCOVER_STATUS.PAUSED]: 'on_hold',
  [HARDCOVER_STATUS.DNF]: 'abandoned',
};

const USER_BOOKS_QUERY = `
query UnmatchedShelfUserBooks($limit: Int!, $offset: Int!) {
  me {
    user_books(limit: $limit, offset: $offset, order_by: { updated_at: desc }) {
      id
      book_id
      edition_id
      status_id
      rating
      book {
        id
        title
        slug
        release_year
        cached_contributors
        image {
          url
        }
      }
      edition {
        id
        isbn_10
        isbn_13
        image {
          url
        }
      }
    }
  }
}`;

interface HardcoverShelfGraphQLResult {
  me?: Array<{
    user_books?: HardcoverShelfUserBook[];
  }>;
}

interface HardcoverShelfUserBook {
  id: number;
  book_id: number;
  edition_id: number | null;
  status_id: number;
  rating?: number | null;
  book?: {
    id: number;
    title?: string | null;
    slug?: string | null;
    release_year?: number | null;
    cached_contributors?: unknown;
    image?: { url?: string | null } | null;
  } | null;
  edition?: {
    id: number;
    isbn_10?: string | null;
    isbn_13?: string | null;
    image?: { url?: string | null } | null;
  } | null;
}

interface LocalIndexes {
  byHardcoverId: Map<number, HardcoverImportLocalBook[]>;
  byHardcoverSlug: Map<string, HardcoverImportLocalBook[]>;
  byIsbn: Map<string, HardcoverImportLocalBook[]>;
  fuzzy: HardcoverImportFuzzyIndex;
  linkedHardcoverIds: Set<number>;
}

const EMPTY_COUNTS: HardcoverUnmatchedBooksCounts = {
  all: 0,
  want_to_read: 0,
  reading: 0,
  read: 0,
  on_hold: 0,
  abandoned: 0,
};

@Injectable()
export class HardcoverUnmatchedService {
  private readonly logger = new Logger(HardcoverUnmatchedService.name);

  constructor(
    private readonly repo: HardcoverRepository,
    private readonly client: HardcoverClientService,
    private readonly settingsService: HardcoverSettingsService,
    private readonly libraryService: LibraryService,
    private readonly cache: HardcoverUnmatchedCache,
  ) {}

  async getUnmatchedBooks(user: RequestUser, refresh = false): Promise<HardcoverUnmatchedBooksResponse> {
    const startedAt = Date.now();
    this.logger.log(`[hardcover.unmatched_shelf] [start] userId=${user.id} refresh=${refresh} - unmatched shelf started`);

    try {
      const settings = await this.settingsService.getSettings(user.id);
      if (!settings.tokenConfigured) {
        const response = this.staticState('unconfigured');
        this.logger.log(
          `[hardcover.unmatched_shelf] [end] userId=${user.id} refresh=${refresh} durationMs=${Date.now() - startedAt} state=unconfigured - unmatched shelf completed`,
        );
        return response;
      }
      if (!settings.effectiveEnabled) {
        const state = settings.disabledReason === 'user_disabled' ? 'disabled' : 'unconfigured';
        const response = this.staticState(state);
        this.logger.log(
          `[hardcover.unmatched_shelf] [end] userId=${user.id} refresh=${refresh} durationMs=${Date.now() - startedAt} state=${state} - unmatched shelf completed`,
        );
        return response;
      }

      if (refresh) this.cache.forgetLive(user.id);

      const response = await this.cache.getLive(user.id, () => this.loadFresh(user));
      this.cache.remember(user.id, response);
      this.logger.log(
        `[hardcover.unmatched_shelf] [end] userId=${user.id} refresh=${refresh} durationMs=${Date.now() - startedAt} state=${response.state} bookCount=${response.books.length} stale=${response.stale} - unmatched shelf completed`,
      );
      return response;
    } catch (err) {
      const errorClass = err instanceof Error ? err.constructor.name : 'Error';
      const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[hardcover.unmatched_shelf] [fail] userId=${user.id} refresh=${refresh} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${error}" - unmatched shelf failed`,
      );

      const lastGood = this.cache.getLastGood(user.id);
      if (lastGood) {
        return {
          ...lastGood,
          stale: true,
          error: 'Hardcover is temporarily unavailable. Showing cached results.',
        };
      }

      return {
        state: 'error',
        books: [],
        counts: { ...EMPTY_COUNTS },
        cachedAt: null,
        stale: false,
        error: 'Hardcover is temporarily unavailable.',
      };
    }
  }

  invalidateUser(userId: number): void {
    this.cache.invalidateUser(userId);
  }

  private staticState(state: 'unconfigured' | 'disabled'): HardcoverUnmatchedBooksResponse {
    return {
      state,
      books: [],
      counts: { ...EMPTY_COUNTS },
      cachedAt: null,
      stale: false,
      error: null,
    };
  }

  private async loadFresh(user: RequestUser): Promise<HardcoverUnmatchedBooksResponse> {
    const token = await this.settingsService.getTokenForUser(user.id);
    if (!token) {
      // Race with disconnect / disable between the settings check and the load.
      return this.staticState('unconfigured');
    }

    const [hardcoverBooks, linkedHardcoverIds, matchingLibraryIds] = await Promise.all([
      this.fetchAllUserBooks(user.id, token),
      this.repo.findLinkedHardcoverBookIds(user.id),
      // Include password-protected libraries even while locked so privately owned
      // titles are silently treated as matched without exposing them on the shelf.
      this.libraryService.findAccessibleLibraryIds(user, false),
    ]);

    const localBooks = await this.repo.findImportCandidateBooks(user.id, matchingLibraryIds, undefined);
    const states = await this.repo.findBookStatesByBookIds(
      user.id,
      localBooks.map((book) => book.bookId),
    );
    const indexes = this.buildIndexes(localBooks, states, linkedHardcoverIds);

    const unmatched: HardcoverUnmatchedBook[] = [];
    for (const hardcoverBook of hardcoverBooks) {
      const status = STATUS_MAP[hardcoverBook.status_id];
      if (!status) continue;
      if (await this.isMatchedLocally(hardcoverBook, indexes)) continue;
      unmatched.push(this.toShelfBook(hardcoverBook, status));
    }

    const counts = countByStatus(unmatched);
    const cachedAt = new Date().toISOString();
    return {
      state: unmatched.length === 0 ? 'empty' : 'ready',
      books: unmatched,
      counts,
      cachedAt,
      stale: false,
      error: null,
    };
  }

  private async fetchAllUserBooks(userId: number, token: string): Promise<HardcoverShelfUserBook[]> {
    const rows: HardcoverShelfUserBook[] = [];
    let offset = 0;

    while (true) {
      const data = await this.client.query<HardcoverShelfGraphQLResult>(userId, token, USER_BOOKS_QUERY, {
        limit: PAGE_SIZE,
        offset,
      });
      const page = data.me?.[0]?.user_books ?? [];
      rows.push(...page);
      if (page.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }

    return rows;
  }

  private buildIndexes(
    books: HardcoverImportLocalBook[],
    states: Array<Awaited<ReturnType<HardcoverRepository['findBookState']>>>,
    linkedHardcoverIds: number[],
  ): LocalIndexes {
    const indexes: LocalIndexes = {
      byHardcoverId: new Map(),
      byHardcoverSlug: new Map(),
      byIsbn: new Map(),
      fuzzy: new HardcoverImportFuzzyIndex(books),
      linkedHardcoverIds: new Set(linkedHardcoverIds),
    };
    const booksById = new Map(books.map((book) => [book.bookId, book]));

    for (const book of books) {
      const metadataId = book.hardcoverMetadataId?.trim();
      if (metadataId) {
        const numericId = parseHardcoverBookId(metadataId);
        if (numericId != null) pushUnique(indexes.byHardcoverId, numericId, book);
        else pushUnique(indexes.byHardcoverSlug, normalizeSlug(metadataId), book);
      }

      for (const isbn of [book.isbn13, book.isbn10]) {
        const normalized = normalizeIsbn(isbn);
        if (normalized) pushUnique(indexes.byIsbn, normalized, book);
      }
    }

    for (const state of states) {
      if (!state) continue;
      const book = booksById.get(state.bookId);
      if (book && state.hardcoverBookId != null && !state.matchError) {
        pushUnique(indexes.byHardcoverId, state.hardcoverBookId, book);
        indexes.linkedHardcoverIds.add(state.hardcoverBookId);
      }
    }

    return indexes;
  }

  private async isMatchedLocally(hardcoverBook: HardcoverShelfUserBook, indexes: LocalIndexes): Promise<boolean> {
    if (indexes.linkedHardcoverIds.has(hardcoverBook.book_id)) return true;

    if (uniqueCandidate(indexes.byHardcoverId.get(hardcoverBook.book_id))) return true;

    const slug = hardcoverBook.book?.slug ? normalizeSlug(hardcoverBook.book.slug) : null;
    if (slug && uniqueCandidate(indexes.byHardcoverSlug.get(slug))) return true;

    const isbnCandidates = [hardcoverBook.edition?.isbn_13, hardcoverBook.edition?.isbn_10]
      .map(normalizeIsbn)
      .filter((isbn): isbn is string => Boolean(isbn));
    for (const isbn of isbnCandidates) {
      if (uniqueCandidate(indexes.byIsbn.get(isbn))) return true;
    }

    const authors = extractHardcoverAuthors(hardcoverBook.book?.cached_contributors);
    const titleMatch = await indexes.fuzzy.findMatch(hardcoverBook.book?.title ?? null, authors);
    return titleMatch != null;
  }

  private toShelfBook(hardcoverBook: HardcoverShelfUserBook, status: HardcoverUnmatchedShelfStatus): HardcoverUnmatchedBook {
    const slug = hardcoverBook.book?.slug?.trim() || null;
    const coverUrl = hardcoverBook.edition?.image?.url?.trim() || hardcoverBook.book?.image?.url?.trim() || null;
    const rating = typeof hardcoverBook.rating === 'number' && Number.isFinite(hardcoverBook.rating) ? hardcoverBook.rating : null;
    const releaseYear =
      typeof hardcoverBook.book?.release_year === 'number' && Number.isFinite(hardcoverBook.book.release_year)
        ? hardcoverBook.book.release_year
        : null;

    return {
      hardcoverBookId: hardcoverBook.book_id,
      hardcoverUserBookId: hardcoverBook.id,
      title: hardcoverBook.book?.title ?? null,
      authors: extractHardcoverAuthors(hardcoverBook.book?.cached_contributors),
      coverUrl,
      status,
      rating,
      releaseYear,
      slug,
      url: slug ? `${HARDCOVER_BOOK_URL_PREFIX}${encodeURIComponent(slug)}` : `${HARDCOVER_BOOK_URL_PREFIX}${hardcoverBook.book_id}`,
    };
  }
}

function countByStatus(books: HardcoverUnmatchedBook[]): HardcoverUnmatchedBooksCounts {
  const counts: HardcoverUnmatchedBooksCounts = { ...EMPTY_COUNTS };
  counts.all = books.length;
  for (const book of books) counts[book.status] += 1;
  return counts;
}

function uniqueCandidate(candidates: HardcoverImportLocalBook[] | undefined): HardcoverImportLocalBook | null {
  if (!candidates || candidates.length === 0) return null;
  const unique = new Map(candidates.map((book) => [book.bookId, book]));
  if (unique.size !== 1) return null;
  return unique.values().next().value ?? null;
}

function pushUnique<K>(map: Map<K, HardcoverImportLocalBook[]>, key: K, book: HardcoverImportLocalBook): void {
  const current = map.get(key);
  if (!current) {
    map.set(key, [book]);
    return;
  }
  if (!current.some((candidate) => candidate.bookId === book.bookId)) current.push(book);
}

function normalizeIsbn(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.replace(/[^0-9X]/gi, '').toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

function normalizeSlug(value: string): string {
  return value.trim().toLowerCase();
}

function extractHardcoverAuthors(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const authors: string[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const author = 'author' in entry ? (entry as { author?: unknown }).author : null;
    if (author && typeof author === 'object' && 'name' in author && typeof (author as { name?: unknown }).name === 'string') {
      authors.push((author as { name: string }).name.trim());
      continue;
    }
    if ('name' in entry && typeof (entry as { name?: unknown }).name === 'string') {
      authors.push((entry as { name: string }).name.trim());
    }
  }
  return authors.filter((author) => author.length > 0);
}
