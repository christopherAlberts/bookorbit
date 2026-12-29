import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

import { HardcoverUnmatchedCache } from './hardcover-unmatched.cache';
import { HardcoverUnmatchedService } from './hardcover-unmatched.service';

const mockRepo = {
  findLinkedHardcoverBookIds: vi.fn(),
  findImportCandidateBooks: vi.fn(),
  findBookStatesByBookIds: vi.fn(),
  findCompletedHardcoverUserBookAttempts: vi.fn(),
};

const mockClient = {
  query: vi.fn(),
};

const mockSettingsService = {
  getSettings: vi.fn(),
  getTokenForUser: vi.fn(),
};

const mockLibraryService = {
  findAccessibleLibraryIds: vi.fn(),
};

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    isSuperuser: false,
    contentFilters: EMPTY_CONTENT_FILTER_RULES,
    ...overrides,
  } as any;
}

function enabledSettings(overrides: Record<string, unknown> = {}) {
  return {
    tokenConfigured: true,
    enabled: true,
    effectiveEnabled: true,
    disabledReason: null,
    ...overrides,
  };
}

function hardcoverUserBook(overrides: Record<string, unknown> = {}) {
  return {
    id: 1000,
    book_id: 500,
    edition_id: 20,
    status_id: 1,
    rating: 4.5,
    date_added: '2020-01-15',
    updated_at: '2026-12-01T12:00:00.000Z',
    reviewed_at: null,
    user_book_reads: [],
    book: {
      id: 500,
      title: 'Unmatched Title',
      slug: 'unmatched-title',
      release_year: 2020,
      cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
      image: { url: 'https://covers.example/book.jpg' },
    },
    edition: {
      id: 20,
      isbn_10: null,
      isbn_13: '9781234567890',
      image: null,
    },
    ...overrides,
  };
}

function localBook(overrides: Record<string, unknown> = {}) {
  return {
    bookId: 42,
    primaryFileId: 1,
    primaryFileFormat: 'epub',
    title: 'Local Copy',
    isbn13: '9789999999999',
    isbn10: null,
    hardcoverMetadataId: null,
    authors: ['Ada Lovelace'],
    status: null,
    startedAt: null,
    finishedAt: null,
    progress: null,
    ...overrides,
  };
}

function makeService(cache = new HardcoverUnmatchedCache()) {
  return new HardcoverUnmatchedService(mockRepo as any, mockClient as any, mockSettingsService as any, mockLibraryService as any, cache);
}

