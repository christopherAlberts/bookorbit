import { describe, expect, it } from 'vitest';

import { hardcoverUserBookExternalId, parseHardcoverUserBookExternalId } from './hardcover-user-book-external-id';

describe('parseHardcoverUserBookExternalId', () => {
  it('parses a primary user-book stamp', () => {
    expect(parseHardcoverUserBookExternalId('user-book:22699280')).toEqual({
      hardcoverUserBookId: 22699280,
      localBookId: null,
    });
  });

  it('parses a second-copy stamp with a local book suffix', () => {
    expect(parseHardcoverUserBookExternalId('user-book:22699280:book-577')).toEqual({
      hardcoverUserBookId: 22699280,
      localBookId: 577,
    });
  });

  it('ignores numeric Hardcover read ids and other shapes', () => {
    expect(parseHardcoverUserBookExternalId('555')).toBeNull();
    expect(parseHardcoverUserBookExternalId('user-book:0')).toBeNull();
    expect(parseHardcoverUserBookExternalId('user-book:12:book-0')).toEqual({
      hardcoverUserBookId: 12,
      localBookId: null,
    });
    expect(parseHardcoverUserBookExternalId(null)).toBeNull();
  });
});

describe('hardcoverUserBookExternalId', () => {
  it('builds primary and second-copy stamps', () => {
    expect(hardcoverUserBookExternalId(1000)).toBe('user-book:1000');
    expect(hardcoverUserBookExternalId(1000, 42)).toBe('user-book:1000:book-42');
  });
});
