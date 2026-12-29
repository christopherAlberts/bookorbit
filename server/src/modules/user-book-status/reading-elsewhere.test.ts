import { describe, expect, it } from 'vitest';

import { attemptIsElsewhere, targetOriginForRead } from './reading-elsewhere';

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
});
