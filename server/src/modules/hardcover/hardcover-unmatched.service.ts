import {
  isAudioFormat,
  type HardcoverUnmatchedBook,
  type HardcoverUnmatchedBooksCounts,
  type HardcoverUnmatchedBooksResponse,
  type HardcoverUnmatchedShelfStatus,
} from '@bookorbit/types';
import { Injectable, Logger } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { titlesCompatibleForWork } from '../../common/utils/work-title.utils';
import { LibraryService } from '../library/library.service';
import { HARDCOVER_STATUS } from './hardcover.constants';
import { HardcoverClientService } from './hardcover-client.service';
import { parseHardcoverBookId } from './hardcover-id.utils';
import { HardcoverImportFuzzyIndex } from './hardcover-import-fuzzy-index';
import { type HardcoverCompletedUserBookAttempt, type HardcoverImportLocalBook, HardcoverRepository } from './hardcover.repository';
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
      date_added
      updated_at
      reviewed_at
      user_book_reads {
        finished_at
      }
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

interface HardcoverShelfUserBookRead {
  finished_at?: string | null;
}

interface HardcoverShelfUserBook {
  id: number;
  book_id: number;
  edition_id: number | null;
  status_id: number;
  rating?: number | null;
  date_added?: string | null;
  updated_at?: string | null;
  reviewed_at?: string | null;
  user_book_reads?: HardcoverShelfUserBookRead[] | null;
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
  /** Hardcover ids that only arrived via title_author state links (eligible for counting-time rejection). */
  titleAuthorHardcoverIds: Set<number>;
  byHardcoverSlug: Map<string, HardcoverImportLocalBook[]>;
  byIsbn: Map<string, HardcoverImportLocalBook[]>;
  byBookId: Map<number, HardcoverImportLocalBook>;
  /** Completed Hardcover user-book attempt stamps → local copies (counting coverage only). */
  byUserBookId: Map<number, HardcoverImportLocalBook[]>;
  readLinkGroupIds: Set<number>;
  fuzzy: HardcoverImportFuzzyIndex;
}

