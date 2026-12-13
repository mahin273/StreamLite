import {
  type DynamicModule,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { AuthnModule, type AuthnModuleOptions } from '@streamlite/authn';
import { OtelMetricsModule } from '@streamlite/otel';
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
import {
  CATALOG_NEXT_EPISODE_PORT,
  CatalogNextEpisodeGrpcClient,
  type CatalogNextEpisodePort,
} from './grpc/catalog-next-episode.client.js';
import { WatchGrpcController } from './grpc/watch.grpc.controller.js';
import { LibraryService } from './domain/library.service.js';
import { ProgressService } from './domain/progress.service.js';
import { ProgressFlushWorker } from './worker/progress-flush.worker.js';
import { WatchEventsHandler } from './events/watch-events.handler.js';
import { ProgressController } from './http/progress.controller.js';
import { MeController } from './http/me.controller.js';
import { HealthController } from './http/health.controller.js';

export interface WatchHistoryModuleOptions extends DatabaseConfig {
  watchConfig?: Partial<WatchConfig> | undefined;
  authnOptions?: AuthnModuleOptions | undefined;
  redisClient?: Redis | undefined;
  catalogNextEpisode?: CatalogNextEpisodePort | undefined;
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
      imports: [
        AuthnModule.register(authnOptions),
        OtelMetricsModule.register({ serviceName: 'watch-history' }),
      ],
      controllers: [ProgressController, MeController, HealthController, WatchGrpcController],
      providers: [
        { provide: WATCH_CONFIG, useValue: config },
        { provide: WATCH_DB, useValue: db },
        { provide: WATCH_POOL, useValue: pool },
        { provide: WATCH_REDIS_CLIENT, useValue: redisClient },
        options?.catalogNextEpisode
          ? { provide: CATALOG_NEXT_EPISODE_PORT, useValue: options.catalogNextEpisode }
          : { provide: CATALOG_NEXT_EPISODE_PORT, useClass: CatalogNextEpisodeGrpcClient },
        ProgressBufferStore,
        WatchRepository,
        ProgressService,
        LibraryService,
        ProgressFlushWorker,
        WatchEventsHandler,
      ],
      exports: [
        WATCH_CONFIG,
        WATCH_DB,
        WATCH_POOL,
        WATCH_REDIS_CLIENT,
        CATALOG_NEXT_EPISODE_PORT,
        ProgressBufferStore,
        WatchRepository,
        ProgressService,
        LibraryService,
        ProgressFlushWorker,
        WatchEventsHandler,
      ],
    };
  }
}
