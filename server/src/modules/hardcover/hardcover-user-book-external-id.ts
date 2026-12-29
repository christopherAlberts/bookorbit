/**
 * Hardcover status-only imports stamp reading_attempts.external_id as
 * `user-book:<hardcoverUserBookId>`. A second local copy of the same user-book uses
 * `user-book:<hardcoverUserBookId>:book-<localBookId>` so the (user, provider, external_id)
 * unique index stays satisfied. Numeric external ids remain Hardcover read ids and are
 * unrelated to this prefix.
 */

const USER_BOOK_EXTERNAL_ID = /^user-book:(\d+)(?::book-(\d+))?$/i;

export interface ParsedHardcoverUserBookExternalId {
  hardcoverUserBookId: number;
  localBookId: number | null;
}

export function parseHardcoverUserBookExternalId(externalId: string | null | undefined): ParsedHardcoverUserBookExternalId | null {
  if (!externalId) return null;
  const match = USER_BOOK_EXTERNAL_ID.exec(externalId.trim());
  if (!match) return null;
  const hardcoverUserBookId = Number(match[1]);
  if (!Number.isInteger(hardcoverUserBookId) || hardcoverUserBookId <= 0) return null;
  const localBookIdRaw = match[2];
  if (localBookIdRaw == null) return { hardcoverUserBookId, localBookId: null };
  const localBookId = Number(localBookIdRaw);
  if (!Number.isInteger(localBookId) || localBookId <= 0) return { hardcoverUserBookId, localBookId: null };
  return { hardcoverUserBookId, localBookId };
}

export function hardcoverUserBookExternalId(hardcoverUserBookId: number, localBookId?: number): string {
  if (localBookId != null) return `user-book:${hardcoverUserBookId}:book-${localBookId}`;
  return `user-book:${hardcoverUserBookId}`;
}
