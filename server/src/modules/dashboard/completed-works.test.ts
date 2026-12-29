import { describe, expect, it } from 'vitest';

import { countLocalCompletedWorks, isRejectedImportPhantom, type CompletedCountLocalBook } from './completed-works';

function book(overrides: Partial<CompletedCountLocalBook> & Pick<CompletedCountLocalBook, 'bookId' | 'title'>): CompletedCountLocalBook {
  return {
    authors: ['Ada Lovelace'],
    primaryFileFormat: 'epub',
    status: 'read',
    linkGroupId: null,
    hardcoverMetadataId: null,
    isbn13: null,
    isbn10: null,
    hasGenuineLocalCompletion: true,
    ...overrides,
  };
}

describe('countLocalCompletedWorks', () => {
  it('counts linked ebook and audiobook copies once and buckets mixed pairs as read by default', () => {
    const result = countLocalCompletedWorks(
      [
        book({ bookId: 1, title: 'Linked Work', primaryFileFormat: 'epub', linkGroupId: 9 }),
        book({ bookId: 2, title: 'Linked Work', primaryFileFormat: 'm4b', linkGroupId: 9 }),
      ],
      [],
      [],
    );

    expect(result).toMatchObject({ total: 1, listenedCount: 0 });
    expect(result.completedWorkBookIds).toEqual(new Set([1, 2]));
  });

  it('counts a mixed work as listened when only the audiobook has genuine local completion evidence', () => {
    const result = countLocalCompletedWorks(
      [
        book({
          bookId: 1,
          title: 'Mixed Work',
          primaryFileFormat: 'epub',
          linkGroupId: 9,
          hasGenuineLocalCompletion: false,
        }),
        book({
          bookId: 2,
          title: 'Mixed Work',
          primaryFileFormat: 'm4b',
          linkGroupId: 9,
          hasGenuineLocalCompletion: true,
        }),
      ],
      [],
      [],
    );

    expect(result).toMatchObject({ total: 1, listenedCount: 1 });
  });

  it('counts audiobook-only works as listened', () => {
    const result = countLocalCompletedWorks([book({ bookId: 3, title: 'Audio Only', primaryFileFormat: 'mp3', linkGroupId: null })], [], []);
    expect(result).toEqual({ total: 1, listenedCount: 1, completedWorkBookIds: new Set([3]) });
  });

  it('merges duplicate editions via conservative title matching', () => {
    const result = countLocalCompletedWorks(
      [
        book({ bookId: 10, title: 'The River Chronicle', authors: ['River Author'] }),
        book({ bookId: 11, title: 'The River Chronicle: Enhanced Edition', authors: ['River Author'] }),
      ],
      [],
      [],
    );
    expect(result.total).toBe(1);
  });

  it('merges copies that share a Hardcover user-book attempt', () => {
    const result = countLocalCompletedWorks(
      [
        book({ bookId: 20, title: 'Attempt Ebook', primaryFileFormat: 'epub' }),
        book({ bookId: 21, title: 'Attempt Audio', primaryFileFormat: 'm4b' }),
      ],
      [],
      [
        { bookId: 20, hardcoverUserBookId: 5001 },
        { bookId: 21, hardcoverUserBookId: 5001 },
      ],
    );
    expect(result.total).toBe(1);
    expect(result.listenedCount).toBe(0);
  });

  it('merges copies that share a Hardcover book id and keeps unread siblings inside the completed work', () => {
    const result = countLocalCompletedWorks(
      [
        book({ bookId: 30, title: 'State Ebook', status: 'read' }),
        book({ bookId: 31, title: 'State Audio', status: 'unread', primaryFileFormat: 'm4b' }),
      ],
      [
        { bookId: 30, hardcoverBookId: 900, matchMethod: 'isbn', matchError: null, lastSyncedStatus: 'read' },
        { bookId: 31, hardcoverBookId: 900, matchMethod: 'isbn', matchError: null, lastSyncedStatus: null },
      ],
      [],
    );
    expect(result.total).toBe(1);
    expect(result.completedWorkBookIds).toEqual(new Set([30, 31]));
  });

  it('does not collapse different series volumes into one work', () => {
    const result = countLocalCompletedWorks(
      [
        book({ bookId: 40, title: 'Orchard Tales: Spring Planting', authors: ['Farm Writer'] }),
        book({ bookId: 41, title: 'Orchard Tales: Autumn Harvest', authors: ['Farm Writer'] }),
      ],
      [],
      [],
    );
    expect(result.total).toBe(2);
  });

  it('does not count a rejected title_author import ghost as an extra local work', () => {
    const ghost = book({
      bookId: 207,
      title: 'Alloy Saga: Hidden Chronicle',
      authors: ['Brandon Author'],
      hasGenuineLocalCompletion: false,
    });
    const genuine = book({
      bookId: 488,
      title: 'The First Alloy',
      authors: ['Brandon Author'],
      primaryFileFormat: 'm4b',
      hasGenuineLocalCompletion: true,
    });
    const states = [
      {
        bookId: 207,
        hardcoverBookId: 369692,
        matchMethod: 'title_author',
        matchError: null,
        lastSyncedStatus: 'read',
      },
    ];
    const hardcoverTitlesByBookId = new Map<number, string | null>([[369692, 'Alloy Saga: The First Alloy']]);

    expect(isRejectedImportPhantom(ghost, states, hardcoverTitlesByBookId)).toBe(true);

    const withGhost = countLocalCompletedWorks([ghost, genuine], states, [], { hardcoverTitlesByBookId });
    expect(withGhost.total).toBe(1);
    expect(withGhost.completedWorkBookIds).toEqual(new Set([488]));

    const withoutTitles = countLocalCompletedWorks([ghost, genuine], states, []);
    expect(withoutTitles.total).toBe(2);
  });

  it('still counts a genuine local completion even when a title_author link looks wrong', () => {
    const result = countLocalCompletedWorks(
      [
        book({
          bookId: 50,
          title: 'Alloy Saga: Hidden Chronicle',
          authors: ['Brandon Author'],
          hasGenuineLocalCompletion: true,
        }),
      ],
      [
        {
          bookId: 50,
          hardcoverBookId: 369692,
          matchMethod: 'title_author',
          matchError: null,
          lastSyncedStatus: 'read',
        },
      ],
      [],
      { hardcoverTitlesByBookId: new Map([[369692, 'Alloy Saga: The First Alloy']]) },
    );

    expect(result.total).toBe(1);
  });

  it('keeps the Completed total stable when a genuine finish is only relabeled Read elsewhere', () => {
    const states = [
      {
        bookId: 60,
        hardcoverBookId: 369692,
        matchMethod: 'title_author',
        matchError: null,
        lastSyncedStatus: 'read',
      },
    ];
    const titles = { hardcoverTitlesByBookId: new Map([[369692, 'Alloy Saga: The First Alloy']]) };
    const bookOrbit = book({
      bookId: 60,
      title: 'Alloy Saga: Hidden Chronicle',
      authors: ['Brandon Author'],
      hasGenuineLocalCompletion: true,
    });
    const elsewhere = book({
      bookId: 60,
      title: 'Alloy Saga: Hidden Chronicle',
      authors: ['Brandon Author'],
      hasGenuineLocalCompletion: true,
    });

    expect(countLocalCompletedWorks([bookOrbit], states, [], titles).total).toBe(1);
    expect(countLocalCompletedWorks([elsewhere], states, [], titles).total).toBe(1);
  });

  it('keeps Hardcover user-book grouping when the attempt stamp survives an elsewhere/manual origin switch', () => {
    const result = countLocalCompletedWorks(
      [
        book({ bookId: 70, title: 'Imported Ebook', primaryFileFormat: 'epub', hasGenuineLocalCompletion: false }),
        book({ bookId: 71, title: 'Imported Audio', primaryFileFormat: 'm4b', hasGenuineLocalCompletion: false }),
      ],
      [],
      [
        { bookId: 70, hardcoverUserBookId: 88001 },
        { bookId: 71, hardcoverUserBookId: 88001 },
      ],
    );

    expect(result.total).toBe(1);
    expect(result.listenedCount).toBe(0);
    expect(result.completedWorkBookIds).toEqual(new Set([70, 71]));
  });

  it('keeps mixed listened bucketing when the ebook copy is a non-genuine Hardcover import', () => {
    const result = countLocalCompletedWorks(
      [
        book({
          bookId: 80,
          title: 'Imported Pair',
          primaryFileFormat: 'epub',
          linkGroupId: 12,
          hasGenuineLocalCompletion: false,
        }),
        book({
          bookId: 81,
          title: 'Imported Pair',
          primaryFileFormat: 'm4b',
          linkGroupId: 12,
          hasGenuineLocalCompletion: true,
        }),
      ],
      [],
      [],
    );

    expect(result).toMatchObject({ total: 1, listenedCount: 1 });
  });
});
