import {
  type DynamicModule,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { AuthnModule, type AuthnModuleOptions } from '@streamlite/authn';
import { WATCH_CONFIG, loadWatchConfig, type WatchConfig } from './config.js';
import {
  WATCH_DB,
  WATCH_POOL,
  createWatchDatabase,
  type DatabaseConfig,
  type WatchDatabase,
} from './store/database.js';
import {
  WATCH_REDIS_CLIENT,
  ProgressBufferStore,
} from './store/progress-buffer.store.js';
import { WatchRepository } from './store/watch.repository.js';
import { ProgressService } from './domain/progress.service.js';
import { ProgressFlushWorker } from './worker/progress-flush.worker.js';
import { ProgressController } from './http/progress.controller.js';
import { HealthController } from './http/health.controller.js';

export interface WatchHistoryModuleOptions extends DatabaseConfig {
  watchConfig?: Partial<WatchConfig> | undefined;
  authnOptions?: AuthnModuleOptions | undefined;
  redisClient?: Redis | undefined;
}

@Module({})
export class WatchHistoryModule implements OnApplicationShutdown {
  constructor(
    @Inject(WATCH_DB) private readonly db: WatchDatabase,
    @Inject(WATCH_REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'ready' || this.redis.status === 'connecting') {
      await this.redis.quit().catch(() => {});
    }
    await this.db.destroy().catch(() => {});
  }

  static register(options?: WatchHistoryModuleOptions): DynamicModule {
    const config = loadWatchConfig(options?.watchConfig);
    const { db, pool } = createWatchDatabase({
      connectionString: options?.connectionString ?? config.dbUrl,
      maxConnections: options?.maxConnections,
    });

    const authnOptions: AuthnModuleOptions = options?.authnOptions ?? {
      jwksUrl: config.jwksUrl,
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    };

    const redisClient = options?.redisClient ?? new Redis(config.redisUrl);

    return {
      module: WatchHistoryModule,
      imports: [AuthnModule.register(authnOptions)],
      controllers: [ProgressController, HealthController],
      providers: [
        { provide: WATCH_CONFIG, useValue: config },
        { provide: WATCH_DB, useValue: db },
        { provide: WATCH_POOL, useValue: pool },
        { provide: WATCH_REDIS_CLIENT, useValue: redisClient },
        ProgressBufferStore,
        WatchRepository,
        ProgressService,
        ProgressFlushWorker,
      ],
      exports: [
        WATCH_CONFIG,
        WATCH_DB,
        WATCH_POOL,
        WATCH_REDIS_CLIENT,
        ProgressBufferStore,
        WatchRepository,
        ProgressService,
        ProgressFlushWorker,
      ],
    };
  }
}
