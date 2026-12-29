import { describe, expect, it } from 'vitest';

import { countLocalCompletedWorks, type CompletedCountLocalBook } from './completed-works';

function book(overrides: Partial<CompletedCountLocalBook> & Pick<CompletedCountLocalBook, 'bookId' | 'title'>): CompletedCountLocalBook {
  return {
    authors: ['Ada Lovelace'],
    primaryFileFormat: 'epub',
    status: 'read',
    linkGroupId: null,
    hardcoverMetadataId: null,
    isbn13: null,
    isbn10: null,
    ...overrides,
  };
}

describe('countLocalCompletedWorks', () => {
  it('counts linked ebook and audiobook copies once and buckets mixed pairs as read', () => {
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
        { bookId: 30, hardcoverBookId: 900, matchMethod: 'isbn', matchError: null },
        { bookId: 31, hardcoverBookId: 900, matchMethod: 'isbn', matchError: null },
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
});
