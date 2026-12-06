import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Worker } from 'node:worker_threads';
import { logger } from '@streamlite/logger';
import { RECO_CONFIG, type RecoConfig } from '../config.js';
import { RecoRepository } from '../store/reco.repository.js';
import type {
  SimilarityWorkerInput,
  SimilarityWorkerOutput,
} from './similarity.worker.js';

export interface SimilarityRunStats {
  similaritiesWritten: number;
  profileRecsWritten: number;
  ranOffMainThread: boolean;
}

@Injectable()
export class SimilarityJobService implements OnModuleInit, OnModuleDestroy {
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private activeRunPromise: Promise<SimilarityRunStats> | null = null;
  private eventsSinceLastRun = 0;

  constructor(
    @Inject(RECO_CONFIG) private readonly config: RecoConfig,
    private readonly repository: RecoRepository,
  ) {}

  onModuleInit(): void {
    if (this.config.autoStartSimilarityJob) {
      this.start();
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeRunPromise) {
      await this.activeRunPromise.catch(() => {});
    }
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    logger.info(
      {
        similarityIntervalMs: this.config.similarityIntervalMs,
        burstThreshold: this.config.similarityBurstThreshold,
      },
      'Started similarity computation scheduler (worker_threads)',
    );
    this.scheduleNext(this.config.similarityIntervalMs);
  }

  /**
   * Tracks interaction bursts and schedules an incremental off-thread recomputation once
   * `similarityBurstThreshold` is crossed.
   */
  notifyInteractionBurst(): void {
    this.eventsSinceLastRun += 1;
    if (
      this.running &&
      this.eventsSinceLastRun >= this.config.similarityBurstThreshold &&
      !this.activeRunPromise
    ) {
      void this.runOnce().catch((err) => {
        logger.error({ err }, 'Burst-triggered similarity job failed');
      });
    }
  }

  /**
   * Executes one sparse item-item cosine similarity + profile-recs pass inside a Node
   * `worker_threads` Worker and writes the materialized results back via the main thread.
   */
  async runOnce(): Promise<SimilarityRunStats> {
    if (this.activeRunPromise) {
      return this.activeRunPromise;
    }

    this.eventsSinceLastRun = 0;
    this.activeRunPromise = this.executeOffThread().finally(() => {
      this.activeRunPromise = null;
    });

    return this.activeRunPromise;
  }

  private async executeOffThread(): Promise<SimilarityRunStats> {
    const [interactions, publishedTitleIds] = await Promise.all([
      this.repository.listAllInteractions(),
      this.repository.listPublishedTitleIds(),
    ]);

    if (interactions.length === 0 || publishedTitleIds.length === 0) {
      await this.repository.replaceSimilarityAndProfileRecs([], []);
      return {
        similaritiesWritten: 0,
        profileRecsWritten: 0,
        ranOffMainThread: false,
      };
    }

    const input: SimilarityWorkerInput = {
      interactions,
      publishedTitleIds,
      similarityTopK: this.config.similarityTopK,
      maxRecsPerProfile: this.config.maxRecsPerProfile,
    };

    const output = await this.runWorkerThread(input);
    await this.repository.replaceSimilarityAndProfileRecs(
      output.similarities,
      output.profileRecs,
    );

    logger.info(
      {
        similaritiesWritten: output.similarities.length,
        profileRecsWritten: output.profileRecs.length,
        ranOffMainThread: output.ranOffMainThread,
      },
      'Completed worker_threads item-item similarity & profile recommendations pass',
    );

    return {
      similaritiesWritten: output.similarities.length,
      profileRecsWritten: output.profileRecs.length,
      ranOffMainThread: output.ranOffMainThread,
    };
  }

  private runWorkerThread(workerData: SimilarityWorkerInput): Promise<SimilarityWorkerOutput> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./similarity.worker.js', import.meta.url), {
        workerData,
      });

      let settled = false;

      worker.once('message', (msg: SimilarityWorkerOutput) => {
        settled = true;
        resolve(msg);
      });

      worker.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      worker.once('exit', (code) => {
        if (!settled && code !== 0) {
          settled = true;
          reject(new Error(`Similarity worker exited abnormally with code ${code}`));
        }
      });
    });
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
        await this.runOnce();
      } catch (err) {
        logger.error({ err }, 'Scheduled similarity batch failed');
      } finally {
        this.scheduleNext(this.config.similarityIntervalMs);
      }
    }, delayMs);
    this.timer.unref();
  }
}
