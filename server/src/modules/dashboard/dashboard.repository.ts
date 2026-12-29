import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, max, min, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BOOK_FORMATS, isAudioFormat, type ContentFilterRules, type ReadStatus } from '@bookorbit/types';

import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import * as schema from '../../db/schema';
import {
  authors,
  audiobookProgress,
  bookAuthors,
  bookFiles,
  bookLinks,
  bookMetadata,
  books,
  hardcoverBookState,
  readingAttempts,
  readingProgress,
  readingSessions,
  userBookStatus,
} from '../../db/schema';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { excludeAudioOnlyBooks } from '../../common/utils/audio-only-book-sql.utils';
import { seriesIndexSortKey, seriesOrderRank, seriesVolumeSortKey } from '../../common/utils/series-index-sql.utils';
import { seriesUnitRank } from '../../common/utils/series-unit.utils';
import { parseHardcoverUserBookExternalId } from '../hardcover/hardcover-user-book-external-id';
import { countLocalCompletedWorks, type CompletedCountHardcoverAttempt, type CompletedCountLocalBook } from './completed-works';

type Db = NodePgDatabase<typeof schema>;
type UpNextInSeriesRow = { id: number };
/** Narrows a shelf's selection for a reader whose device cannot play audio. Absent keeps every book. */
export interface ScrollerSelectionOptions {
  excludeAudioOnly?: boolean;
}
type RandomCandidateRow = { sampleIndex: number; id: number };
const AUDIO_FORMATS = BOOK_FORMATS.filter(isAudioFormat);
const CONTINUE_SCROLLER_EXCLUDED_READ_STATUSES = ['unread', 'read', 'skimmed', 'abandoned'] as const satisfies readonly ReadStatus[];
const DISCOVERY_EXCLUDED_READ_STATUSES = ['reading', 'rereading', 'on_hold', 'read', 'skimmed', 'abandoned'] as const satisfies readonly ReadStatus[];
// Three independent pivots per requested row tolerate moderate collisions from
// sparse eligibility. The ceiling prevents large requests from multiplying probes.
const RANDOM_PIVOT_MULTIPLIER = 3;
const RANDOM_MAX_PIVOTS = 60;
// books.id is serial (int4). An explicit ceiling keeps the highest pivot's upper bound an index
// condition; a null test in its place would leave the bound as a filter the scan cannot stop on.
const POSTGRES_INTEGER_MAX = 2_147_483_647;

function selectionClauses(options: ScrollerSelectionOptions): SQL[] {
  return options.excludeAudioOnly ? [excludeAudioOnlyBooks()] : [];
}

/**
 * Shelf criterion for "Completed in BookOrbit": local `read` rows finished in this app.
 *
 * Include when any of:
 * - `source = 'auto'` (progress finish; live books 585/586)
 * - completed attempt with origin in bookorbit/kobo/koreader/migration
 * - completed attempt with origin = 'manual' that is not a Hardcover status-pull ghost
 *
 * "Read elsewhere" (origin `elsewhere`, leftover `hardcover`, and legacy status-pull ghosts) is
 * excluded. Hardcover import historically called `updateManual` after missing/empty per-read
 * history, which invented `origin = 'manual'` completed attempts with `finished_at` null, no
 * `reading_sessions`, and `hardcover_book_state.last_synced_status = 'read'`. Those ghosts are
 * excluded here so live libraries show app finishes only. Newer imports and the origin-elsewhere
 * migration record them as `elsewhere` instead.
 *
 * The top Completed widget uses `countCompletedBooksBreakdown` (distinct local works) plus
 * unmatched Hardcover Read works.
 */
function completedInBookOrbitPredicate(): SQL {
  const appOrDeviceAttempt = sql`exists (
    select 1
    from ${readingAttempts}
    where ${readingAttempts.userId} = ${userBookStatus.userId}
      and ${readingAttempts.bookId} = ${userBookStatus.bookId}
      and ${readingAttempts.outcome} = 'completed'
      and ${readingAttempts.deletedAt} is null
      and ${readingAttempts.origin} in ('bookorbit', 'kobo', 'koreader', 'migration')
  )`;

  const hardcoverStatusPullGhost = sql`(
    ${userBookStatus.finishedAt} is null
    and exists (
      select 1
      from ${hardcoverBookState}
      where ${hardcoverBookState.userId} = ${userBookStatus.userId}
        and ${hardcoverBookState.bookId} = ${userBookStatus.bookId}
        and ${hardcoverBookState.lastSyncedStatus} = 'read'
    )
    and not exists (
      select 1
      from ${readingSessions}
      where ${readingSessions.userId} = ${userBookStatus.userId}
        and ${readingSessions.bookId} = ${userBookStatus.bookId}
    )
  )`;

  // origin=elsewhere / hardcover never match the branches above, so "Read elsewhere" stays off this shelf.
  const inAppManualMark = sql`(
    exists (
      select 1
      from ${readingAttempts}
      where ${readingAttempts.userId} = ${userBookStatus.userId}
        and ${readingAttempts.bookId} = ${userBookStatus.bookId}
        and ${readingAttempts.outcome} = 'completed'
        and ${readingAttempts.deletedAt} is null
        and ${readingAttempts.origin} = 'manual'
    )
    and not ${hardcoverStatusPullGhost}
  )`;

  return or(eq(userBookStatus.source, 'auto'), appOrDeviceAttempt, inAppManualMark)!;
}

