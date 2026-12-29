import { describe, expect, it } from 'vitest';

import {
  attemptIsElsewhere,
  isInAppCompletedAttemptOrigin,
  targetOriginForRead,
} from './reading-elsewhere';

describe('reading elsewhere helpers', () => {
  it('treats elsewhere and leftover hardcover origins as Read elsewhere', () => {
    expect(attemptIsElsewhere('elsewhere')).toBe(true);
    expect(attemptIsElsewhere('hardcover')).toBe(true);
    expect(attemptIsElsewhere('manual')).toBe(false);
    expect(attemptIsElsewhere('bookorbit')).toBe(false);
    expect(attemptIsElsewhere(undefined)).toBe(false);
  });

  it('maps the picker choice to an attempt origin', () => {
    expect(targetOriginForRead(true)).toBe('elsewhere');
    expect(targetOriginForRead(false)).toBe('manual');
  });

  it('treats manual and device finishes as in-app for the Completed in BookOrbit shelf', () => {
    expect(isInAppCompletedAttemptOrigin('manual')).toBe(true);
    expect(isInAppCompletedAttemptOrigin('bookorbit')).toBe(true);
    expect(isInAppCompletedAttemptOrigin('kobo')).toBe(true);
    expect(isInAppCompletedAttemptOrigin('koreader')).toBe(true);
    expect(isInAppCompletedAttemptOrigin('migration')).toBe(true);
    expect(isInAppCompletedAttemptOrigin('elsewhere')).toBe(false);
    expect(isInAppCompletedAttemptOrigin('hardcover')).toBe(false);
  });
});
