import { type DynamicModule, Module } from '@nestjs/common';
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
import { TranscoderWorker } from './worker/transcoder-worker.js';

class UnconfiguredJobProcessor implements JobProcessor {
  async process(): Promise<never> {
    throw new Error('TODO(FFmpeg Chunk): No JobProcessor implementation configured');
  }
}

export interface TranscoderModuleOptions extends DatabaseConfig {
  transcoderConfig?: Partial<TranscoderConfig> | undefined;
  jobProcessor?: JobProcessor | undefined;
}

@Module({})
export class TranscoderModule {
  static register(options?: TranscoderModuleOptions): DynamicModule {
    const config = loadTranscoderConfig(options?.transcoderConfig);
    const { db, pool } = createTranscoderDatabase({
      connectionString: options?.connectionString ?? config.dbUrl,
      maxConnections: options?.maxConnections,
    });

    const jobProcessor = options?.jobProcessor ?? new UnconfiguredJobProcessor();

    return {
      module: TranscoderModule,
      providers: [
        { provide: TRANSCODER_CONFIG, useValue: config },
        { provide: TRANSCODER_DB, useValue: db },
        { provide: TRANSCODER_POOL, useValue: pool },
        { provide: JOB_PROCESSOR, useValue: jobProcessor },
        JobRepository,
        VideoUploadedConsumer,
        TranscoderWorker,
      ],
      exports: [
        TRANSCODER_CONFIG,
        TRANSCODER_DB,
        TRANSCODER_POOL,
        JOB_PROCESSOR,
        JobRepository,
        VideoUploadedConsumer,
        TranscoderWorker,
      ],
    };
  }
}