type MatchMode = 'shelf' | 'counting';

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
        unmatchedCounts: { ...EMPTY_COUNTS },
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
      unmatchedCounts: { ...EMPTY_COUNTS },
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

    // Unlocked libraries only may set matchedBookId (In Library). Locked private libraries must
    // never reveal ownership on the shelf, but they still count as matched for Completed dedup.
    const [hardcoverBooks, unlockedLibraryIds, matchLibraryIds] = await Promise.all([
      this.fetchAllUserBooks(user.id, token),
      this.libraryService.findAccessibleLibraryIds(user, true),
      this.libraryService.findAccessibleLibraryIds(user, false),
    ]);

    const [unlockedIndexes, lockedInclusiveIndexes] = await Promise.all([
      this.buildIndexesForLibraries(user.id, unlockedLibraryIds),
      sameLibraryIds(unlockedLibraryIds, matchLibraryIds) ? Promise.resolve(null) : this.buildIndexesForLibraries(user.id, matchLibraryIds),
    ]);

    const shelfBooks: HardcoverUnmatchedBook[] = [];
    const unmatchedBooks: HardcoverUnmatchedBook[] = [];
    for (const hardcoverBook of hardcoverBooks) {
      const status = STATUS_MAP[hardcoverBook.status_id];
      if (!status) continue;

      const shelfMatch = await this.findLocalMatch(hardcoverBook, unlockedIndexes, 'shelf');
      const countingUnlocked = await this.findLocalMatches(hardcoverBook, unlockedIndexes, 'counting');
      const countingLocked = lockedInclusiveIndexes != null ? await this.findLocalMatches(hardcoverBook, lockedInclusiveIndexes, 'counting') : [];

      // Completed dedup: a Hardcover Read whose only local copies are unread still counts as
      // Hardcover-only. Matches inside locked private libraries never do (ownership stays silent).
      const matchedToCompletedWork =
        countingUnlocked.some(
          (book) => book.status === 'read' || (book.linkGroupId != null && unlockedIndexes.readLinkGroupIds.has(book.linkGroupId)),
        ) ||
        countingLocked.some(
          (book) => book.status === 'read' || (book.linkGroupId != null && (lockedInclusiveIndexes?.readLinkGroupIds.has(book.linkGroupId) ?? false)),
        );
      const matchedInPrivateOnly = countingUnlocked.length === 0 && countingLocked.length > 0;

      const shelfBook = this.toShelfBook(hardcoverBook, status, shelfMatch?.bookId ?? null);
      shelfBooks.push(shelfBook);
      if (!matchedToCompletedWork && !matchedInPrivateOnly) unmatchedBooks.push(shelfBook);
    }

    const counts = countByStatus(shelfBooks);
    const unmatchedCounts = countByStatus(unmatchedBooks);
    const cachedAt = new Date().toISOString();
    return {
      state: shelfBooks.length === 0 ? 'empty' : 'ready',
      books: shelfBooks,
      counts,
      unmatchedCounts,
      cachedAt,
      stale: false,
      error: null,
    };
  }

  private async buildIndexesForLibraries(userId: number, libraryIds: number[]): Promise<LocalIndexes> {
    const localBooks = await this.repo.findImportCandidateBooks(userId, libraryIds, undefined);
    const [states, attempts] = await Promise.all([
      this.repo.findBookStatesByBookIds(
        userId,
        localBooks.map((book) => book.bookId),
      ),
      this.repo.findCompletedHardcoverUserBookAttempts(userId, libraryIds),
    ]);
    return this.buildIndexes(localBooks, states, attempts);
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
    attempts: HardcoverCompletedUserBookAttempt[],
  ): LocalIndexes {
    const indexes: LocalIndexes = {
      byHardcoverId: new Map(),
      titleAuthorHardcoverIds: new Set(),
      byHardcoverSlug: new Map(),
      byIsbn: new Map(),
      byBookId: new Map(books.map((book) => [book.bookId, book])),
      byUserBookId: new Map(),
      readLinkGroupIds: new Set(),
      fuzzy: new HardcoverImportFuzzyIndex(books),
    };

    for (const book of books) {
      if (book.status === 'read' && book.linkGroupId != null) indexes.readLinkGroupIds.add(book.linkGroupId);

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
      const book = indexes.byBookId.get(state.bookId);
      if (book && state.hardcoverBookId != null && !state.matchError) {
        pushUnique(indexes.byHardcoverId, state.hardcoverBookId, book);
        if (state.matchMethod === 'title_author') indexes.titleAuthorHardcoverIds.add(state.hardcoverBookId);
      }
    }

    for (const attempt of attempts) {
      const book = indexes.byBookId.get(attempt.bookId);
      if (book) pushUnique(indexes.byUserBookId, attempt.hardcoverUserBookId, book);
    }

    return indexes;
  }

  private async findLocalMatch(
    hardcoverBook: HardcoverShelfUserBook,
    indexes: LocalIndexes,
    mode: MatchMode,
  ): Promise<HardcoverImportLocalBook | null> {
    const matches = await this.findLocalMatches(hardcoverBook, indexes, mode);
    return preferCandidate(matches);
  }

  private async findLocalMatches(hardcoverBook: HardcoverShelfUserBook, indexes: LocalIndexes, mode: MatchMode): Promise<HardcoverImportLocalBook[]> {
    const hardcoverTitle = hardcoverBook.book?.title ?? null;

    const byId = indexes.byHardcoverId.get(hardcoverBook.book_id) ?? [];
    if (byId.length > 0) {
      if (mode === 'shelf') return uniqueBooks(byId);
      // Counting: drop obviously wrong stored title_author links, then keep searching.
      const plausible = indexes.titleAuthorHardcoverIds.has(hardcoverBook.book_id)
        ? byId.filter((book) => titlesCompatibleForWork(hardcoverTitle, book.title))
        : byId;
      if (plausible.length > 0) return uniqueBooks(plausible);
    }

    // Counting only: a completed user-book attempt is explicit coverage even when fuzzy ties or
    // bare-subtitle editions would otherwise miss the local copy (and after wrong title_author links).
    if (mode === 'counting') {
      const byAttempt = indexes.byUserBookId.get(hardcoverBook.id) ?? [];
      if (byAttempt.length > 0) return uniqueBooks(byAttempt);
    }

    const slug = hardcoverBook.book?.slug ? normalizeSlug(hardcoverBook.book.slug) : null;
    const bySlug = slug ? (indexes.byHardcoverSlug.get(slug) ?? []) : [];
    if (bySlug.length > 0) return uniqueBooks(bySlug);

    const isbnCandidates = [hardcoverBook.edition?.isbn_13, hardcoverBook.edition?.isbn_10]
      .map(normalizeIsbn)
      .filter((isbn): isbn is string => Boolean(isbn));
    for (const isbn of isbnCandidates) {
      const byIsbn = indexes.byIsbn.get(isbn) ?? [];
      if (byIsbn.length > 0) return uniqueBooks(byIsbn);
    }

    const authors = extractHardcoverAuthors(hardcoverBook.book?.cached_contributors);
    if (mode === 'counting') {
      const countingMatches = await indexes.fuzzy.findCountingMatches(hardcoverTitle, authors);
      return uniqueBooks(countingMatches.map((match) => match.book).filter((book) => titlesCompatibleForWork(hardcoverTitle, book.title)));
    }

    const titleMatch = await indexes.fuzzy.findMatch(hardcoverTitle, authors);
    if (!titleMatch) return [];
    // Fuzzy index strips after ':' which collapses series mates; require a work-compatible title.
    if (!titlesCompatibleForWork(hardcoverTitle, titleMatch.book.title)) return [];
    return [titleMatch.book];
  }

  private toShelfBook(
    hardcoverBook: HardcoverShelfUserBook,
    status: HardcoverUnmatchedShelfStatus,
    matchedBookId: number | null,
  ): HardcoverUnmatchedBook {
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
      dateAdded: normalizeDateField(hardcoverBook.date_added),
      updatedAt: normalizeDateField(hardcoverBook.updated_at),
      dateRead: latestFinishedAt(hardcoverBook.user_book_reads),
      reviewedAt: normalizeDateField(hardcoverBook.reviewed_at),
      matchedBookId,
    };
  }
}

