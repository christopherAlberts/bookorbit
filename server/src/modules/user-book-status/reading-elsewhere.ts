import { isElsewhereReadingAttemptOrigin, type ReadingAttemptOrigin } from '@bookorbit/types';

/**
 * Origins that mean a BookOrbit / device / explicit in-app finish for the
 * Completed in BookOrbit shelf. Evaluated on the latest completed attempt only.
 * Leftover `hardcover` and picker `elsewhere` are intentionally absent.
 */
export const IN_APP_COMPLETED_ATTEMPT_ORIGINS = [
  'bookorbit',
  'kobo',
  'koreader',
  'migration',
  'manual',
] as const satisfies readonly ReadingAttemptOrigin[];

export function isInAppCompletedAttemptOrigin(origin: ReadingAttemptOrigin | null | undefined): boolean {
  return origin != null && (IN_APP_COMPLETED_ATTEMPT_ORIGINS as readonly string[]).includes(origin);
}

export function targetOriginForRead(elsewhere: boolean): ReadingAttemptOrigin {
  return elsewhere ? 'elsewhere' : 'manual';
}

export function attemptIsElsewhere(origin: ReadingAttemptOrigin | null | undefined): boolean {
  return origin != null && isElsewhereReadingAttemptOrigin(origin);
}
