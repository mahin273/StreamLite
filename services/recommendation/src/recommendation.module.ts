import {
  type DynamicModule,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { AuthnModule, type AuthnModuleOptions } from '@streamlite/authn';
import { OtelMetricsModule } from '@streamlite/otel';
import { RECO_CONFIG, loadRecoConfig, type RecoConfig } from './config.js';
import {
  RECO_DB,
  RECO_POOL,
  createRecoDatabase,
  type DatabaseConfig,
  type RecoDatabase,
} from './store/database.js';
import { RECO_REDIS_CLIENT, TrendingService } from './domain/trending.service.js';
import { HomeRecsService } from './domain/home-recs.service.js';
import { RecoRepository } from './store/reco.repository.js';
import { SimilarityJobService } from './worker/similarity-scheduler.service.js';
import { RecoEventsHandler } from './events/reco-events.handler.js';
import { RecsController } from './http/recs.controller.js';
import { HealthController } from './http/health.controller.js';

export interface RecommendationModuleOptions extends DatabaseConfig {
  recoConfig?: Partial<RecoConfig> | undefined;
  authnOptions?: AuthnModuleOptions | undefined;
  redisClient?: Redis | undefined;
}

@Module({})
export class RecommendationModule implements OnApplicationShutdown {
  constructor(
    @Inject(RECO_DB) private readonly db: RecoDatabase,
    @Inject(RECO_REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'ready' || this.redis.status === 'connecting') {
      await this.redis.quit().catch(() => {});
    }
    await this.db.destroy().catch(() => {});
  }

  static register(options?: RecommendationModuleOptions): DynamicModule {
    const config = loadRecoConfig(options?.recoConfig);
    const { db, pool } = createRecoDatabase({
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
      module: RecommendationModule,
      imports: [
        AuthnModule.register(authnOptions),
        OtelMetricsModule.register({ serviceName: 'recommendation' }),
      ],
      controllers: [RecsController, HealthController],
      providers: [
        { provide: RECO_CONFIG, useValue: config },
        { provide: RECO_DB, useValue: db },
        { provide: RECO_POOL, useValue: pool },
        { provide: RECO_REDIS_CLIENT, useValue: redisClient },
        RecoRepository,
        TrendingService,
        HomeRecsService,
        SimilarityJobService,
        RecoEventsHandler,
      ],
      exports: [
        RECO_CONFIG,
        RECO_DB,
        RECO_POOL,
        RECO_REDIS_CLIENT,
        RecoRepository,
        TrendingService,
        HomeRecsService,
        SimilarityJobService,
        RecoEventsHandler,
      ],
    };
  }
}
