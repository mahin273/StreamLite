import { type DynamicModule, Module } from '@nestjs/common';
import { S3BlobStorage, type BlobStorage } from '@streamlite/blob';
import { OtelMetricsModule } from '@streamlite/otel';
import { TRANSCODER_CONFIG, loadTranscoderConfig, type TranscoderConfig } from './config.js';
import {
  TRANSCODER_DB,
  TRANSCODER_POOL,
  createTranscoderDatabase,
  type DatabaseConfig,
} from './store/database.js';
import { JobRepository } from './store/job.repository.js';
import { VideoUploadedConsumer } from './events/video-uploaded.consumer.js';
import { JOB_PROCESSOR, type JobProcessor } from './worker/job-processor.port.js';
import { FfmpegJobProcessor, TRANSCODER_BLOB_STORAGE } from './worker/ffmpeg-job.processor.js';
import { TranscoderWorker } from './worker/transcoder-worker.js';
import { HealthController } from './http/health.controller.js';

export interface TranscoderModuleOptions extends DatabaseConfig {
  transcoderConfig?: Partial<TranscoderConfig> | undefined;
  jobProcessor?: JobProcessor | undefined;
  blobStorage?: BlobStorage | undefined;
}

@Module({})
export class TranscoderModule {
  static register(options?: TranscoderModuleOptions): DynamicModule {
    const config = loadTranscoderConfig(options?.transcoderConfig);
    const { db, pool } = createTranscoderDatabase({
      connectionString: options?.connectionString ?? config.dbUrl,
      maxConnections: options?.maxConnections,
    });

    const blobStorage = options?.blobStorage ?? new S3BlobStorage();

    return {
      module: TranscoderModule,
      imports: [OtelMetricsModule.register({ serviceName: 'transcoder' })],
      controllers: [HealthController],
      providers: [
        { provide: TRANSCODER_CONFIG, useValue: config },
        { provide: TRANSCODER_DB, useValue: db },
        { provide: TRANSCODER_POOL, useValue: pool },
        { provide: TRANSCODER_BLOB_STORAGE, useValue: blobStorage },
        options?.jobProcessor
          ? { provide: JOB_PROCESSOR, useValue: options.jobProcessor }
          : { provide: JOB_PROCESSOR, useClass: FfmpegJobProcessor },
        JobRepository,
        VideoUploadedConsumer,
        TranscoderWorker,
      ],
      exports: [
        TRANSCODER_CONFIG,
        TRANSCODER_DB,
        TRANSCODER_POOL,
        TRANSCODER_BLOB_STORAGE,
        JOB_PROCESSOR,
        JobRepository,
        VideoUploadedConsumer,
        TranscoderWorker,
      ],
    };
  }
}
