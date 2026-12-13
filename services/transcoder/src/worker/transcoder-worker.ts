import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  createEventEnvelope,
  EventTopics,
  type VideoTranscodeFailedEventData,
} from '@streamlite/events';
import { getTraceId, logger } from '@streamlite/logger';
import { MetricsRegistry } from '@streamlite/otel';
import { TRANSCODER_CONFIG, type TranscoderConfig, loadTranscoderConfig } from '../config.js';
import { JobRepository, type JobRow, type OutboxEventInsert } from '../store/job.repository.js';
import type { Json } from '../store/types.js';
import {
  JOB_PROCESSOR,
  type JobProcessor,
  LeaseLostError,
  PermanentMediaError,
  ShutdownAbortError,
} from './job-processor.port.js';

@Injectable()
export class TranscoderWorker {
  private readonly cfg: TranscoderConfig;
  private shuttingDown = false;
  private shutdownController: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private sleepCancel: (() => void) | null = null;

  constructor(
    private readonly repository: JobRepository,
    @Inject(JOB_PROCESSOR) private readonly processor: JobProcessor,
    @Optional() @Inject(TRANSCODER_CONFIG) config?: TranscoderConfig,
    @Optional() private readonly metrics?: MetricsRegistry,
  ) {
    this.cfg = config ?? loadTranscoderConfig();
  }

  get workerId(): string {
    return this.cfg.workerId;
  }

  start(): void {
    if (this.loopPromise) return;
    this.shuttingDown = false;
    this.shutdownController = new AbortController();
    this.loopPromise = this.pollLoop();
    logger.info({ workerId: this.cfg.workerId }, 'Transcoder worker loop started');
  }

  async stop(): Promise<void> {
    this.shuttingDown = true;
    this.sleepCancel?.();
    this.shutdownController?.abort(new ShutdownAbortError());
    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
    this.shutdownController = null;
    logger.info({ workerId: this.cfg.workerId }, 'Transcoder worker loop stopped cleanly');
  }