function countByStatus(books: HardcoverUnmatchedBook[]): HardcoverUnmatchedBooksCounts {
  const counts: HardcoverUnmatchedBooksCounts = { ...EMPTY_COUNTS };
  counts.all = books.length;
  for (const book of books) counts[book.status] += 1;
  return counts;
}

function sameLibraryIds(left: number[], right: number[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((id) => rightSet.has(id));
}

function uniqueBooks(candidates: HardcoverImportLocalBook[]): HardcoverImportLocalBook[] {
  const unique = new Map(candidates.map((book) => [book.bookId, book]));
  return [...unique.values()];
}

/**
 * Prefer a locally completed copy for In Library, then an ebook over an audiobook, then the
 * lowest id. Tied ebook/audiobook copies used to clear matchedBookId entirely.
 */
function preferCandidate(candidates: HardcoverImportLocalBook[]): HardcoverImportLocalBook | null {
  if (candidates.length === 0) return null;
  return [...candidates].sort((left, right) => {
    const leftRead = left.status === 'read' ? 0 : 1;
    const rightRead = right.status === 'read' ? 0 : 1;
    if (leftRead !== rightRead) return leftRead - rightRead;
    const leftAudio = left.primaryFileFormat != null && isAudioFormat(left.primaryFileFormat) ? 1 : 0;
    const rightAudio = right.primaryFileFormat != null && isAudioFormat(right.primaryFileFormat) ? 1 : 0;
    if (leftAudio !== rightAudio) return leftAudio - rightAudio;
    return left.bookId - right.bookId;
  })[0]!;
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

function normalizeDateField(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseComparableDate(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function latestFinishedAt(reads: HardcoverShelfUserBookRead[] | null | undefined): string | null {
  if (!Array.isArray(reads) || reads.length === 0) return null;

  let bestRaw: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;

  for (const read of reads) {
    const raw = normalizeDateField(read?.finished_at);
    if (!raw) continue;
    const ms = parseComparableDate(raw);
    if (ms == null) continue;
    if (ms > bestMs) {
      bestMs = ms;
      bestRaw = raw;
    }
  }

  return bestRaw;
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
