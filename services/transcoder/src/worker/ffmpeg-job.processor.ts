import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { BlobStorage } from '@streamlite/blob';
import {
  createEventEnvelope,
  EventTopics,
  type VideoTranscodedEventData,
} from '@streamlite/events';
import { getTraceId, logger } from '@streamlite/logger';
import { TRANSCODER_CONFIG, type TranscoderConfig, loadTranscoderConfig } from '../config.js';
import { HlsPublisher } from '../media/hls-publisher.js';
import { TranscodePipeline } from '../media/transcode-pipeline.js';
import type { JobRow, OutboxEventInsert } from '../store/job.repository.js';
import type { Json } from '../store/types.js';
import type {
  JobProcessContext,
  JobProcessor,
  JobProcessResult,
} from './job-processor.port.js';

export const TRANSCODER_BLOB_STORAGE = 'TRANSCODER_BLOB_STORAGE';

@Injectable()
export class FfmpegJobProcessor implements JobProcessor {
  private readonly cfg: TranscoderConfig;
  private readonly pipeline: TranscodePipeline;
  private readonly publisher: HlsPublisher;

  constructor(
    @Inject(TRANSCODER_BLOB_STORAGE) private readonly blobStorage: BlobStorage,
    @Optional() @Inject(TRANSCODER_CONFIG) config?: TranscoderConfig,
  ) {
    this.cfg = config ?? loadTranscoderConfig();
    this.pipeline = new TranscodePipeline(this.cfg);
    this.publisher = new HlsPublisher(
      this.blobStorage,
      this.cfg.mediaBucket,
      this.cfg.uploadPoolConcurrency,
    );
  }

  async process(job: JobRow, ctx: JobProcessContext): Promise<JobProcessResult> {
    const safeId = job.video_id.replace(/[^a-zA-Z0-9-]/g, '');
    const workDir = join(this.cfg.scratchDir, safeId);

    try {
      // 1. Stream raw video source from S3 to ephemeral scratch volume
      const inputPath = await this.pipeline.downloadAndPrepareInput({
        blobStorage: this.blobStorage,
        bucket: this.cfg.rawBucket,
        sourceKey: job.source_key,
        workDir,
        signal: ctx.signal,
      });

      // 2. Inspect via ffprobe + transcode ABR fMP4 HLS + generate poster & sprites
      const localResult = await this.pipeline.transcodeLocalFile({
        videoId: job.video_id,
        inputPath,
        workDir,
        signal: ctx.signal,
        onProgress: (pct) => {
          // Reserve final 15% for S3 segment uploads
          ctx.reportProgress(Math.round((pct / 100) * 85));
        },
      });

      // 3. Publish segments -> variant playlists -> master.m3u8 -> poster/sprites
      const published = await this.publisher.publish({
        videoId: job.video_id,
        hlsDir: localResult.hlsDir,
        renditions: localResult.renditions,
        sourceWidth: localResult.probe.width,
        sourceHeight: localResult.probe.height,
        signal: ctx.signal,
      });

      ctx.reportProgress(100);

      // 4. Construct transactional outbox event for Catalog & downstream consumers
      const eventId = randomUUID();
      const traceId = getTraceId();
      const eventData: VideoTranscodedEventData = {
        videoId: job.video_id,
        durationSeconds: Math.round(localResult.probe.durationSec * 100) / 100,
        renditions: published.renditions,
        posterKey: published.posterKey,
        spriteKey: published.spriteKey,
        masterPlaylistKey: published.masterPlaylistKey,
      };
      const envelope = createEventEnvelope({
        id: eventId,
        type: EventTopics.VIDEO_TRANSCODED,
        producer: 'transcoder-svc',
        data: eventData,
        traceId,
      });

      const outboxEvent: OutboxEventInsert = {
        id: eventId,
        topic: EventTopics.VIDEO_TRANSCODED,
        key: job.video_id,
        payload: envelope as unknown as Json,
        traceId: envelope.traceId,
      };

      logger.info(
        {
          jobId: job.id,
          videoId: job.video_id,
          masterPlaylistKey: published.masterPlaylistKey,
          renditionCount: published.renditions.length,
        },
        'End-to-end transcode and HLS publishing finished',
      );

      return {
        ladder: published.renditions as unknown as Json,
        outboxEvent,
      };
    } finally {
      // Always delete scratch; retain raw source for configured retention lifecycle
      await this.pipeline.cleanupScratch(workDir);
    }
  }
}