  /**
   * Attempts to claim and process a single job.
   * Returns true if a job was claimed and processed, or false if the queue was empty.
   */
  async runOnce(): Promise<boolean> {
    const job = await this.repository.claimNextJob(this.cfg.workerId, this.cfg.leaseDurationSec);
    if (!job) {
      return false;
    }

    if (job.attempts > job.max_attempts) {
      const msg = `Exceeded max attempts (${job.max_attempts}) after previous worker crash`;
      await this.repository.markDeadWithOutbox({
        jobId: job.id,
        workerId: this.cfg.workerId,
        errorMsg: msg,
        outboxEvent: this.buildFailedOutboxEvent(job, msg),
      });
      logger.error(
        { jobId: job.id, videoId: job.video_id, attempts: job.attempts },
        'Reclaimed orphaned job exceeded max_attempts; marked dead',
      );
      return true;
    }

    const jobController = new AbortController();
    const onParentAbort = () => {
      jobController.abort(this.shutdownController?.signal.reason ?? new ShutdownAbortError());
    };
    if (this.shutdownController) {
      if (this.shutdownController.signal.aborted) {
        onParentAbort();
      } else {
        this.shutdownController.signal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    let leaseLost = false;
    const heartbeatTimer = setInterval(() => {
      void this.repository
        .renewLease(job.id, this.cfg.workerId, this.cfg.leaseDurationSec)
        .then((renewed) => {
          if (!renewed && !jobController.signal.aborted) {
            leaseLost = true;
            logger.error(
              { jobId: job.id, workerId: this.cfg.workerId },
              'Lost lease ownership during heartbeat; aborting active task',
            );
            jobController.abort(new LeaseLostError());
          }
        })
        .catch((err) => {
          logger.warn({ err, jobId: job.id, workerId: this.cfg.workerId }, 'Heartbeat renewal error');
        });
    }, this.cfg.heartbeatIntervalMs);
    heartbeatTimer.unref?.();

    let lastProgressWriteMs = 0;
    const reportProgress = (pct: number) => {
      if (jobController.signal.aborted) return;
      const now = Date.now();
      if (now - lastProgressWriteMs >= this.cfg.progressThrottleMs || pct >= 100) {
        lastProgressWriteMs = now;
        void this.repository.updateProgress(job.id, this.cfg.workerId, pct).catch((err) => {
          logger.debug({ err, jobId: job.id }, 'Throttled progress update failed');
        });
      }
    };

    const jobStartNs = process.hrtime.bigint();
    try {
      const result = await this.processor.process(job, {
        signal: jobController.signal,
        reportProgress,
      });

      if (jobController.signal.aborted) {
        throw jobController.signal.reason ?? new ShutdownAbortError();
      }

      const saved = await this.repository.markSucceeded({
        jobId: job.id,
        workerId: this.cfg.workerId,
        ladder: result.ladder,
        outboxEvent: result.outboxEvent,
      });

      if (!saved) {
        logger.warn(
          { jobId: job.id, workerId: this.cfg.workerId },
          'Skipped completion commit because worker no longer holds running lease',
        );
      } else {
        this.metrics?.transcodeJobsTotal.inc({ status: 'done' });
        this.metrics?.transcodeDurationSeconds.observe(
          { rendition: 'ladder' },
          Number(process.hrtime.bigint() - jobStartNs) / 1e9,
        );
        logger.info(
          { jobId: job.id, videoId: job.video_id, workerId: this.cfg.workerId },
          'Transcoding job completed successfully',
        );
      }
    } catch (err: unknown) {
      const reason = jobController.signal.aborted ? jobController.signal.reason : err;

      if (leaseLost || reason instanceof LeaseLostError || err instanceof LeaseLostError) {
        logger.warn(
          { jobId: job.id, workerId: this.cfg.workerId },
          'Aborted job due to lease loss; leaving DB state for rescuing worker',
        );
        return true;
      }

      if (reason instanceof ShutdownAbortError || err instanceof ShutdownAbortError) {
        await this.repository.releaseLeaseOnShutdown(job.id, this.cfg.workerId);
        logger.info(
          { jobId: job.id, workerId: this.cfg.workerId },
          'Released job lease cleanly during worker shutdown',
        );
        return true;
      }

      const errorMsg = err instanceof Error ? err.message : String(err);
      const isPermanent = err instanceof PermanentMediaError;
      const exhausted = job.attempts >= job.max_attempts;

      if (isPermanent || exhausted) {
        await this.repository.markDeadWithOutbox({
          jobId: job.id,
          workerId: this.cfg.workerId,
          errorMsg,
          outboxEvent: this.buildFailedOutboxEvent(job, errorMsg),
        });
        this.metrics?.transcodeJobsTotal.inc({ status: 'dead' });
        logger.error(
          { jobId: job.id, videoId: job.video_id, attempts: job.attempts, isPermanent, errorMsg },
          'Job marked dead and video.transcode_failed queued in outbox',
        );
      } else {
        const backoffSec = Math.min(
          Math.pow(2, job.attempts) * this.cfg.baseBackoffSec,
          this.cfg.maxBackoffSec,
        );
        await this.repository.markForRetry({
          jobId: job.id,
          workerId: this.cfg.workerId,
          errorMsg,
          backoffSec,
        });
        this.metrics?.transcodeJobsTotal.inc({ status: 'failed' });
        logger.warn(
          { jobId: job.id, videoId: job.video_id, attempts: job.attempts, backoffSec, errorMsg },
          'Transient failure; job requeued with exponential backoff',
        );
      }
    } finally {
      clearInterval(heartbeatTimer);
      this.shutdownController?.signal.removeEventListener('abort', onParentAbort);
    }

    return true;
  }

  private async pollLoop(): Promise<void> {
    while (!this.shuttingDown) {
      try {
        const worked = await this.runOnce();
        if (!worked && !this.shuttingDown) {
          const jitter = Math.floor(Math.random() * (this.cfg.pollJitterMs + 1));
          await this.sleep(this.cfg.pollIntervalMs + jitter);
        }
      } catch (err) {
        logger.error({ err, workerId: this.cfg.workerId }, 'Unexpected error in worker poll loop');
        if (!this.shuttingDown) {
          await this.sleep(this.cfg.pollIntervalMs);
        }
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.sleepCancel = null;
        resolve();
      }, ms);
      timer.unref?.();
      this.sleepCancel = () => {
        clearTimeout(timer);
        this.sleepCancel = null;
        resolve();
      };
    });
  }

  private buildFailedOutboxEvent(job: JobRow, reason: string): OutboxEventInsert {
    const eventId = randomUUID();
    const traceId = getTraceId();
    const data: VideoTranscodeFailedEventData = {
      videoId: job.video_id,
      reason: reason.slice(0, 1000),
      attempts: Math.max(job.attempts, 1),
    };
    const envelope = createEventEnvelope({
      id: eventId,
      type: EventTopics.VIDEO_TRANSCODE_FAILED,
      producer: 'transcoder-svc',
      data,
      traceId,
    });

    return {
      id: eventId,
      topic: EventTopics.VIDEO_TRANSCODE_FAILED,
      key: job.video_id,
      payload: envelope as unknown as Json,
      traceId: envelope.traceId,
    };
  }
}
