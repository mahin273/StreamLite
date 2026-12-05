import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';

export const WATCH_REDIS_CLIENT = 'WATCH_REDIS_CLIENT';

export type PlaybackProgressState = 'playing' | 'paused' | 'ended';

export interface ProgressSnapshot {
  profileId: string;
  userId?: string | undefined;
  videoId: string;
  titleId: string;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  state: PlaybackProgressState;
  updatedAtMs: number;
}

@Injectable()
export class ProgressBufferStore {
  private static readonly DIRTY_SET_KEY = 'progress:dirty';

  constructor(@Inject(WATCH_REDIS_CLIENT) private readonly redis: Redis) {}

  static dirtyMember(profileId: string, videoId: string): string {
    return `${profileId}:${videoId}`;
  }

  static progressHashKey(profileId: string, videoId: string): string {
    return `progress:${profileId}:${videoId}`;
  }

  /**
   * Stores latest progress in Redis hash `progress:{pid}:{vid}` and marks `{pid}:{vid}`
   * in `progress:dirty` within one atomic Redis MULTI/EXEC batch.
   */
  async setProgress(snapshot: ProgressSnapshot, ttlSec: number): Promise<void> {
    const hashKey = ProgressBufferStore.progressHashKey(snapshot.profileId, snapshot.videoId);
    const member = ProgressBufferStore.dirtyMember(snapshot.profileId, snapshot.videoId);

    const tx = this.redis.multi();
    tx.hset(hashKey, {
      profileId: snapshot.profileId,
      ...(snapshot.userId ? { userId: snapshot.userId } : {}),
      videoId: snapshot.videoId,
      titleId: snapshot.titleId,
      positionSec: String(snapshot.positionSec),
      durationSec: String(snapshot.durationSec),
      completed: snapshot.completed ? '1' : '0',
      state: snapshot.state,
      updatedAtMs: String(snapshot.updatedAtMs),
    });
    tx.expire(hashKey, ttlSec);
    tx.sadd(ProgressBufferStore.DIRTY_SET_KEY, member);

    const results = await tx.exec();
    if (!results) {
      throw new Error('Redis MULTI pipeline returned null');
    }
    for (const [err] of results) {
      if (err) {
        throw err;
      }
    }
  }

  /**
   * Reads hot progress hash from Redis (`progress:{pid}:{vid}`) if cached.
   */
  async getProgress(profileId: string, videoId: string): Promise<ProgressSnapshot | null> {
    const hashKey = ProgressBufferStore.progressHashKey(profileId, videoId);
    const raw = await this.redis.hgetall(hashKey);
    return ProgressBufferStore.parseHash(raw);
  }

  /**
   * Atomically pops up to `batchSize` dirty `{profileId}:{videoId}` entries via SPOP
   * so concurrent heartbeats re-add themselves cleanly to `progress:dirty`.
   */
  async popDirtyMembers(batchSize: number): Promise<string[]> {
    const popped = await this.redis.spop(ProgressBufferStore.DIRTY_SET_KEY, batchSize);
    if (!Array.isArray(popped)) {
      return popped ? [popped] : [];
    }
    return popped.filter((m): m is string => typeof m === 'string' && m.length > 0);
  }

  /**
   * Reads hashes for popped dirty members using a single Redis pipeline.
   */
  async readBatchByMembers(members: readonly string[]): Promise<ProgressSnapshot[]> {
    if (members.length === 0) {
      return [];
    }

    const pipeline = this.redis.pipeline();
    for (const member of members) {
      pipeline.hgetall(`progress:${member}`);
    }

    const results = await pipeline.exec();
    if (!results) {
      return [];
    }

    const snapshots: ProgressSnapshot[] = [];
    for (const [err, value] of results) {
      if (err || typeof value !== 'object' || value === null) {
        continue;
      }
      const parsed = ProgressBufferStore.parseHash(value as Record<string, string>);
      if (parsed) {
        snapshots.push(parsed);
      }
    }

    return snapshots;
  }

  /**
   * Re-adds dirty members back to `progress:dirty` when a PostgreSQL batch upsert fails.
   */
  async restoreDirtyMembers(members: readonly string[]): Promise<void> {
    if (members.length === 0) {
      return;
    }
    await this.redis.sadd(ProgressBufferStore.DIRTY_SET_KEY, ...members);
  }

  async ping(): Promise<boolean> {
    const res = await this.redis.ping();
    return res === 'PONG';
  }

  /**
   * Deletes one video progress hash and its dirty-set marker cleanly so deleted history
   * cannot be served stale from Redis or resurrected by the background flush worker.
   */
  async deleteProgress(profileId: string, videoId: string): Promise<void> {
    const hashKey = ProgressBufferStore.progressHashKey(profileId, videoId);
    const member = ProgressBufferStore.dirtyMember(profileId, videoId);
    const tx = this.redis.multi();
    tx.del(hashKey);
    tx.srem(ProgressBufferStore.DIRTY_SET_KEY, member);
    await tx.exec();
  }

  /**
   * Uses cursor-based Redis SCAN (never KEYS) to evict all cached progress hashes and
   * dirty-set members belonging to `profileId`.
   */
  async clearProfileProgress(profileId: string): Promise<number> {
    const pattern = `progress:${profileId}:*`;
    let cursor = '0';
    let removed = 0;

    do {
      const [nextCursor, keys] = await this.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        const dirtyMembers = keys.map((key) => key.slice('progress:'.length));
        const tx = this.redis.multi();
        tx.del(...keys);
        tx.srem(ProgressBufferStore.DIRTY_SET_KEY, ...dirtyMembers);
        await tx.exec();
        removed += keys.length;
      }
    } while (cursor !== '0');

    return removed;
  }

  private static parseHash(raw: Record<string, string>): ProgressSnapshot | null {
    const profileId = raw['profileId'];
    const userId = raw['userId'];
    const videoId = raw['videoId'];
    const titleId = raw['titleId'];
    const positionStr = raw['positionSec'];
    const durationStr = raw['durationSec'];
    const updatedAtStr = raw['updatedAtMs'];

    if (!profileId || !videoId || !titleId || positionStr === undefined || durationStr === undefined) {
      return null;
    }

    const positionSec = Number(positionStr);
    const durationSec = Number(durationStr);
    const updatedAtMs = Number(updatedAtStr ?? Date.now());
    if (!Number.isFinite(positionSec) || !Number.isFinite(durationSec)) {
      return null;
    }

    const stateRaw = raw['state'];
    const state: PlaybackProgressState =
      stateRaw === 'paused' || stateRaw === 'ended' ? stateRaw : 'playing';

    return {
      profileId,
      ...(userId ? { userId } : {}),
      videoId,
      titleId,
      positionSec,
      durationSec,
      completed: raw['completed'] === '1',
      state,
      updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : Date.now(),
    };
  }
}
