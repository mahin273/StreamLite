import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { logger } from '@streamlite/logger';
import { WATCH_CONFIG, type WatchConfig } from '../config.js';
import { ProgressBufferStore } from '../store/progress-buffer.store.js';
import { WatchRepository } from '../store/watch.repository.js';

@Injectable()
export class ProgressFlushWorker implements OnModuleInit, OnModuleDestroy {
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private activeFlushPromise: Promise<number> | null = null;

  constructor(
    @Inject(WATCH_CONFIG) private readonly config: WatchConfig,
    private readonly bufferStore: ProgressBufferStore,
    private readonly repository: WatchRepository,
  ) {}

  onModuleInit(): void {
    if (this.config.autoStartFlusher) {
      this.start();
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.stopAndFlush();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Shutdown progress flush failed because backing store is unavailable',
      );
    }
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    logger.info(
      {
        flushIntervalMs: this.config.flushIntervalMs,
        flushBatchSize: this.config.flushBatchSize,
      },
      'Started watch progress write-behind flusher',
    );
    this.scheduleNext(this.config.flushIntervalMs);
  }

  /**
   * Stops scheduling new background ticks, waits for any in-flight flush, and drains remaining
   * dirty keys from Redis before Postgres pool shutdown.
   */
  async stopAndFlush(): Promise<number> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeFlushPromise) {
      await this.activeFlushPromise.catch(() => {});
    }
    return this.flushAll();
  }

  /**
   * Drains up to one batch of dirty progress keys from Redis into PostgreSQL.
   * Restores popped keys to `progress:dirty` if the PostgreSQL transaction fails.
   */
  async flushBatch(): Promise<number> {
    const members = await this.bufferStore.popDirtyMembers(this.config.flushBatchSize);
    if (members.length === 0) {
      return 0;
    }

    try {
      const snapshots = await this.bufferStore.readBatchByMembers(members);
      if (snapshots.length === 0) {
        return 0;
      }
      const written = await this.repository.upsertProgressBatch(snapshots);
      logger.debug({ flushedCount: written }, 'Flushed write-behind progress batch to PostgreSQL');
      return written;
    } catch (err) {
      logger.error(
        { err, memberCount: members.length },
        'Progress flush failed; restoring dirty keys back to Redis set',
      );
      await this.bufferStore.restoreDirtyMembers(members).catch((restoreErr) => {
        logger.error({ restoreErr }, 'Failed to restore dirty progress keys to Redis');
      });
      throw err;
    }
  }

  /**
   * Drains all currently pending dirty batches sequentially (used on SIGTERM shutdown and tests).
   */
  async flushAll(): Promise<number> {
    let totalFlushed = 0;
    while (true) {
      const batchCount = await this.flushBatch();
      totalFlushed += batchCount;
      if (batchCount === 0) {
        break;
      }
    }
    return totalFlushed;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(async () => {
      if (!this.running) {
        return;
      }
      try {
        this.activeFlushPromise = this.flushBatch();
        const flushed = await this.activeFlushPromise;
        // Drain faster when a full batch was present; otherwise wait full interval
        const nextDelay =
          flushed >= this.config.flushBatchSize ? 100 : this.config.flushIntervalMs;
        this.scheduleNext(nextDelay);
      } catch (err) {
        logger.error({ err }, 'Unhandled error in background progress flush tick');
        this.scheduleNext(this.config.flushIntervalMs);
      } finally {
        this.activeFlushPromise = null;
      }
    }, delayMs);
    this.timer.unref();
  }
}
