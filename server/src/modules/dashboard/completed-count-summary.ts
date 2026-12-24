import type { DashboardCompletedCountResponse, DashboardCompletedHardcoverState, HardcoverUnmatchedBooksState } from '@bookorbit/types';

export interface LocalCompletedBreakdown {
  total: number;
  listenedCount: number;
}

export interface HardcoverCompletedContribution {
  state: DashboardCompletedHardcoverState;
  onlyCount: number;
}

/**
 * Builds the dashboard Completed summary from a local breakdown and an optional
 * Hardcover-only Read count. Hardcover failures and soft-disabled states fall back
 * to the local total without inventing remote numbers.
 */
export function buildCompletedCountSummary(
  local: LocalCompletedBreakdown,
  hardcover: HardcoverCompletedContribution | null,
): DashboardCompletedCountResponse {
  const localCount = Math.max(0, Math.floor(local.total));
  const localListenedCount = Math.min(localCount, Math.max(0, Math.floor(local.listenedCount)));
  const localReadCount = localCount - localListenedCount;

  if (!hardcover || hardcover.state === 'unconfigured' || hardcover.state === 'disabled' || hardcover.state === 'error') {
    return {
      count: localCount,
      localCount,
      localListenedCount,
      localReadCount,
      hardcoverOnlyCount: 0,
      hardcoverState: hardcover?.state ?? 'unconfigured',
    };
  }

  const hardcoverOnlyCount = Math.max(0, Math.floor(hardcover.onlyCount));
  return {
    count: localCount + hardcoverOnlyCount,
    localCount,
    localListenedCount,
    localReadCount,
    hardcoverOnlyCount,
    hardcoverState: hardcover.state,
  };
}

/** Maps the unmatched-shelf soft state onto the Completed summary state. */
export function hardcoverStateFromUnmatched(state: HardcoverUnmatchedBooksState): DashboardCompletedHardcoverState {
  if (state === 'ready' || state === 'empty' || state === 'unconfigured' || state === 'disabled' || state === 'error') {
    return state;
  }
  return 'error';
}
