import { isAudioFormat } from '@bookorbit/types';

import { authorsOverlap, titlesCompatibleForWork } from '../../common/utils/work-title.utils';

/**
 * Distinct-work counting for the dashboard Completed tile.
 *
 * Local copies become one work when they share a book_links group, the same Hardcover
 * identity (metadata id, stored hardcover_book_id, or hardcover user-book attempt), or a
 * conservative same-title-and-author match (edition subtitles merge; series subtitles do not).
 *
 * Breakdown rule for a mixed ebook + audiobook work: count as read, not listened. A work is
 * listened only when every locally completed copy is audiobook-primary.
 */

export interface CompletedCountLocalBook {
  bookId: number;
  title: string | null;
  authors: string[];
  primaryFileFormat: string | null;
  status: string | null;
  linkGroupId: number | null;
  hardcoverMetadataId: string | null;
  isbn13: string | null;
  isbn10: string | null;
}

export interface CompletedCountHardcoverState {
  bookId: number;
  hardcoverBookId: number | null;
  matchMethod: string | null;
  matchError: string | null;
}

export interface CompletedCountHardcoverAttempt {
  bookId: number;
  hardcoverUserBookId: number;
}

export interface LocalCompletedWorkBreakdown {
  total: number;
  listenedCount: number;
  /** Every local book id that belongs to a work with at least one read copy. */
  completedWorkBookIds: ReadonlySet<number>;
}

export { authorsOverlap, isPlausibleTitleAuthorLink, normalizeComparableText, titlesCompatibleForWork } from '../../common/utils/work-title.utils';

class UnionFind {
  private readonly parent = new Map<number, number>();

  add(id: number): void {
    if (!this.parent.has(id)) this.parent.set(id, id);
  }

  find(id: number): number {
    this.add(id);
    let root = id;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    let cursor = id;
    while (cursor !== root) {
      const next = this.parent.get(cursor)!;
      this.parent.set(cursor, root);
      cursor = next;
    }
    return root;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

export function countLocalCompletedWorks(
  books: readonly CompletedCountLocalBook[],
  states: readonly CompletedCountHardcoverState[],
  attempts: readonly CompletedCountHardcoverAttempt[],
): LocalCompletedWorkBreakdown {
  const byId = new Map(books.map((book) => [book.bookId, book]));
  const uf = new UnionFind();
  for (const book of books) uf.add(book.bookId);

  const byLinkGroup = new Map<number, number[]>();
  for (const book of books) {
    if (book.linkGroupId == null) continue;
    const members = byLinkGroup.get(book.linkGroupId) ?? [];
    members.push(book.bookId);
    byLinkGroup.set(book.linkGroupId, members);
  }
  for (const members of byLinkGroup.values()) {
    for (let i = 1; i < members.length; i++) uf.union(members[0]!, members[i]!);
  }

  const byHardcoverBookId = new Map<number, number[]>();
  for (const state of states) {
    if (state.matchError || state.hardcoverBookId == null) continue;
    if (!byId.has(state.bookId)) continue;
    const members = byHardcoverBookId.get(state.hardcoverBookId) ?? [];
    members.push(state.bookId);
    byHardcoverBookId.set(state.hardcoverBookId, members);
  }
  for (const members of byHardcoverBookId.values()) {
    for (let i = 1; i < members.length; i++) uf.union(members[0]!, members[i]!);
  }

  const byMetadataId = new Map<string, number[]>();
  for (const book of books) {
    const metadataId = book.hardcoverMetadataId?.trim();
    if (!metadataId) continue;
    const key = metadataId.toLowerCase();
    const members = byMetadataId.get(key) ?? [];
    members.push(book.bookId);
    byMetadataId.set(key, members);
  }
  for (const members of byMetadataId.values()) {
    for (let i = 1; i < members.length; i++) uf.union(members[0]!, members[i]!);
  }

  const byUserBookId = new Map<number, number[]>();
  for (const attempt of attempts) {
    if (!byId.has(attempt.bookId)) continue;
    const members = byUserBookId.get(attempt.hardcoverUserBookId) ?? [];
    members.push(attempt.bookId);
    byUserBookId.set(attempt.hardcoverUserBookId, members);
  }
  for (const members of byUserBookId.values()) {
    for (let i = 1; i < members.length; i++) uf.union(members[0]!, members[i]!);
  }

  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i++) {
    const left = byId.get(ids[i]!)!;
    for (let j = i + 1; j < ids.length; j++) {
      const right = byId.get(ids[j]!)!;
      if (!titlesCompatibleForWork(left.title, right.title)) continue;
      if (!authorsOverlap(left.authors, right.authors)) continue;
      uf.union(left.bookId, right.bookId);
    }
  }

  const membersByRoot = new Map<number, CompletedCountLocalBook[]>();
  for (const book of books) {
    const root = uf.find(book.bookId);
    const members = membersByRoot.get(root) ?? [];
    members.push(book);
    membersByRoot.set(root, members);
  }

  const completedWorkBookIds = new Set<number>();
  let total = 0;
  let listenedCount = 0;

  for (const members of membersByRoot.values()) {
    const readMembers = members.filter((book) => book.status === 'read');
    if (readMembers.length === 0) continue;
    total += 1;
    for (const book of members) completedWorkBookIds.add(book.bookId);
    const allListened = readMembers.every((book) => book.primaryFileFormat != null && isAudioFormat(book.primaryFileFormat));
    if (allListened) listenedCount += 1;
  }

  return { total, listenedCount, completedWorkBookIds };
}
