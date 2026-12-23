import { Injectable } from '@nestjs/common';
import type { HardcoverUnmatchedBooksResponse } from '@bookorbit/types';

import { StatsCache } from '../../common/cache/stats-cache';

const CACHE_TTL_MS = 20 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
const CACHE_KEY = 'unmatched-books';

@Injectable()
export class HardcoverUnmatchedCache {
  private readonly live = new StatsCache({ ttlMs: CACHE_TTL_MS, maxEntries: CACHE_MAX_ENTRIES });
  private readonly lastGood = new Map<number, { value: HardcoverUnmatchedBooksResponse; at: number }>();

  scope(userId: number): string {
    return `hardcover-unmatched:${userId}`;
  }

  async getLive(userId: number, load: () => Promise<HardcoverUnmatchedBooksResponse>): Promise<HardcoverUnmatchedBooksResponse> {
    return this.live.get(this.scope(userId), CACHE_KEY, load);
  }

  remember(userId: number, value: HardcoverUnmatchedBooksResponse): void {
    if (value.state !== 'ready' && value.state !== 'empty') return;
    this.lastGood.set(userId, { value, at: Date.now() });
  }

  getLastGood(userId: number): HardcoverUnmatchedBooksResponse | null {
    const entry = this.lastGood.get(userId);
    return entry ? entry.value : null;
  }

  /** Drop the TTL cache so the next read refetches, but keep last-good for soft failures. */
  forgetLive(userId: number): void {
    this.live.clearForScope(this.scope(userId));
  }

  invalidateUser(userId: number): void {
    this.forgetLive(userId);
    this.lastGood.delete(userId);
  }
}
