import { type DynamicModule, Module } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AuthnModule, type AuthnModuleOptions } from '@streamlite/authn';
import { OtelMetricsModule } from '@streamlite/otel';
import {
  STREAMING_CONFIG,
  loadStreamingConfig,
  type StreamingConfig,
} from './config.js';
import {
  CATALOG_PLAYBACK_PORT,
  CatalogPlaybackGrpcClient,
  type CatalogPlaybackPort,
} from './grpc/catalog-playback.client.js';
import {
  WATCH_POSITION_PORT,
  WatchPositionGrpcClient,
  type WatchPositionPort,
} from './grpc/watch-position.client.js';
import {
  STREAM_REDIS_CLIENT,
  StreamSlotService,
} from './store/stream-slot.service.js';
import { StreamingService } from './domain/streaming.service.js';
import { PlaybackController } from './http/playback.controller.js';
import { HealthController } from './http/health.controller.js';

export interface StreamingModuleOptions {
  streamingConfig?: Partial<StreamingConfig> | undefined;
  authnOptions?: AuthnModuleOptions | undefined;
  redisClient?: Redis | undefined;
  catalogPlayback?: CatalogPlaybackPort | undefined;
  watchPosition?: WatchPositionPort | undefined;
}

@Module({})
export class StreamingModule {
  static register(options?: StreamingModuleOptions): DynamicModule {
    const config = loadStreamingConfig(options?.streamingConfig);

    const authnOptions: AuthnModuleOptions = options?.authnOptions ?? {
      jwksUrl: config.jwksUrl,
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    };

    const redisClient = options?.redisClient ?? new Redis(config.redisUrl);

    return {
      module: StreamingModule,
      imports: [
        AuthnModule.register(authnOptions),
        OtelMetricsModule.register({ serviceName: 'streaming' }),
      ],
      controllers: [PlaybackController, HealthController],
      providers: [
        { provide: STREAMING_CONFIG, useValue: config },
        { provide: STREAM_REDIS_CLIENT, useValue: redisClient },
        options?.catalogPlayback
          ? { provide: CATALOG_PLAYBACK_PORT, useValue: options.catalogPlayback }
          : { provide: CATALOG_PLAYBACK_PORT, useClass: CatalogPlaybackGrpcClient },
        options?.watchPosition
          ? { provide: WATCH_POSITION_PORT, useValue: options.watchPosition }
          : { provide: WATCH_POSITION_PORT, useClass: WatchPositionGrpcClient },
        StreamSlotService,
        StreamingService,
      ],
      exports: [
        STREAMING_CONFIG,
        STREAM_REDIS_CLIENT,
        CATALOG_PLAYBACK_PORT,
        WATCH_POSITION_PORT,
        StreamSlotService,
        StreamingService,
      ],
    };
  }
}