describe('HardcoverUnmatchedService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSettingsService.getSettings.mockResolvedValue(enabledSettings());
    mockSettingsService.getTokenForUser.mockResolvedValue('hc-token');
    // Default: unlocked and locked-inclusive scopes are the same open libraries.
    mockLibraryService.findAccessibleLibraryIds.mockImplementation((_user: unknown, excludePasswordProtected?: boolean | string) => {
      if (excludePasswordProtected === false) return Promise.resolve([1, 2]);
      return Promise.resolve([1, 2]);
    });
    mockRepo.findLinkedHardcoverBookIds.mockResolvedValue([]);
    mockRepo.findImportCandidateBooks.mockResolvedValue([]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([]);
    mockRepo.findCompletedHardcoverUserBookAttempts.mockResolvedValue([]);
    mockClient.query.mockResolvedValue({ me: [{ user_books: [] }] });
  });

  it('returns unconfigured without calling Hardcover when no token is saved', async () => {
    mockSettingsService.getSettings.mockResolvedValue(
      enabledSettings({ tokenConfigured: false, effectiveEnabled: false, disabledReason: 'missing_token' }),
    );

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.state).toBe('unconfigured');
    expect(result.books).toEqual([]);
    expect(mockClient.query).not.toHaveBeenCalled();
    expect(mockSettingsService.getTokenForUser).not.toHaveBeenCalled();
  });

  it('returns disabled when Hardcover sync is paused', async () => {
    mockSettingsService.getSettings.mockResolvedValue(enabledSettings({ enabled: false, effectiveEnabled: false, disabledReason: 'user_disabled' }));

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.state).toBe('disabled');
    expect(mockClient.query).not.toHaveBeenCalled();
  });

  it('returns empty when Hardcover has no shelf-status books', async () => {
    mockClient.query.mockResolvedValue({ me: [{ user_books: [] }] });

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.state).toBe('empty');
    expect(result.books).toEqual([]);
    expect(result.counts).toEqual({
      all: 0,
      want_to_read: 0,
      reading: 0,
      read: 0,
      on_hold: 0,
      abandoned: 0,
    });
    expect(result.unmatchedCounts).toEqual(result.counts);
  });

  it('includes locally matched Hardcover books and attaches matchedBookId from unlocked libraries', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              book_id: 501,
              status_id: 3,
              edition: { id: 21, isbn_13: '9789999999999', isbn_10: null, image: null },
            }),
          ],
        },
      ],
    });
    mockLibraryService.findAccessibleLibraryIds.mockImplementation((_user: unknown, excludePasswordProtected?: boolean | string) => {
      if (excludePasswordProtected === false) return Promise.resolve([9]);
      return Promise.resolve([9]);
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([localBook({ bookId: 42, isbn13: '9789999999999', status: 'read' })]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(mockLibraryService.findAccessibleLibraryIds).toHaveBeenCalledWith(expect.anything(), true);
    expect(mockLibraryService.findAccessibleLibraryIds).toHaveBeenCalledWith(expect.anything(), false);
    expect(result.state).toBe('ready');
    expect(result.books).toHaveLength(1);
    expect(result.books[0]).toMatchObject({
      hardcoverBookId: 501,
      matchedBookId: 42,
      status: 'read',
    });
    expect(result.counts).toEqual({
      all: 1,
      want_to_read: 0,
      reading: 0,
      read: 1,
      on_hold: 0,
      abandoned: 0,
    });
    expect(result.unmatchedCounts).toEqual({
      all: 0,
      want_to_read: 0,
      reading: 0,
      read: 0,
      on_hold: 0,
      abandoned: 0,
    });
  });

  it('keeps In Library on tied ebook/audiobook copies and prefers the read ebook', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              book_id: 501,
              status_id: 3,
              book: {
                id: 501,
                title: 'Tied Work',
                slug: 'tied-work',
                release_year: 2020,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([
      localBook({ bookId: 42, title: 'Tied Work', primaryFileFormat: 'epub', status: 'read', hardcoverMetadataId: '501' }),
      localBook({ bookId: 43, title: 'Tied Work', primaryFileFormat: 'm4b', status: 'read', hardcoverMetadataId: '501' }),
    ]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.books[0]?.matchedBookId).toBe(42);
    expect(result.unmatchedCounts.read).toBe(0);
  });

  it('counts a Hardcover Read matched only to unread local copies as unmatched for Completed dedup', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              book_id: 501,
              status_id: 3,
              edition: { id: 21, isbn_13: '9789999999999', isbn_10: null, image: null },
              book: {
                id: 501,
                title: 'Unread Local Match',
                slug: 'unread-local-match',
                release_year: 2020,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([
      localBook({ bookId: 42, title: 'Unread Local Match', isbn13: '9789999999999', status: null }),
    ]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.books[0]?.matchedBookId).toBe(42);
    expect(result.counts.read).toBe(1);
    expect(result.unmatchedCounts.read).toBe(1);
  });

  it('does not treat a wrong title_author state as a completed local match for dedup', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              id: 2001,
              book_id: 801,
              status_id: 3,
              edition: { id: 21, isbn_13: null, isbn_10: null, image: null },
              book: {
                id: 801,
                title: 'Alloy Saga: The First Alloy',
                slug: 'alloy-saga-the-first-alloy',
                release_year: 2006,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([localBook({ bookId: 42, title: 'Alloy Saga: Hidden Chronicle', status: 'read' })]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([
      {
        bookId: 42,
        hardcoverBookId: 801,
        matchMethod: 'title_author',
        matchError: null,
      },
    ]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    // Shelf may still surface the stored link; Completed unmatchedCounts must not drop the HC Read.
    expect(result.books[0]?.matchedBookId).toBe(42);
    expect(result.unmatchedCounts.read).toBe(1);
  });

  it('rejects fuzzy matches between different series volumes for matching', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              id: 2002,
              book_id: 802,
              status_id: 3,
              edition: { id: 22, isbn_13: null, isbn_10: null, image: null },
              book: {
                id: 802,
                title: 'Orchard Tales: Autumn Harvest',
                slug: 'orchard-tales-autumn-harvest',
                release_year: 2021,
                cached_contributors: [{ author: { name: 'Farm Writer' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([
      localBook({
        bookId: 42,
        title: 'Orchard Tales: Spring Planting',
        authors: ['Farm Writer'],
        status: 'read',
        isbn13: null,
        isbn10: null,
      }),
    ]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.books[0]?.matchedBookId).toBeNull();
    expect(result.unmatchedCounts.read).toBe(1);
  });

  it('counts tied ebook/audiobook copies without Hardcover ids as a completed local match', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              id: 3101,
              book_id: 901,
              status_id: 3,
              edition: { id: 31, isbn_13: null, isbn_10: null, image: null },
              book: {
                id: 901,
                title: 'Harbor Lights',
                slug: 'harbor-lights',
                release_year: 2019,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([
      localBook({
        bookId: 42,
        title: 'Harbor Lights',
        authors: ['Ada Lovelace'],
        primaryFileFormat: 'epub',
        status: 'read',
        isbn13: null,
        isbn10: null,
        hardcoverMetadataId: null,
        linkGroupId: 8,
      }),
      localBook({
        bookId: 43,
        title: 'Harbor Lights',
        authors: ['Ada Lovelace'],
        primaryFileFormat: 'm4b',
        status: 'read',
        isbn13: null,
        isbn10: null,
        hardcoverMetadataId: null,
        linkGroupId: 8,
      }),
    ]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    // Shelf matching still refuses fuzzy ties (no matchedBookId), but Completed dedup covers the work.
    expect(result.books[0]?.matchedBookId).toBeNull();
    expect(result.counts.read).toBe(1);
    expect(result.unmatchedCounts.read).toBe(0);
  });

  it('treats a completed Hardcover user-book attempt as counting coverage for bare-subtitle locals', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              id: 3102,
              book_id: 902,
              status_id: 3,
              edition: { id: 32, isbn_13: null, isbn_10: null, image: null },
              book: {
                id: 902,
                title: 'River Chronicle: First Crossing',
                slug: 'river-chronicle-first-crossing',
                release_year: 2006,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([
      localBook({
        bookId: 55,
        title: 'First Crossing',
        authors: ['Ada Lovelace'],
        status: 'read',
        isbn13: null,
        isbn10: null,
        hardcoverMetadataId: null,
      }),
    ]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([]);
    mockRepo.findCompletedHardcoverUserBookAttempts.mockResolvedValue([{ bookId: 55, hardcoverUserBookId: 3102 }]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.books[0]?.matchedBookId).toBeNull();
    expect(result.unmatchedCounts.read).toBe(0);
  });

  it('does not let a wrong title_author link hide a distinct Hardcover Read when the attempt points at a different local', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              id: 3103,
              book_id: 903,
              status_id: 3,
              edition: { id: 33, isbn_13: null, isbn_10: null, image: null },
              book: {
                id: 903,
                title: 'River Chronicle: First Crossing',
                slug: 'river-chronicle-first-crossing',
                release_year: 2006,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([
      localBook({
        bookId: 61,
        title: 'River Chronicle: Hidden Ledger',
        authors: ['Ada Lovelace'],
        status: 'read',
        isbn13: null,
        isbn10: null,
      }),
      localBook({
        bookId: 62,
        title: 'First Crossing',
        authors: ['Ada Lovelace'],
        status: 'read',
        isbn13: null,
        isbn10: null,
      }),
    ]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([
      {
        bookId: 61,
        hardcoverBookId: 903,
        matchMethod: 'title_author',
        matchError: null,
      },
    ]);
    mockRepo.findCompletedHardcoverUserBookAttempts.mockResolvedValue([{ bookId: 62, hardcoverUserBookId: 3103 }]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    // Wrong stored link may still show In Library; Completed uses the attempt's local copy.
    expect(result.books[0]?.matchedBookId).toBe(61);
    expect(result.unmatchedCounts.read).toBe(0);
  });

  it('still counts a Hardcover Read once when attempt-linked local copies are all unread', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              id: 3104,
              book_id: 904,
              status_id: 3,
              edition: { id: 34, isbn_13: null, isbn_10: null, image: null },
              book: {
                id: 904,
                title: 'Unread Attempt Cover',
                slug: 'unread-attempt-cover',
                release_year: 2015,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockRepo.findImportCandidateBooks.mockResolvedValue([
      localBook({
        bookId: 70,
        title: 'Unread Attempt Cover',
        authors: ['Ada Lovelace'],
        status: null,
        isbn13: null,
        isbn10: null,
      }),
    ]);
    mockRepo.findBookStatesByBookIds.mockResolvedValue([]);
    mockRepo.findCompletedHardcoverUserBookAttempts.mockResolvedValue([{ bookId: 70, hardcoverUserBookId: 3104 }]);

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.counts.read).toBe(1);
    expect(result.unmatchedCounts.read).toBe(1);
  });

  it('keeps private-library attempt coverage silent on the shelf while excluding it from unmatchedCounts', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              id: 3105,
              book_id: 905,
              status_id: 3,
              edition: { id: 35, isbn_13: null, isbn_10: null, image: null },
              book: {
                id: 905,
                title: 'Private Attempt Cover',
                slug: 'private-attempt-cover',
                release_year: 2011,
                cached_contributors: [{ author: { name: 'Ada Lovelace' } }],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    mockLibraryService.findAccessibleLibraryIds.mockImplementation((_user: unknown, excludePasswordProtected?: boolean | string) => {
      if (excludePasswordProtected === false) return Promise.resolve([99]);
      return Promise.resolve([]);
    });
    mockRepo.findImportCandidateBooks.mockImplementation((_userId: number, libraryIds: number[]) => {
      if (libraryIds.includes(99)) {
        return Promise.resolve([
          localBook({
            bookId: 80,
            title: 'Private Attempt Cover',
            authors: ['Ada Lovelace'],
            status: 'read',
            isbn13: null,
            isbn10: null,
          }),
        ]);
      }
      return Promise.resolve([]);
    });
    mockRepo.findCompletedHardcoverUserBookAttempts.mockImplementation((_userId: number, libraryIds: number[]) => {
      if (libraryIds.includes(99)) return Promise.resolve([{ bookId: 80, hardcoverUserBookId: 3105 }]);
      return Promise.resolve([]);
    });

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.books[0]?.matchedBookId).toBeNull();
    expect(result.unmatchedCounts.read).toBe(0);
  });

  it('keeps matchedBookId null for locked private matches while excluding them from unmatchedCounts', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              book_id: 501,
              status_id: 3,
              edition: { id: 21, isbn_13: '9789999999999', isbn_10: null, image: null },
            }),
            hardcoverUserBook({
              id: 1003,
              book_id: 777,
              status_id: 3,
              edition: { id: 30, isbn_13: '9781111111111', isbn_10: null, image: null },
              book: {
                id: 777,
                title: 'Hardcover Only',
                slug: 'hardcover-only',
                release_year: 2010,
                cached_contributors: [],
                image: null,
              },
            }),
          ],
        },
      ],
    });
    // Unlocked scope hides Private Collection; locked-inclusive scope still sees it for dedup.
    mockLibraryService.findAccessibleLibraryIds.mockImplementation((_user: unknown, excludePasswordProtected?: boolean | string) => {
      if (excludePasswordProtected === false) return Promise.resolve([99]);
      return Promise.resolve([]);
    });
    mockRepo.findImportCandidateBooks.mockImplementation((_userId: number, libraryIds: number[]) => {
      if (libraryIds.includes(99)) return Promise.resolve([localBook({ bookId: 42, isbn13: '9789999999999' })]);
      return Promise.resolve([]);
    });

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(mockLibraryService.findAccessibleLibraryIds).toHaveBeenCalledWith(expect.anything(), true);
    expect(mockLibraryService.findAccessibleLibraryIds).toHaveBeenCalledWith(expect.anything(), false);
    expect(result.state).toBe('ready');
    expect(result.books).toHaveLength(2);
    expect(result.books.find((book) => book.hardcoverBookId === 501)).toMatchObject({
      matchedBookId: null,
      status: 'read',
    });
    expect(result.books.find((book) => book.hardcoverBookId === 777)).toMatchObject({
      matchedBookId: null,
      status: 'read',
    });
    expect(result.counts).toEqual({
      all: 2,
      want_to_read: 0,
      reading: 0,
      read: 2,
      on_hold: 0,
      abandoned: 0,
    });
    // Locked private match is excluded from unmatchedCounts so Completed never counts it as Hardcover-only.
    expect(result.unmatchedCounts).toEqual({
      all: 1,
      want_to_read: 0,
      reading: 0,
      read: 1,
      on_hold: 0,
      abandoned: 0,
    });
  });

  it('returns shelf books with date fields, match metadata, and per-status counts', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook(),
            hardcoverUserBook({
              id: 1001,
              book_id: 501,
              status_id: 3,
              rating: null,
              date_added: '2019-06-01',
              updated_at: '2026-12-01T12:00:00.000Z',
              reviewed_at: '2020-02-02T00:00:00.000Z',
              user_book_reads: [{ finished_at: '2019-12-01' }, { finished_at: null }, { finished_at: '2020-01-15T18:30:00.000Z' }],
              book: {
                id: 501,
                title: 'Finished Book',
                slug: 'finished-book',
                release_year: 2018,
                cached_contributors: [{ name: 'Grace Hopper' }],
                image: null,
              },
              edition: { id: 22, isbn_10: null, isbn_13: null, image: { url: 'https://covers.example/finished.jpg' } },
            }),
            hardcoverUserBook({
              id: 1002,
              book_id: 502,
              status_id: 6,
              book: { id: 502, title: 'Ignored', slug: 'ignored', release_year: null, cached_contributors: [], image: null },
            }),
          ],
        },
      ],
    });

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.state).toBe('ready');
    expect(result.stale).toBe(false);
    expect(result.books).toHaveLength(2);
    expect(result.books[0]).toMatchObject({
      hardcoverBookId: 500,
      hardcoverUserBookId: 1000,
      title: 'Unmatched Title',
      authors: ['Ada Lovelace'],
      coverUrl: 'https://covers.example/book.jpg',
      status: 'want_to_read',
      rating: 4.5,
      releaseYear: 2020,
      slug: 'unmatched-title',
      url: 'https://hardcover.app/books/unmatched-title',
      dateAdded: '2020-01-15',
      updatedAt: '2026-12-01T12:00:00.000Z',
      dateRead: null,
      reviewedAt: null,
      matchedBookId: null,
    });
    expect(result.books[1]).toMatchObject({
      hardcoverBookId: 501,
      status: 'read',
      coverUrl: 'https://covers.example/finished.jpg',
      authors: ['Grace Hopper'],
      url: 'https://hardcover.app/books/finished-book',
      dateAdded: '2019-06-01',
      updatedAt: '2026-12-01T12:00:00.000Z',
      dateRead: '2020-01-15T18:30:00.000Z',
      reviewedAt: '2020-02-02T00:00:00.000Z',
      matchedBookId: null,
    });
    expect(result.counts).toEqual({
      all: 2,
      want_to_read: 1,
      reading: 0,
      read: 1,
      on_hold: 0,
      abandoned: 0,
    });
    expect(result.unmatchedCounts).toEqual(result.counts);
    expect(JSON.stringify(result)).not.toContain('hc-token');
  });

  it('maps missing or blank date fields to null and picks the latest finished_at', async () => {
    mockClient.query.mockResolvedValue({
      me: [
        {
          user_books: [
            hardcoverUserBook({
              date_added: '   ',
              updated_at: null,
              reviewed_at: undefined,
              user_book_reads: [{ finished_at: '2021-01-01' }, { finished_at: '2022-05-05T10:00:00Z' }, { finished_at: '' }],
            }),
          ],
        },
      ],
    });

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.books[0]).toMatchObject({
      dateAdded: null,
      updatedAt: null,
      reviewedAt: null,
      dateRead: '2022-05-05T10:00:00Z',
      matchedBookId: null,
    });
  });

  it('serves cached results on a second call without hitting Hardcover again', async () => {
    mockClient.query.mockResolvedValue({ me: [{ user_books: [hardcoverUserBook()] }] });
    const service = makeService();

    const first = await service.getUnmatchedBooks(makeUser());
    const second = await service.getUnmatchedBooks(makeUser());

    expect(first.books).toHaveLength(1);
    expect(second.books).toHaveLength(1);
    expect(mockClient.query).toHaveBeenCalledTimes(1);
  });

  it('bypasses the live cache when refresh=true', async () => {
    mockClient.query.mockResolvedValue({ me: [{ user_books: [hardcoverUserBook()] }] });
    const service = makeService();

    await service.getUnmatchedBooks(makeUser());
    await service.getUnmatchedBooks(makeUser(), true);

    expect(mockClient.query).toHaveBeenCalledTimes(2);
  });

  it('returns stale cached data when a refresh fails after a successful load', async () => {
    mockClient.query.mockResolvedValueOnce({ me: [{ user_books: [hardcoverUserBook()] }] }).mockRejectedValueOnce(new Error('rate limit exceeded'));
    const service = makeService();

    await service.getUnmatchedBooks(makeUser());
    const stale = await service.getUnmatchedBooks(makeUser(), true);

    expect(stale.stale).toBe(true);
    expect(stale.state).toBe('ready');
    expect(stale.books).toHaveLength(1);
    expect(stale.error).toContain('temporarily unavailable');
    expect(JSON.stringify(stale)).not.toContain('hc-token');
  });

  it('returns a soft error state when Hardcover fails with no cache', async () => {
    mockClient.query.mockRejectedValue(new Error('network down'));

    const result = await makeService().getUnmatchedBooks(makeUser());

    expect(result.state).toBe('error');
    expect(result.books).toEqual([]);
    expect(result.error).toContain('temporarily unavailable');
    expect(JSON.stringify(result)).not.toContain('hc-token');
  });

  it('invalidates cached unmatched results for a user', async () => {
    mockClient.query.mockResolvedValue({ me: [{ user_books: [hardcoverUserBook()] }] });
    const cache = new HardcoverUnmatchedCache();
    const service = makeService(cache);

    await service.getUnmatchedBooks(makeUser());
    service.invalidateUser(7);
    await service.getUnmatchedBooks(makeUser());

    expect(mockClient.query).toHaveBeenCalledTimes(2);
  });
});
