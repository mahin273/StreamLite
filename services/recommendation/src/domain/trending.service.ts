import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { RECO_CONFIG, type RecoConfig } from '../config.js';
import { RecoRepository } from '../store/reco.repository.js';
import { computeDecayedWeight } from './scoring.js';

export const RECO_REDIS_CLIENT = 'RECO_REDIS_CLIENT';

const GLOBAL_TRENDING_KEY = 'trending:global';

@Injectable()
export class TrendingService {
  constructor(
    @Inject(RECO_CONFIG) private readonly config: RecoConfig,
    @Inject(RECO_REDIS_CLIENT) private readonly redis: Redis,
    private readonly repository: RecoRepository,
  ) {}

  static globalKey(): string {
    return GLOBAL_TRENDING_KEY;
  }

  static genreKey(genre: string): string {
    return `trending:genre:${genre.trim().toLowerCase()}`;
  }

  /**
   * Incrementally bumps `trending:global` and `trending:genre:{g}` ZSETs when a play or completion event arrives.
   */
  async bumpTitle(
    titleId: string,
    genres: readonly string[],
    deltaScore: number,
  ): Promise<void> {
    if (deltaScore <= 0) {
      return;
    }

    const multi = this.redis.multi();
    multi.zincrby(GLOBAL_TRENDING_KEY, deltaScore, titleId);
    for (const genre of genres) {
      const normalized = genre.trim().toLowerCase();
      if (normalized) {
        multi.zincrby(TrendingService.genreKey(normalized), deltaScore, titleId);
      }
    }
    await multi.exec();
  }

  /**
   * Immediately scrubs an archived or unpublished title from global and genre trending ZSETs.
   */
  async evictTitle(titleId: string, genres: readonly string[]): Promise<void> {
    const keys = new Set<string>([GLOBAL_TRENDING_KEY]);
    for (const g of genres) {
      const normalized = g.trim().toLowerCase();
      if (normalized) {
        keys.add(TrendingService.genreKey(normalized));
      }
    }

    // Also scan existing genre keys in case genres changed prior to archival
    let cursor = '0';
    do {
      const [nextCursor, found] = await this.redis.scan(
        cursor,
        'MATCH',
        'trending:genre:*',
        'COUNT',
        100,
      );
      cursor = nextCursor;
      for (const k of found) {
        keys.add(k);
      }
    } while (cursor !== '0');

    const pipeline = this.redis.pipeline();
    for (const key of keys) {
      pipeline.zrem(key, titleId);
    }
    await pipeline.exec();
  }

  /**
   * Recomputes decayed trending scores from `title_daily_stats` (`halfLife = 3d`)
   * and atomically refreshes `trending:global` and `trending:genre:{g}` Redis ZSETs.
   */
  async rebuildTrendingZsets(nowMs = Date.now()): Promise<{ titlesRanked: number }> {
    const sinceMs = nowMs - this.config.trendingWindowDays * 86_400_000;
    const sinceDay = new Date(sinceMs).toISOString().slice(0, 10);
    const statRows = await this.repository.listPublishedDailyStatsSince(sinceDay);

    const globalScores = new Map<string, number>();
    const genreScores = new Map<string, Map<string, number>>();

    for (const row of statRows) {
      const dayMs =
        row.day instanceof Date ? row.day.getTime() : new Date(String(row.day)).getTime();
      const rawWeight = row.plays + 0.5 * row.completions;
      const decayed = computeDecayedWeight(
        rawWeight,
        nowMs - dayMs,
        this.config.trendingHalfLifeDays,
      );
      if (decayed <= 0) {
        continue;
      }

      globalScores.set(row.title_id, (globalScores.get(row.title_id) ?? 0) + decayed);

      for (const rawGenre of row.genres ?? []) {
        const g = rawGenre.trim().toLowerCase();
        if (!g) {
          continue;
        }
        let gMap = genreScores.get(g);
        if (!gMap) {
          gMap = new Map<string, number>();
          genreScores.set(g, gMap);
        }
        gMap.set(row.title_id, (gMap.get(row.title_id) ?? 0) + decayed);
      }
    }

    // Collect existing trending keys so archived/aged-out genres clear cleanly
    const keysToReset = new Set<string>([GLOBAL_TRENDING_KEY]);
    let cursor = '0';
    do {
      const [nextCursor, found] = await this.redis.scan(
        cursor,
        'MATCH',
        'trending:genre:*',
        'COUNT',
        100,
      );
      cursor = nextCursor;
      for (const k of found) {
        keysToReset.add(k);
      }
    } while (cursor !== '0');
    for (const g of genreScores.keys()) {
      keysToReset.add(TrendingService.genreKey(g));
    }

    const multi = this.redis.multi();
    for (const key of keysToReset) {
      multi.del(key);
    }

    if (globalScores.size > 0) {
      const args: Array<string | number> = [];
      for (const [titleId, score] of globalScores.entries()) {
        args.push(score, titleId);
      }
      multi.zadd(GLOBAL_TRENDING_KEY, ...args);
    }

    for (const [genre, gMap] of genreScores.entries()) {
      if (gMap.size > 0) {
        const args: Array<string | number> = [];
        for (const [titleId, score] of gMap.entries()) {
          args.push(score, titleId);
        }
        multi.zadd(TrendingService.genreKey(genre), ...args);
      }
    }

    await multi.exec();
    return { titlesRanked: globalScores.size };
  }

  /**
   * Returns trending `titleIds` ordered highest -> lowest score, filtered strictly by
   * `title_meta` (`status = 'published'` and `age_rating <= profileAge`).
   */
  async getTrendingIds(params: {
    profileAge: number;
    genre?: string | undefined;
    limit: number;
    nowMs?: number | undefined;
  }): Promise<string[]> {
    const key = params.genre ? TrendingService.genreKey(params.genre) : GLOBAL_TRENDING_KEY;
    const oversampleStop = params.limit * 4 - 1;

    let candidates = await this.redis.zrevrange(key, 0, oversampleStop);
    if (candidates.length === 0 && (await this.redis.zcard(GLOBAL_TRENDING_KEY)) === 0) {
      await this.rebuildTrendingZsets(params.nowMs);
      candidates = await this.redis.zrevrange(key, 0, oversampleStop);
    }

    if (candidates.length === 0) {
      return [];
    }

    const allowed = await this.repository.filterAllowedPublishedTitleIds(
      candidates,
      params.profileAge,
    );

    return candidates.filter((id) => allowed.has(id)).slice(0, params.limit);
  }

  async pingRedis(): Promise<boolean> {
    return (await this.redis.ping()) === 'PONG';
  }
}
