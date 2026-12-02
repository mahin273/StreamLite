import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { Redis } from 'ioredis';

export const STREAM_REDIS_CLIENT = 'STREAM_REDIS_CLIENT';

const ACQUIRE_SLOT_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[2]))
local active = redis.call('ZCARD', KEYS[1])
if active >= tonumber(ARGV[4]) then
  return { 0, active }
end
redis.call('ZADD', KEYS[1], tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[5]))
return { 1, active + 1 }
`;

const RENEW_SLOT_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[2]))
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score then
  return 0
end
redis.call('ZADD', KEYS[1], tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]))
return 1
`;

export interface AcquireSlotResult {
  acquired: boolean;
  activeCount: number;
  expiresAt: string;
}

export interface RenewSlotResult {
  renewed: boolean;
  expiresAt: string;
}

@Injectable()
export class StreamSlotService implements OnModuleDestroy {
  constructor(@Inject(STREAM_REDIS_CLIENT) private readonly redis: Redis) {}

  async onModuleDestroy(): Promise<void> {
    if (this.redis.status === 'ready' || this.redis.status === 'connecting') {
      await this.redis.quit();
    }
  }

  private static streamsKey(userId: string): string {
    return `streams:${userId}`;
  }

  /**
   * Atomically prunes expired sessions from `streams:{userId}`, enforces `maxConcurrent`,
   * and registers `sessionId` with score `nowMs + ttlSec * 1000`.
   */
  async acquireSlot(
    userId: string,
    sessionId: string,
    maxConcurrent: number,
    ttlSec: number,
    nowMs = Date.now(),
  ): Promise<AcquireSlotResult> {
    const ttlMs = ttlSec * 1000;
    const expiresAtMs = nowMs + ttlMs;
    const keyTtlMs = ttlMs + 60_000;

    const raw = (await this.redis.eval(
      ACQUIRE_SLOT_LUA,
      1,
      StreamSlotService.streamsKey(userId),
      sessionId,
      String(nowMs),
      String(expiresAtMs),
      String(maxConcurrent),
      String(keyTtlMs),
    )) as [number, number];

    const acquired = Number(raw[0]) === 1;
    const activeCount = Number(raw[1]);

    return {
      acquired,
      activeCount,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  /**
   * Extends the expiration score of an active playback session via Lua check-and-update.
   */
  async renewSlot(
    userId: string,
    sessionId: string,
    ttlSec: number,
    nowMs = Date.now(),
  ): Promise<RenewSlotResult> {
    const ttlMs = ttlSec * 1000;
    const expiresAtMs = nowMs + ttlMs;
    const keyTtlMs = ttlMs + 60_000;

    const result = await this.redis.eval(
      RENEW_SLOT_LUA,
      1,
      StreamSlotService.streamsKey(userId),
      sessionId,
      String(nowMs),
      String(expiresAtMs),
      String(keyTtlMs),
    );

    return {
      renewed: Number(result) === 1,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  /**
   * Immediately frees the concurrency slot for `sessionId`. Idempotent.
   */
  async releaseSlot(userId: string, sessionId: string): Promise<boolean> {
    const removed = await this.redis.zrem(StreamSlotService.streamsKey(userId), sessionId);
    return removed > 0;
  }

  /**
   * Returns current non-expired active stream count for `userId` after pruning expired scores.
   */
  async countActiveSlots(userId: string, nowMs = Date.now()): Promise<number> {
    const key = StreamSlotService.streamsKey(userId);
    await this.redis.zremrangebyscore(key, '-inf', nowMs);
    return this.redis.zcard(key);
  }

  /**
   * Verifies Redis connectivity for readiness probes.
   */
  async ping(): Promise<boolean> {
    const res = await this.redis.ping();
    return res === 'PONG';
  }
}
