import { describe, expect, it } from 'vitest';

import { buildCompletedCountSummary, hardcoverStateFromUnmatched } from './completed-count-summary';

describe('buildCompletedCountSummary', () => {
  it('deduplicates local read rows with Hardcover-only reads (21 local / 91 HC / 20 overlap -> 92)', () => {
    // 19 linked + 1 fuzzy overlap = 20 matched; 91 - 20 = 71 Hardcover-only; 21 + 71 = 92.
    const result = buildCompletedCountSummary({ total: 21, listenedCount: 2 }, { state: 'ready', onlyCount: 71 });

    expect(result).toEqual({
      count: 92,
      localCount: 21,
      localListenedCount: 2,
      localReadCount: 19,
      hardcoverOnlyCount: 71,
      hardcoverState: 'ready',
    });
    expect(result.count).not.toBe(21 + 91);
  });

  it('falls back to the local total when Hardcover is unconfigured', () => {
    expect(buildCompletedCountSummary({ total: 21, listenedCount: 2 }, { state: 'unconfigured', onlyCount: 71 })).toEqual({
      count: 21,
      localCount: 21,
      localListenedCount: 2,
      localReadCount: 19,
      hardcoverOnlyCount: 0,
      hardcoverState: 'unconfigured',
    });
  });

  it('falls back to the local total when Hardcover is disabled', () => {
    expect(buildCompletedCountSummary({ total: 5, listenedCount: 1 }, { state: 'disabled', onlyCount: 40 })).toMatchObject({
      count: 5,
      hardcoverOnlyCount: 0,
      hardcoverState: 'disabled',
    });
  });

  it('falls back to the local total when Hardcover errors', () => {
    expect(buildCompletedCountSummary({ total: 8, listenedCount: 0 }, { state: 'error', onlyCount: 12 })).toMatchObject({
      count: 8,
      hardcoverOnlyCount: 0,
      hardcoverState: 'error',
    });
  });

  it('treats a missing Hardcover contribution as unconfigured', () => {
    expect(buildCompletedCountSummary({ total: 3, listenedCount: 1 }, null)).toMatchObject({
      count: 3,
      hardcoverOnlyCount: 0,
      hardcoverState: 'unconfigured',
    });
  });

  it('keeps an empty Hardcover shelf as a zero Hardcover-only contribution', () => {
    expect(buildCompletedCountSummary({ total: 4, listenedCount: 4 }, { state: 'empty', onlyCount: 0 })).toEqual({
      count: 4,
      localCount: 4,
      localListenedCount: 4,
      localReadCount: 0,
      hardcoverOnlyCount: 0,
      hardcoverState: 'empty',
    });
  });

  it('clamps listened count so it never exceeds the local total', () => {
    expect(buildCompletedCountSummary({ total: 2, listenedCount: 9 }, { state: 'ready', onlyCount: 1 })).toMatchObject({
      localCount: 2,
      localListenedCount: 2,
      localReadCount: 0,
      count: 3,
    });
  });

  it('floors negative inputs instead of inventing counts', () => {
    expect(buildCompletedCountSummary({ total: -3, listenedCount: -1 }, { state: 'ready', onlyCount: -5 })).toEqual({
      count: 0,
      localCount: 0,
      localListenedCount: 0,
      localReadCount: 0,
      hardcoverOnlyCount: 0,
      hardcoverState: 'ready',
    });
  });
});

describe('hardcoverStateFromUnmatched', () => {
  it('passes through known unmatched soft states', () => {
    expect(hardcoverStateFromUnmatched('ready')).toBe('ready');
    expect(hardcoverStateFromUnmatched('empty')).toBe('empty');
    expect(hardcoverStateFromUnmatched('unconfigured')).toBe('unconfigured');
    expect(hardcoverStateFromUnmatched('disabled')).toBe('disabled');
    expect(hardcoverStateFromUnmatched('error')).toBe('error');
  });
});
