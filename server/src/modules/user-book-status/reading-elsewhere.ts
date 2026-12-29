import { isElsewhereReadingAttemptOrigin, type ReadingAttemptOrigin } from '@bookorbit/types';

/** Origins that count as a BookOrbit / device finish for the Completed in BookOrbit shelf. */
export const IN_APP_COMPLETED_ATTEMPT_ORIGINS = ['bookorbit', 'kobo', 'koreader', 'migration'] as const satisfies readonly ReadingAttemptOrigin[];

export function targetOriginForRead(elsewhere: boolean): ReadingAttemptOrigin {
  return elsewhere ? 'elsewhere' : 'manual';
}

export function attemptIsElsewhere(origin: ReadingAttemptOrigin | null | undefined): boolean {
  return origin != null && isElsewhereReadingAttemptOrigin(origin);
}