@Injectable()
export class DashboardRepository {
  private readonly randomIdBounds = new Map<string, { minId: number; maxId: number; expiresAt: number }>();

  constructor(@Inject(DB) private readonly db: Db) {}

  async findRecentlyAddedBookIds(
    accessibleLibraryIds: number[],
    limit: number,
    contentFilters?: ContentFilterRules,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    if (accessibleLibraryIds.length === 0) return [];
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(inArray(books.libraryId, accessibleLibraryIds), ...cfClauses, ...selectionClauses(options)))
      .orderBy(desc(books.addedAt), desc(books.id))
      .limit(limit);

    return rows.map((row) => row.id);
  }

  /**
   * How many books the shelf could have drawn from.
   *
   * Each of these mirrors the `find` above it clause for clause, minus the ordering and the limit.
   * They are deliberately duplicated rather than factored into a shared predicate builder: the
   * pairs have to be read side by side to stay honest, and a count that quietly drifts from the
   * selection it describes is a wrong number on the screen rather than a failing query.
   */
  /**
   * Books added since the start of the current calendar month.
   *
   * Deliberately not a count of everything the recently-added shelf could return, which is the
   * whole library: that number answers "how many books do you own", a question the shelf is not
   * asking and the library widget already answers. A recency shelf is only interesting for how
   * much is new, so this counts the window and clients label it as one.
   */
  async countBooksAddedThisMonth(accessibleLibraryIds: number[], contentFilters?: ContentFilterRules): Promise<number> {
    if (accessibleLibraryIds.length === 0) return 0;
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(books)
      .where(and(inArray(books.libraryId, accessibleLibraryIds), gte(books.addedAt, sql`date_trunc('month', now())`), ...cfClauses));

    return rows[0]?.value ?? 0;
  }

  async findContinueReadingBookIds(
    accessibleLibraryIds: number[],
    userId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    if (accessibleLibraryIds.length === 0) return [];

    const cfClauses = [...(contentFilters ? buildContentFilterClauses(contentFilters, this.db) : []), ...selectionClauses(options)];
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .leftJoin(readingProgress, and(eq(readingProgress.bookFileId, bookFiles.id), eq(readingProgress.userId, userId)))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
          or(isNull(bookFiles.format), notInArray(bookFiles.format, AUDIO_FORMATS)),
          sql`${readingProgress.percentage} > 0 and ${readingProgress.percentage} < 100`,
          or(isNull(userBookStatus.bookId), notInArray(userBookStatus.status, [...CONTINUE_SCROLLER_EXCLUDED_READ_STATUSES])),
          ...cfClauses,
        ),
      )
      .orderBy(desc(readingProgress.lastReadAt), desc(books.id))
      .limit(limit);

    return rows.map((row) => row.id);
  }

  async countContinueReadingBooks(accessibleLibraryIds: number[], userId: number, contentFilters?: ContentFilterRules): Promise<number> {
    if (accessibleLibraryIds.length === 0) return 0;
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(books)
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .leftJoin(readingProgress, and(eq(readingProgress.bookFileId, bookFiles.id), eq(readingProgress.userId, userId)))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
          or(isNull(bookFiles.format), notInArray(bookFiles.format, AUDIO_FORMATS)),
          sql`${readingProgress.percentage} > 0 and ${readingProgress.percentage} < 100`,
          or(isNull(userBookStatus.bookId), notInArray(userBookStatus.status, [...CONTINUE_SCROLLER_EXCLUDED_READ_STATUSES])),
          ...cfClauses,
        ),
      );

    return rows[0]?.value ?? 0;
  }

  async findContinueListeningBookIds(
    accessibleLibraryIds: number[],
    userId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    if (accessibleLibraryIds.length === 0) return [];

    const cfClauses = [...(contentFilters ? buildContentFilterClauses(contentFilters, this.db) : []), ...selectionClauses(options)];
    const activity = this.listeningActivity(userId);
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .innerJoin(activity, eq(activity.bookId, books.id))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
          or(isNull(userBookStatus.bookId), notInArray(userBookStatus.status, [...CONTINUE_SCROLLER_EXCLUDED_READ_STATUSES])),
          ...cfClauses,
        ),
      )
      .groupBy(books.id)
      .orderBy(desc(max(activity.listenedAt)), desc(books.id))
      .limit(limit);

    return rows.map((row) => row.id);
  }

  async countContinueListeningBooks(accessibleLibraryIds: number[], userId: number, contentFilters?: ContentFilterRules): Promise<number> {
    if (accessibleLibraryIds.length === 0) return 0;
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const activity = this.listeningActivity(userId);
    const rows = await this.db
      .select({ value: sql<number>`count(distinct ${books.id})::int` })
      .from(books)
      .innerJoin(activity, eq(activity.bookId, books.id))
      .where(and(inArray(books.libraryId, accessibleLibraryIds), eq(books.status, 'present'), ...cfClauses));

    return rows[0]?.value ?? 0;
  }

  /**
   * One row per thing the user is part way through listening to, with when they last listened: an
   * audiobook, or a read-along EPUB's narration. A book with both can appear twice; callers group.
   *
   * Narration counts only when playing it wrote the marker, which is when `position_seconds` is
   * set. Reading on any device carries the marker along to the page and clears the seconds
   * (`AudiobookEbookProgressSyncService.advanceNarrationToText`), and a book only read that way
   * belongs to Continue Reading.
   */
  private listeningActivity(userId: number) {
    const audiobooks = this.db
      .select({ bookId: audiobookProgress.bookId, listenedAt: sql<Date>`${audiobookProgress.updatedAt}`.as('listened_at') })
      .from(audiobookProgress)
      .innerJoin(
        bookFiles,
        and(
          eq(bookFiles.id, audiobookProgress.currentFileId),
          eq(bookFiles.bookId, audiobookProgress.bookId),
          eq(bookFiles.role, 'content'),
          inArray(bookFiles.format, AUDIO_FORMATS),
        ),
      )
      .where(and(eq(audiobookProgress.userId, userId), sql`${audiobookProgress.percentage} > 0 and ${audiobookProgress.percentage} < 100`));
    const narrations = this.db
      .select({ bookId: bookFiles.bookId, listenedAt: sql<Date>`${readingProgress.narrationUpdatedAt}`.as('listened_at') })
      .from(readingProgress)
      .innerJoin(
        bookFiles,
        and(
          eq(bookFiles.id, readingProgress.bookFileId),
          eq(bookFiles.role, 'content'),
          eq(bookFiles.mediaOverlayAvailable, true),
          sql`lower(${bookFiles.format}) = 'epub'`,
        ),
      )
      .where(
        and(
          eq(readingProgress.userId, userId),
          isNotNull(readingProgress.positionSeconds),
          isNotNull(readingProgress.narrationUpdatedAt),
          sql`${readingProgress.narrationPercentage} > 0 and ${readingProgress.narrationPercentage} < 100`,
        ),
      );
    return audiobooks.unionAll(narrations).as('listening_activity');
  }

  /**
   * Count for the Completed in BookOrbit shelf badge. Same app-local completion filter as
   * `findCompletedBookIds`. The top Completed widget uses `countCompletedBooksBreakdown` instead.
   */
  async countCompletedBooks(accessibleLibraryIds: number[], userId: number, contentFilters?: ContentFilterRules): Promise<number> {
    if (accessibleLibraryIds.length === 0) return 0;
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(books)
      .innerJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
          eq(userBookStatus.status, 'read'),
          completedInBookOrbitPredicate(),
          ...cfClauses,
        ),
      );
    return rows[0]?.value ?? 0;
  }

  /**
   * Distinct local completed works for the top Completed widget. Groups linked editions,
   * shared Hardcover identity, and conservative same-title copies so ebook/audiobook pairs
   * and duplicate editions count once. Password-protected libraries must already be filtered
   * out of `accessibleLibraryIds` by the caller.
   *
   * Mixed works count as listened when only the audiobook copy has genuine local completion
   * evidence; otherwise they count as read. Pass `hardcoverTitlesByBookId` so rejected
   * title_author import ghosts are not counted as extra local works.
   */
  async countCompletedBooksBreakdown(
    accessibleLibraryIds: number[],
    userId: number,
    contentFilters?: ContentFilterRules,
    options: { hardcoverTitlesByBookId?: ReadonlyMap<number, string | null> } = {},
  ): Promise<{ total: number; listenedCount: number; completedWorkBookIds: number[] }> {
    if (accessibleLibraryIds.length === 0) return { total: 0, listenedCount: 0, completedWorkBookIds: [] };

    const seedIds = await this.findCompletedCountSeedBookIds(accessibleLibraryIds, userId, contentFilters);
    if (seedIds.length === 0) return { total: 0, listenedCount: 0, completedWorkBookIds: [] };

    const attempts = await this.findCompletedCountHardcoverAttempts(userId, accessibleLibraryIds);
    const attemptBookIds = attempts.map((attempt) => attempt.bookId);
    const expandedIds = await this.expandCompletedCountBookIds([...seedIds, ...attemptBookIds]);
    const localBooks = await this.findCompletedCountLocalBooks(expandedIds, userId);
    const states = await this.findCompletedCountHardcoverStates(userId, expandedIds);
    const breakdown = countLocalCompletedWorks(localBooks, states, attempts, {
      hardcoverTitlesByBookId: options.hardcoverTitlesByBookId,
    });

    return {
      total: breakdown.total,
      listenedCount: breakdown.listenedCount,
      completedWorkBookIds: [...breakdown.completedWorkBookIds],
    };
  }

  private async findCompletedCountSeedBookIds(
    accessibleLibraryIds: number[],
    userId: number,
    contentFilters?: ContentFilterRules,
  ): Promise<number[]> {
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .innerJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(and(inArray(books.libraryId, accessibleLibraryIds), eq(books.status, 'present'), eq(userBookStatus.status, 'read'), ...cfClauses));
    return rows.map((row) => row.id);
  }

  private async expandCompletedCountBookIds(seedBookIds: number[]): Promise<number[]> {
    const uniqueSeeds = [...new Set(seedBookIds)];
    if (uniqueSeeds.length === 0) return [];

    const linkRows = await this.db.select({ groupId: bookLinks.groupId }).from(bookLinks).where(inArray(bookLinks.bookId, uniqueSeeds));
    const groupIds = [...new Set(linkRows.map((row) => row.groupId))];
    if (groupIds.length === 0) return uniqueSeeds;

    const memberRows = await this.db.select({ bookId: bookLinks.bookId }).from(bookLinks).where(inArray(bookLinks.groupId, groupIds));
    return [...new Set([...uniqueSeeds, ...memberRows.map((row) => row.bookId)])];
  }

  private async findCompletedCountLocalBooks(bookIds: number[], userId: number): Promise<CompletedCountLocalBook[]> {
    if (bookIds.length === 0) return [];

    const hasReadingSessions = sql<boolean>`exists (
      select 1 from ${readingSessions}
      where ${readingSessions.userId} = ${userId}
        and ${readingSessions.bookId} = ${books.id}
    )`;

    const hasAppOrDeviceCompletedAttempt = sql<boolean>`exists (
      select 1 from ${readingAttempts}
      where ${readingAttempts.userId} = ${userId}
        and ${readingAttempts.bookId} = ${books.id}
        and ${readingAttempts.outcome} = 'completed'
        and ${readingAttempts.deletedAt} is null
        and ${readingAttempts.origin} in ('bookorbit', 'kobo', 'koreader', 'migration')
    )`;

    // manual + elsewhere share this gate so switching Read in BookOrbit ↔ Read elsewhere
    // does not flip genuine evidence (and therefore the Completed total / listened bucket).
    // Status-pull ghosts stay non-genuine via the finished_at / hardcover / sessions carve-out.
    const hasGenuineManualOrElsewhereCompletion = sql<boolean>`(
      exists (
        select 1 from ${readingAttempts}
        where ${readingAttempts.userId} = ${userId}
          and ${readingAttempts.bookId} = ${books.id}
          and ${readingAttempts.outcome} = 'completed'
          and ${readingAttempts.deletedAt} is null
          and ${readingAttempts.origin} in ('manual', 'elsewhere')
      )
      and not (
        ${userBookStatus.finishedAt} is null
        and exists (
          select 1 from ${hardcoverBookState}
          where ${hardcoverBookState.userId} = ${userId}
            and ${hardcoverBookState.bookId} = ${books.id}
            and ${hardcoverBookState.lastSyncedStatus} = 'read'
        )
        and not exists (
          select 1 from ${readingSessions}
          where ${readingSessions.userId} = ${userId}
            and ${readingSessions.bookId} = ${books.id}
        )
      )
    )`;

    const rows = await this.db
      .select({
        bookId: books.id,
        title: bookMetadata.title,
        primaryFileFormat: bookFiles.format,
        status: userBookStatus.status,
        source: userBookStatus.source,
        linkGroupId: bookLinks.groupId,
        hardcoverMetadataId: bookMetadata.hardcoverId,
        isbn13: bookMetadata.isbn13,
        isbn10: bookMetadata.isbn10,
        authorsCsv: sql<string>`coalesce(string_agg(${authors.name}, '||' order by ${bookAuthors.displayOrder}, ${bookAuthors.authorId}), '')`,
        hasReadingSessions,
        hasAppOrDeviceCompletedAttempt,
        hasGenuineManualOrElsewhereCompletion,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
      .leftJoin(authors, eq(authors.id, bookAuthors.authorId))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .leftJoin(bookLinks, eq(bookLinks.bookId, books.id))
      .where(and(inArray(books.id, bookIds), eq(books.status, 'present')))
      .groupBy(
        books.id,
        bookMetadata.title,
        bookFiles.format,
        userBookStatus.status,
        userBookStatus.source,
        userBookStatus.finishedAt,
        bookLinks.groupId,
        bookMetadata.hardcoverId,
        bookMetadata.isbn13,
        bookMetadata.isbn10,
      );

    return rows.map((row) => ({
      bookId: row.bookId,
      title: row.title,
      authors: row.authorsCsv ? row.authorsCsv.split('||').filter((author) => author.length > 0) : [],
      primaryFileFormat: row.primaryFileFormat,
      status: row.status,
      linkGroupId: row.linkGroupId,
      hardcoverMetadataId: row.hardcoverMetadataId,
      isbn13: row.isbn13,
      isbn10: row.isbn10,
      hasGenuineLocalCompletion:
        row.source === 'auto' ||
        Boolean(row.hasReadingSessions) ||
        Boolean(row.hasAppOrDeviceCompletedAttempt) ||
        Boolean(row.hasGenuineManualOrElsewhereCompletion),
    }));
  }

  private async findCompletedCountHardcoverStates(userId: number, bookIds: number[]) {
    if (bookIds.length === 0) return [];
    const rows = await this.db
      .select({
        bookId: hardcoverBookState.bookId,
        hardcoverBookId: hardcoverBookState.hardcoverBookId,
        matchMethod: hardcoverBookState.matchMethod,
        matchError: hardcoverBookState.matchError,
        lastSyncedStatus: hardcoverBookState.lastSyncedStatus,
      })
      .from(hardcoverBookState)
      .where(and(eq(hardcoverBookState.userId, userId), inArray(hardcoverBookState.bookId, bookIds)));
    return rows;
  }

  private async findCompletedCountHardcoverAttempts(userId: number, accessibleLibraryIds: number[]): Promise<CompletedCountHardcoverAttempt[]> {
    if (accessibleLibraryIds.length === 0) return [];
    // Key off external_provider + user-book stamps, not origin: completed Hardcover imports
    // become origin=elsewhere, and switching Read elsewhere ↔ BookOrbit may leave origin=manual
    // while keeping the same external_id for work grouping.
    const rows = await this.db
      .select({
        bookId: readingAttempts.bookId,
        externalId: readingAttempts.externalId,
      })
      .from(readingAttempts)
      .innerJoin(books, eq(books.id, readingAttempts.bookId))
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.externalProvider, 'hardcover'),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
          isNotNull(readingAttempts.bookId),
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
        ),
      );

    const attempts: CompletedCountHardcoverAttempt[] = [];
    for (const row of rows) {
      if (row.bookId == null || !row.externalId) continue;
      const parsed = parseHardcoverUserBookExternalId(row.externalId);
      if (!parsed) continue;
      attempts.push({ bookId: row.bookId, hardcoverUserBookId: parsed.hardcoverUserBookId });
    }
    return attempts;
  }

  /**
   * Books completed in BookOrbit (progress finish or non-Hardcover completed attempt), most
   * recently finished first. `finished_at` leads; books without one fall back to status `updated_at`.
   * Hardcover-imported `read` rows with no local completion are excluded.
   */
  async findCompletedBookIds(
    accessibleLibraryIds: number[],
    userId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    if (accessibleLibraryIds.length === 0) return [];

    const cfClauses = [...(contentFilters ? buildContentFilterClauses(contentFilters, this.db) : []), ...selectionClauses(options)];
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .innerJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
          eq(userBookStatus.status, 'read'),
          completedInBookOrbitPredicate(),
          ...cfClauses,
        ),
      )
      .orderBy(desc(userBookStatus.finishedAt), desc(userBookStatus.updatedAt), desc(books.id))
      .limit(limit);

    return rows.map((row) => row.id);
  }

  async countWantToReadBooks(accessibleLibraryIds: number[], userId: number, contentFilters?: ContentFilterRules): Promise<number> {
    if (accessibleLibraryIds.length === 0) return 0;
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const rows = await this.db
      .select({ value: sql<number>`count(distinct ${workKeySql(books.id)})::int` })
      .from(books)
      .innerJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(inArray(books.libraryId, accessibleLibraryIds), eq(books.status, 'present'), eq(userBookStatus.status, 'want_to_read'), ...cfClauses),
      );

    return rows[0]?.value ?? 0;
  }

  async findWantToReadBookIds(
    accessibleLibraryIds: number[],
    userId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    if (accessibleLibraryIds.length === 0) return [];

    const cfClauses = [...(contentFilters ? buildContentFilterClauses(contentFilters, this.db) : []), ...selectionClauses(options)];
    // Two editions of one work on the list show once, as the one marked most recently.
    const marked = this.db
      .select({
        id: sql<number>`${books.id}`.as('id'),
        updatedAt: sql<Date>`${userBookStatus.updatedAt}`.as('updated_at'),
        workRank:
          sql<number>`row_number() over (partition by ${workKeySql(books.id)} order by ${userBookStatus.updatedAt} desc, ${books.id} desc)`.as(
            'work_rank',
          ),
      })
      .from(books)
      .innerJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(inArray(books.libraryId, accessibleLibraryIds), eq(books.status, 'present'), eq(userBookStatus.status, 'want_to_read'), ...cfClauses),
      )
      .as('marked');
    const rows = await this.db
      .select({ id: marked.id })
      .from(marked)
      .where(sql`${marked.workRank} = 1`)
      .orderBy(desc(marked.updatedAt), desc(marked.id))
      .limit(limit);

    return rows.map((row) => Number(row.id));
  }

  async findUpNextInSeriesBookIds(
    accessibleLibraryIds: number[],
    userId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    if (accessibleLibraryIds.length === 0) return [];
    if (limit <= 0) return [];

    const mergedProgress = sql<number>`
      coalesce(
        case
          when ${readingProgress.lastReadAt} is null then ${audiobookProgress.percentage}
          when ${audiobookProgress.updatedAt} is null then ${readingProgress.percentage}
          when ${readingProgress.lastReadAt} >= ${audiobookProgress.updatedAt} then ${readingProgress.percentage}
          else ${audiobookProgress.percentage}
        end,
        ${readingProgress.percentage},
        ${audiobookProgress.percentage},
        0
      )
    `;
    const mergedLastReadAt = sql<Date | null>`
      case
        when ${readingProgress.lastReadAt} is null then ${audiobookProgress.updatedAt}
        when ${audiobookProgress.updatedAt} is null then ${readingProgress.lastReadAt}
        when ${readingProgress.lastReadAt} >= ${audiobookProgress.updatedAt} then ${readingProgress.lastReadAt}
        else ${audiobookProgress.updatedAt}
      end
    `;
    const completionPredicate = sql<boolean>`${userBookStatus.status} in ('read', 'skimmed') or ${mergedProgress} >= 100`;
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const libraryIdList = sql.join(
      accessibleLibraryIds.map((libraryId) => sql`${libraryId}`),
      sql`, `,
    );
    const filterSql = cfClauses.length > 0 ? sql`and ${sql.join(cfClauses, sql` and `)}` : sql``;
    // Like the read-status gate, this narrows candidates only: an audiobook-only volume still holds
    // its place, so the series waits on it rather than offering the volume after it.
    const candidateSql = options.excludeAudioOnly ? sql`and ${excludeAudioOnlyBooks(sql.raw('os.id'))}` : sql``;

    // The read-status gate applies to candidates only. An abandoned volume stays in the window so
    // the series stops there instead of skipping ahead to the volume after it.
    const rows = await this.db.execute<UpNextInSeriesRow>(sql`
      with scoped_series_books as (
        select
          ${books.id} as id,
          ${books.libraryId} as library_id,
	          ${bookMetadata.seriesId} as series_id,
          ${bookMetadata.seriesIndex} as series_index,
          ${seriesUnitRank(bookMetadata.seriesUnit)} as unit_rank,
          ${seriesVolumeSortKey(bookMetadata.seriesVolumeIndex)} as run_key,
          ${books.addedAt} as added_at,
          ${workKeySql(books.id)} as work_key,
          ${mergedProgress} as current_progress,
          ${userBookStatus.status} as read_status,
          case
            when ${completionPredicate} then true
            else false
          end as is_completed,
          case
            when ${completionPredicate}
              then greatest(
                coalesce(${userBookStatus.updatedAt}, to_timestamp(0)),
                coalesce(${mergedLastReadAt}, to_timestamp(0))
              )
            else null
          end as completion_updated_at
        from ${books}
        inner join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
        left join ${bookFiles} on ${bookFiles.id} = ${books.primaryFileId}
        left join ${readingProgress} on ${readingProgress.bookFileId} = ${bookFiles.id} and ${readingProgress.userId} = ${userId}
        left join ${audiobookProgress} on ${audiobookProgress.bookId} = ${books.id} and ${audiobookProgress.userId} = ${userId}
        left join ${userBookStatus} on ${userBookStatus.bookId} = ${books.id} and ${userBookStatus.userId} = ${userId}
        where ${books.libraryId} in (${libraryIdList})
          and ${books.status} = 'present'
	          and ${bookMetadata.seriesId} is not null
          and ${bookMetadata.seriesIndex} is not null
          ${filterSql}
      ),
      -- A volume counts as read, started or untouched by its whole work: finishing the audiobook
      -- opens the next volume's ebook, and a started edition keeps the others off the shelf.
      work_series_books as (
        select
          ssb.*,
          bool_or(ssb.is_completed) over (partition by ssb.work_key) as work_completed,
          max(ssb.completion_updated_at) over (partition by ssb.work_key) as work_completion_updated_at,
          max(ssb.current_progress) over (partition by ssb.work_key) as work_progress,
          bool_and(ssb.read_status is null or ssb.read_status in ('unread', 'want_to_read')) over (partition by ssb.work_key) as work_unstarted
        from scoped_series_books ssb
      ),
      ordered_series as (
        select
          ssb.id,
          ssb.work_key,
          ssb.work_progress,
          ssb.work_unstarted,
          ssb.library_id,
	          ssb.series_id,
          ssb.series_index,
          ssb.unit_rank,
          ssb.run_key,
          ssb.added_at,
          ssb.current_progress,
          ssb.read_status,
          ssb.work_completed as is_completed,
          ssb.work_completion_updated_at as completion_updated_at,
          lag(ssb.work_completed) over (
	            partition by ssb.library_id, ssb.series_id, ssb.unit_rank
            order by ssb.run_key asc, ${seriesIndexSortKey(sql.raw('ssb.series_index'))} asc,
              ssb.series_index collate "C" asc, ssb.added_at asc, ssb.id asc
          ) as previous_is_completed,
          lag(ssb.work_completion_updated_at) over (
	            partition by ssb.library_id, ssb.series_id, ssb.unit_rank
            order by ssb.run_key asc, ${seriesIndexSortKey(sql.raw('ssb.series_index'))} asc,
              ssb.series_index collate "C" asc, ssb.added_at asc, ssb.id asc
          ) as previous_completion_updated_at
        from work_series_books ssb
      ),
      next_candidates as (
	        -- Volumes and chapters are separate reading lines: finishing v3 offers v4, never c4.
	        select distinct on (os.library_id, os.series_id, os.unit_rank)
          os.id,
          os.work_key,
          os.previous_completion_updated_at
        from ordered_series os
        where os.previous_is_completed = true
          and os.is_completed = false
          and os.work_progress = 0
          and os.work_unstarted
          ${candidateSql}
	        order by os.library_id, os.series_id, os.unit_rank, os.run_key asc, ${seriesIndexSortKey(sql.raw('os.series_index'))} asc,
            os.series_index collate "C" asc, os.added_at asc, os.id asc
      ),
      work_candidates as (
        select distinct on (nc.work_key) nc.id, nc.previous_completion_updated_at
        from next_candidates nc
        order by nc.work_key, nc.previous_completion_updated_at desc nulls last, nc.id asc
      )
      select wc.id
      from work_candidates wc
      order by wc.previous_completion_updated_at desc nulls last, wc.id desc
      limit ${limit}
    `);

    return rows.rows.map((row) => row.id);
  }

  async findRandomBookIds(
    accessibleLibraryIds: number[],
    userId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    if (accessibleLibraryIds.length === 0) return [];
    if (limit <= 0) return [];

    const bounds = await this.findRandomIdBounds(accessibleLibraryIds);
    if (!bounds) return [];
    const cfClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    // OFFSET 0 keeps these as correlated index lookups. Without it PostgreSQL flattens them into
    // anti-joins that rescan a user's full status set for every pivot. They are raw SQL because
    // Drizzle's query builder omits `.offset(0)` from the statement it renders.
    const hasNoProgress = sql`not exists (
      select 1
      from ${readingProgress}
      where ${readingProgress.bookFileId} = ${books.primaryFileId}
        and ${readingProgress.userId} = ${userId}
        and ${readingProgress.percentage} <> 0
      offset 0
    )`;
    const hasNoExcludedReadStatus = sql`not exists (
      select 1
      from ${userBookStatus}
      where ${userBookStatus.bookId} = ${books.id}
        and ${userBookStatus.userId} = ${userId}
        and ${inArray(userBookStatus.status, [...DISCOVERY_EXCLUDED_READ_STATUSES])}
      offset 0
    )`;
    // Discovery offers a series only at its first volume present in the library; a started series
    // belongs to Up Next in Series. Earlier volumes count whatever the reader's filters or status,
    // so the series stays out rather than surfacing mid-way. The probe stops at the first earlier
    // present volume it finds. A book with neither a unit nor a number has no known place among
    // volumes, so only chapters or issues come before it.
    const isSeriesOpener = sql`not exists (
      select 1
      from ${bookMetadata} candidate_metadata
      inner join ${bookMetadata} earlier_metadata on earlier_metadata.series_id = candidate_metadata.series_id
        and (
          ${seriesOrderRank(sql.raw('earlier_metadata.series_unit'), sql.raw('earlier_metadata.series_index'))},
          ${seriesVolumeSortKey(sql.raw('earlier_metadata.series_volume_index'))},
          ${seriesIndexSortKey(sql.raw('earlier_metadata.series_index'))}
        ) < (
          ${seriesOrderRank(sql.raw('candidate_metadata.series_unit'), sql.raw('candidate_metadata.series_index'))},
          ${seriesVolumeSortKey(sql.raw('candidate_metadata.series_volume_index'))},
          ${seriesIndexSortKey(sql.raw('candidate_metadata.series_index'))}
        )
        and (
          candidate_metadata.series_index is not null
          or candidate_metadata.series_unit is not null
          or ${seriesUnitRank(sql.raw('earlier_metadata.series_unit'))} = 1
        )
      inner join ${books} earlier_book on earlier_book.id = earlier_metadata.book_id
      where candidate_metadata.book_id = ${books.id}
        and earlier_book.library_id = ${books.libraryId}
        and earlier_book.status = 'present'
      offset 0
    )`;
    const eligibility = and(
      inArray(books.libraryId, accessibleLibraryIds),
      eq(books.status, 'present'),
      hasNoProgress,
      hasNoExcludedReadStatus,
      isSeriesOpener,
      ...cfClauses,
      ...selectionClauses(options),
    )!;

    // Independent indexed pivots distribute membership across the id range without
    // paying for a full ORDER BY random() or returning one scan-order neighborhood.
    const pivotCount = Math.min(limit * RANDOM_PIVOT_MULTIPLIER, RANDOM_MAX_PIVOTS);
    const pivots = Array.from({ length: pivotCount }, () => this.randomPivot(bounds));
    const sampledIds = [...new Set(await this.findDistributedRandomCandidates(pivots, eligibility))];
    if (sampledIds.length >= limit) return sampledIds.slice(0, limit);

    const fallbackPivot = this.randomPivot(bounds);
    const findFallbackCandidates = (idPredicate: SQL, orderBy: SQL, candidateLimit: number) =>
      this.db
        .select({ id: books.id })
        .from(books)
        .where(and(eligibility, sampledIds.length > 0 ? notInArray(books.id, sampledIds) : undefined, idPredicate))
        .orderBy(orderBy)
        .limit(candidateLimit);

    const remaining = limit - sampledIds.length;
    const fallbackRows = await findFallbackCandidates(gte(books.id, fallbackPivot), asc(books.id), remaining);
    if (fallbackRows.length < remaining) {
      fallbackRows.push(...(await findFallbackCandidates(lt(books.id, fallbackPivot), desc(books.id), remaining - fallbackRows.length)));
    }

    return [...sampledIds, ...fallbackRows.map((row) => row.id)].slice(0, limit);
  }

  /**
   * Each pivot searches only up to the next pivot, and only the highest searches to the end and
   * wraps. A pivot with nothing eligible before the next one would otherwise reach whatever that
   * pivot reaches, so the set of ids is unchanged, but a long ineligible run (a started series, a
   * shelf of read books) is walked once rather than once for every pivot that lands in it.
   */
  private async findDistributedRandomCandidates(pivots: number[], eligibility: SQL): Promise<number[]> {
    const ordered = pivots
      .map((pivot, sampleIndex) => ({ pivot, sampleIndex }))
      .sort((left, right) => left.pivot - right.pivot || left.sampleIndex - right.sampleIndex);
    const pivotValues = sql.join(
      ordered.map(({ pivot, sampleIndex }, position) => {
        const next = ordered[position + 1];
        const lastId = next ? next.pivot - 1 : POSTGRES_INTEGER_MAX;
        return sql`(${sampleIndex}::integer, ${pivot}::integer, ${lastId}::integer, ${next === undefined}::boolean)`;
      }),
      sql`, `,
    );
    const result = await this.db.execute<RandomCandidateRow>(sql`
      with pivots(sample_index, pivot_id, last_id, wraps) as (
        values ${pivotValues}
      )
      select p.sample_index as "sampleIndex", coalesce(forward_candidate.id, wrap_candidate.id) as id
      from pivots p
      left join lateral (
        select ${books.id} as id
        from ${books}
        where ${eligibility} and ${books.id} >= p.pivot_id and ${books.id} <= p.last_id
        order by ${books.id} asc
        limit 1
      ) forward_candidate on true
      left join lateral (
        select ${books.id} as id
        from ${books}
        where forward_candidate.id is null
          and p.wraps
          and ${eligibility}
          and ${books.id} < p.pivot_id
        order by ${books.id} desc
        limit 1
      ) wrap_candidate on true
      where coalesce(forward_candidate.id, wrap_candidate.id) is not null
      order by p.sample_index
    `);

    return result.rows.map((row) => row.id);
  }

  private randomPivot(bounds: { minId: number; maxId: number }): number {
    return bounds.minId + Math.floor(Math.random() * (bounds.maxId - bounds.minId + 1));
  }

  private async findRandomIdBounds(accessibleLibraryIds: number[]): Promise<{ minId: number; maxId: number } | null> {
    const now = Date.now();
    const cacheKey = [...accessibleLibraryIds].sort((left, right) => left - right).join(',');
    const cached = this.randomIdBounds.get(cacheKey);
    if (cached && cached.expiresAt > now) return cached;

    const [row] = await this.db
      .select({ minId: min(books.id), maxId: max(books.id) })
      .from(books)
      .where(and(inArray(books.libraryId, accessibleLibraryIds), eq(books.status, 'present')));
    if (row?.minId == null || row.maxId == null) return null;

    const bounds = { minId: row.minId, maxId: row.maxId, expiresAt: now + 60_000 };
    this.randomIdBounds.set(cacheKey, bounds);
    if (this.randomIdBounds.size > 100) this.randomIdBounds.delete(this.randomIdBounds.keys().next().value!);
    return bounds;
  }
}
