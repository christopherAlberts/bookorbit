import type { BookCard } from "./book";

export const SCROLLER_TYPE = {
  RECENTLY_ADDED: "recently-added",
  CONTINUE_READING: "continue-reading",
  CONTINUE_LISTENING: "continue-listening",
  COMPLETED: "completed",
  DOWNLOADED_AUDIOBOOKS: "downloaded-audiobooks",
  WANT_TO_READ: "want-to-read",
  UP_NEXT_IN_SERIES: "up-next-in-series",
  RANDOM: "random",
  SMART_SCOPE: "smart-scope",
  FROM_HARDCOVER: "from-hardcover",
} as const;

export type ScrollerType = (typeof SCROLLER_TYPE)[keyof typeof SCROLLER_TYPE];
export const SCROLLER_TYPES = Object.values(SCROLLER_TYPE) as ReadonlyArray<ScrollerType>;

export const DASHBOARD_SCROLLER_BATCH_MAX = 8;

/** Default books-per-row when a shelf config omits `limit` or stores an invalid value. */
export const DASHBOARD_SCROLLER_DEFAULT_LIMIT = 20;

/**
 * Stored `ScrollerConfig.limit` meaning "as many matching books as the server allows".
 * The client resolves this to `DASHBOARD_SCROLLER_MAX_LIMIT` before calling the API;
 * the API itself always receives a positive integer within that ceiling.
 */
export const DASHBOARD_SCROLLER_LIMIT_ALL = 0;

// Practical safety ceiling for one shelf request. Shared so the client can size a
// multi-row shelf (or "All") without guessing the max the server will accept.
// Horizontal scroll keeps rendering cheap; card hydration and payload size are the
// real costs, so this is not a true unbounded library dump.
export const DASHBOARD_SCROLLER_MAX_LIMIT = 500;

/**
 * The single-shelf response for `GET /dashboard/scrollers/:type`.
 *
 * `total` is the size of the set the shelf speaks for, not how many books came back, so a shelf
 * capped at its limit can say what it is a window onto. What that set is belongs to the shelf:
 * the continue rows count what is in progress, `want-to-read` counts the list, and
 * `recently-added` counts this calendar month rather than the whole library, because how many
 * books you own is a different question and the library widget already answers it. Clients label
 * the figure per shelf for that reason.
 *
 * It is deliberately nullable: two shelves cannot answer it for a price worth paying, and no
 * number is better than a wrong one.
 * `up-next-in-series` would have to materialise its recursive CTE in full, and `random` would
 * anti-join the whole library to count a pool it only ever samples. Both send null, and a client
 * shows nothing rather than falling back to `books.length`, which is only the limit it asked for.
 *
 * The batch route deliberately does not carry this. Only the single-shelf route is asked for a
 * total today, and putting one on the batch would charge every shelf on the web dashboard for a
 * count query nothing there renders.
 */
export interface DashboardScrollerResponse {
  books: BookCard[];
  total: number | null;
}

/**
 * Soft Hardcover availability for the Completed summary. `unconfigured` / `disabled`
 * never hit Hardcover. `error` means the remote count was unavailable, so the
 * widget falls back to the local total.
 */
export type DashboardCompletedHardcoverState = "ready" | "unconfigured" | "disabled" | "error" | "empty";

/**
 * Deduplicated Completed total for the dashboard header widget.
 *
 * Separate from the Completed shelf so the header can show the full total without
 * hydrating cover cards or paying for a shelf limit. `count` is the union of local
 * `read` books (accessible non-private libraries) and Hardcover Read books that are
 * not matched locally. Locked/password-protected libraries never contribute to
 * `localCount` / titles, but still participate in Hardcover matching so privately
 * owned reads are not double-counted as Hardcover-only.
 */
export interface DashboardCompletedCountResponse {
  /** Combined deduplicated total. Equals `localCount` when Hardcover is unavailable. */
  count: number;
  localCount: number;
  /** Local completed books whose primary file is an audiobook format. */
  localListenedCount: number;
  /** Local completed books that are not audiobook-primary (`localCount - localListenedCount`). */
  localReadCount: number;
  /** Hardcover Read books with no local match (including matches in locked libraries). */
  hardcoverOnlyCount: number;
  hardcoverState: DashboardCompletedHardcoverState;
}

