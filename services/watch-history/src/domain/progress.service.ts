import { Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '@streamlite/authn';
import { ForbiddenError } from '@streamlite/http';
import { logger } from '@streamlite/logger';
import { WATCH_CONFIG, type WatchConfig } from '../config.js';
import type {
  ProgressResponse,
  PutProgressDto,
  PutProgressResponse,
} from '../http/dto/progress.dto.js';
import {
  ProgressBufferStore,
  type ProgressSnapshot,
} from '../store/progress-buffer.store.js';
import { WatchRepository } from '../store/watch.repository.js';

@Injectable()
export class ProgressService {
  constructor(
    @Inject(WATCH_CONFIG) private readonly config: WatchConfig,
    private readonly bufferStore: ProgressBufferStore,
    private readonly repository: WatchRepository,
  ) {}

  computeCompleted(positionSec: number, durationSec: number): boolean {
    if (durationSec <= 0) {
      return false;
    }
    return positionSec / durationSec >= this.config.completionRatioThreshold;
  }

  /**
   * Records hot playback progress in Redis (`progress:{pid}:{vid}` + `progress:dirty`),
   * transparently falling back to direct PostgreSQL upsert if Redis is unreachable.
   */
  async recordProgress(
    user: AuthenticatedUser,
    dto: PutProgressDto,
    nowMs = Date.now(),
  ): Promise<PutProgressResponse> {
    if (!user.pid) {
      throw new ForbiddenError('Profile-scoped token is required to record progress');
    }

    const clampedPosition =
      dto.durationSec > 0 ? Math.min(dto.positionSec, dto.durationSec) : dto.positionSec;
    const completed = this.computeCompleted(clampedPosition, dto.durationSec);

    const snapshot: ProgressSnapshot = {
      profileId: user.pid,
      userId: user.sub,
      videoId: dto.videoId,
      titleId: dto.titleId,
      positionSec: clampedPosition,
      durationSec: dto.durationSec,
      completed,
      state: dto.state,
      updatedAtMs: nowMs,
    };

    try {
      await this.bufferStore.setProgress(snapshot, this.config.redisProgressTtlSec);
      return {
        videoId: snapshot.videoId,
        titleId: snapshot.titleId,
        positionSec: snapshot.positionSec,
        durationSec: snapshot.durationSec,
        completed: snapshot.completed,
        persistedMode: 'redis_buffered',
        updatedAt: new Date(snapshot.updatedAtMs).toISOString(),
      };
    } catch (err) {
      logger.warn(
        {
          err: err instanceof Error ? err.message : String(err),
          profileId: user.pid,
          videoId: dto.videoId,
        },
        'Redis write-behind unavailable; falling back to direct Postgres progress write',
      );

      await this.repository.upsertProgressBatch([snapshot]);
      return {
        videoId: snapshot.videoId,
        titleId: snapshot.titleId,
        positionSec: snapshot.positionSec,
        durationSec: snapshot.durationSec,
        completed: snapshot.completed,
        persistedMode: 'postgres_fallback',
        updatedAt: new Date(snapshot.updatedAtMs).toISOString(),
      };
    }
  }

  /**
   * Reads hot progress from Redis first, falling back to PostgreSQL on cache miss or Redis outage.
   */
  async getProgress(user: AuthenticatedUser, videoId: string): Promise<ProgressResponse> {
    if (!user.pid) {
      throw new ForbiddenError('Profile-scoped token is required to read progress');
    }

    try {
      const cached = await this.bufferStore.getProgress(user.pid, videoId);
      if (cached) {
        return {
          videoId: cached.videoId,
          titleId: cached.titleId,
          positionSec: cached.positionSec,
          durationSec: cached.durationSec,
          completed: cached.completed,
          source: 'redis',
          lastWatchedAt: new Date(cached.updatedAtMs).toISOString(),
        };
      }
    } catch (err) {
      logger.warn(
        {
          err: err instanceof Error ? err.message : String(err),
          profileId: user.pid,
          videoId,
        },
        'Redis progress read failed; falling back to PostgreSQL',
      );
    }

    const stored = await this.repository.findProgress(user.pid, videoId);
    if (!stored) {
      return {
        videoId,
        titleId: null,
        positionSec: 0,
        durationSec: 0,
        completed: false,
        source: 'default',
        lastWatchedAt: null,
      };
    }

    return {
      videoId: stored.video_id,
      titleId: stored.title_id,
      positionSec: stored.position_sec,
      durationSec: stored.duration_sec,
      completed: stored.completed,
      source: 'postgres',
      lastWatchedAt:
        stored.last_watched_at instanceof Date
          ? stored.last_watched_at.toISOString()
          : String(stored.last_watched_at),
    };
  }

  /**
   * Internal lookup used by WatchGrpcController (`GetPosition`) with Redis-first reads
   * and transparent PostgreSQL fallback.
   */
  async getRawProgressByIds(
    profileId: string,
    videoId: string,
  ): Promise<{ positionSec: number; durationSec: number; completed: boolean }> {
    try {
      const cached = await this.bufferStore.getProgress(profileId, videoId);
      if (cached) {
        return {
          positionSec: cached.positionSec,
          durationSec: cached.durationSec,
          completed: cached.completed,
        };
      }
    } catch (err) {
      logger.warn(
        {
          err: err instanceof Error ? err.message : String(err),
          profileId,
          videoId,
        },
        'Redis progress read failed during gRPC lookup; falling back to PostgreSQL',
      );
    }

    const stored = await this.repository.findProgress(profileId, videoId);
    if (!stored) {
      return { positionSec: 0, durationSec: 0, completed: false };
    }

    return {
      positionSec: stored.position_sec,
      durationSec: stored.duration_sec,
      completed: stored.completed,
    };
  }
}