export interface DashboardScrollerBatchItem {
  id: string;
  type: ScrollerType;
  limit: number;
  smartScopeId?: number;
}

export interface DashboardScrollerBatchRequest {
  items: DashboardScrollerBatchItem[];
}

export interface DashboardScrollerBatchResult {
  id: string;
  books: BookCard[];
  failed: boolean;
}

export interface DashboardScrollerBatchResponse {
  items: DashboardScrollerBatchResult[];
}

export interface ScrollerConfig {
  id: string;
  type: ScrollerType;
  label: string;
  enabled: boolean;
  order: number;
  /**
   * Books per row. The shelf fetches `limit * rows`, capped at `DASHBOARD_SCROLLER_MAX_LIMIT`.
   * `DASHBOARD_SCROLLER_LIMIT_ALL` (0) means fetch up to that ceiling regardless of rows.
   */
  limit: number;
  rows: number;
  smartScopeId?: number;
}

export type DashboardShelfLayout = "wide" | "two-columns";

export interface DashboardShelfConfig {
  syncAcrossSessions?: boolean;
  scrollers?: ScrollerConfig[];
  shelfLayout?: DashboardShelfLayout;
  /**
   * Bumped when new default shelves are introduced. Clients below this version
   * append missing defaults once, then keep user removals after that.
   */
  defaultsVersion?: number;
}

export const WIDGET_TYPE = {
  READING_STREAK: "reading-streak",
  CURRENTLY_READING: "currently-reading",
  READING_GOAL: "reading-goal",
  READING_DNA: "reading-dna",
  MONTHLY_CHALLENGE: "monthly-challenge",
  HIGHLIGHT_OF_THE_DAY: "highlight-of-the-day",
  NEGLECTED_GEMS: "neglected-gems",
  READING_RHYTHM: "reading-rhythm",
  DIVERSITY_SCORE: "diversity-score",
  LIBRARY_OVERVIEW: "library-overview",
  YEAR_PROJECTION: "year-projection",
  LONG_WAIT: "long-wait",
  COMPLETED: "completed",
  DOWNLOADED_AUDIOBOOKS: "downloaded-audiobooks",
} as const;

export type WidgetType = (typeof WIDGET_TYPE)[keyof typeof WIDGET_TYPE];
export const WIDGET_TYPES = Object.values(WIDGET_TYPE) as ReadonlyArray<WidgetType>;

export interface WidgetConfig {
  id: string;
  type: WidgetType;
  enabled: boolean;
  order: number;
}

export interface DashboardConfig {
  readingGoal?: number;
  widgets?: WidgetConfig[];
  /** Limits dashboard shelves and book-derived widgets to these accessible libraries. Omitted means all accessible libraries. */
  libraryIds?: number[];
}

export interface ReadingGoalWidgetData {
  goalBooks: number | null;
  completedBooks: number;
  year: number;
}

export interface CurrentlyReadingBook {
  bookId: number;
  title: string | null;
  authors: string[];
  progress: number;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  /** The book's primary file, whatever its format. */
  fileId: number | null;
  fileFormat: string | null;
  /**
   * The three ways a book can be resumed, resolved per book so a client can offer them without a
   * detail request each. The iOS home hero is the caller: one book, three possible modes, and the
   * primary file alone cannot say which exist. An audiobook-primary book still reports its best
   * readable file here, which is why this is not simply `fileId` again.
   */
  readFileId: number | null;
  readFileFormat: string | null;
  /** The EPUB carrying media overlays, when the book has one. Null means no read-along. */
  readAlongFileId: number | null;
  hasAudio: boolean;
}

export interface CurrentlyReadingWidgetData {
  books: CurrentlyReadingBook[];
}

export interface ReadingStreakWidgetData {
  currentStreak: number;
  longestStreak: number;
  lastSevenDays: boolean[];
}

export interface LibraryOverviewWidgetData {
  totalBooks: number;
  totalAuthors: number;
  totalSeries: number;
  totalStorageBytes: number;
  booksAddedThisYear: number;
}

export interface HighlightOfTheDayWidgetData {
  /** Absent on older servers. */
  annotationId?: number;
  text: string;
  note: string | null;
  bookTitle: string | null;
  bookId: number;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  chapterTitle: string | null;
  createdAt: string;
}

/** Bounded Home shelf returned by GET /dashboard/widgets/highlights. */
export type HighlightsWidgetData = HighlightOfTheDayWidgetData[];

export type ChallengeType = "short-read" | "genre-explorer" | "finish-oldest" | "streak-builder" | "new-author" | "page-milestone";

export interface MonthlyChallengeWidgetData {
  challengeType: ChallengeType;
  title: string;
  description: string;
  progress: number;
  target: number;
  completed: boolean;
  month: number;
  year: number;
}

export interface YearProjectionWidgetData {
  projectedBooks: number;
  projectedPages: number;
  projectedHours: number;
  booksCompletedYtd: number;
  daysRemaining: number;
  trend: "up" | "down" | "stable";
}

export interface NeglectedGem {
  bookId: number;
  title: string | null;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  rating: number;
  waitingDays: number;
  genre: string | null;
}

export interface NeglectedGemsWidgetData {
  gems: NeglectedGem[];
}

export interface ReadingDnaWidgetData {
  archetype: string;
  lengthScore: number;
  varietyScore: number;
  rhythmScore: number;
  timeScore: number;
  speedScore: number;
  lengthLabel: string;
  varietyLabel: string;
  rhythmLabel: string;
  timeLabel: string;
  speedLabel: string;
  booksAnalyzed: number;
}

export interface LongWaitWidgetData {
  bookId: number;
  title: string | null;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  addedAt: string;
  waitingDays: number;
  pageCount: number | null;
  genre: string | null;
  fileId: number | null;
  fileFormat: string | null;
}

export interface DiversityScoreWidgetData {
  score: number;
  label: string;
  genreScore: number;
  authorScore: number;
  eraScore: number;
  languageScore: number;
  booksAnalyzed: number;
}

export interface ReadingRhythmDay {
  date: string;
  readingSeconds: number;
}

export interface ReadingRhythmWidgetData {
  days: ReadingRhythmDay[];
  consistencyPercent: number;
  avgSecondsPerDay: number;
  activeDays: number;
  totalDays: number;
}

/**
 * Client-only widget: the server returns zeros when asked via the batch route.
 * The dashboard widget reads per-device IndexedDB / Cache Storage instead.
 */
export interface DownloadedAudiobooksWidgetData {
  count: number;
  bytesUsed: number;
}

/** Maps each widget to the payload its endpoint returns, so the batch stays type-safe per widget. */
export interface WidgetDataByType {
  "reading-streak": ReadingStreakWidgetData;
  "currently-reading": CurrentlyReadingWidgetData;
  "reading-goal": ReadingGoalWidgetData;
  "reading-dna": ReadingDnaWidgetData;
  "monthly-challenge": MonthlyChallengeWidgetData;
  "highlight-of-the-day": HighlightOfTheDayWidgetData | null;
  "neglected-gems": NeglectedGemsWidgetData;
  "reading-rhythm": ReadingRhythmWidgetData;
  "diversity-score": DiversityScoreWidgetData;
  "library-overview": LibraryOverviewWidgetData;
  "year-projection": YearProjectionWidgetData;
  "long-wait": LongWaitWidgetData | null;
  completed: DashboardCompletedCountResponse;
  "downloaded-audiobooks": DownloadedAudiobooksWidgetData;
}

export const DASHBOARD_WIDGET_BATCH_MAX = WIDGET_TYPES.length;

export interface DashboardWidgetBatchRequest {
  widgets: WidgetType[];
}

export interface DashboardWidgetBatchResult<T extends WidgetType = WidgetType> {
  type: T;
  data: WidgetDataByType[T] | null;
  // One widget that throws must not cost the other eleven their data.
  failed: boolean;
}

export interface DashboardWidgetBatchResponse {
  items: DashboardWidgetBatchResult[];
}
