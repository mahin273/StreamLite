import { Inject, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { logger } from '@streamlite/logger';
import {
  getProtoPath,
  type GetNextEpisodeRequest,
  type GetNextEpisodeResponse,
} from '@streamlite/proto-gen';
import { WATCH_CONFIG, type WatchConfig } from '../config.js';
import { CircuitBreaker, type CircuitState } from '../domain/circuit-breaker.js';

export const CATALOG_NEXT_EPISODE_PORT = 'CATALOG_NEXT_EPISODE_PORT';

export interface CatalogNextEpisodePort {
  getNextEpisode(currentVideoId: string): Promise<GetNextEpisodeResponse>;
  getBreakerState(): CircuitState;
}

interface RawCatalogGrpcClient {
  getNextEpisode: (
    req: GetNextEpisodeRequest,
    options: grpc.CallOptions,
    cb: (err: grpc.ServiceError | null, res: GetNextEpisodeResponse) => void,
  ) => void;
  close: () => void;
}

const EMPTY_NEXT_EPISODE: GetNextEpisodeResponse = {
  hasNext: false,
  nextVideoId: '',
  title: '',
  episodeNumber: 0,
  seasonNumber: 0,
};

@Injectable()
export class CatalogNextEpisodeGrpcClient implements CatalogNextEpisodePort, OnModuleDestroy {
  private readonly client: RawCatalogGrpcClient;
  private readonly timeoutMs: number;
  private readonly breaker: CircuitBreaker;

  constructor(@Optional() @Inject(WATCH_CONFIG) config?: WatchConfig) {
    const targetUrl = config?.catalogGrpcUrl || process.env['CATALOG_GRPC_URL'] || '127.0.0.1:50052';
    this.timeoutMs = config?.grpcTimeoutMs ?? 2000;
    this.breaker = new CircuitBreaker({
      name: 'catalog-next-episode-grpc',
      failureThreshold: config?.catalogBreakerFailureThreshold ?? 3,
      resetTimeoutMs: config?.catalogBreakerResetTimeoutMs ?? 15_000,
    });

    const protoPath = getProtoPath('catalog', 'v1');
    const packageDefinition = protoLoader.loadSync(protoPath, {
      keepCase: false,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });

    const descriptor = grpc.loadPackageDefinition(packageDefinition) as unknown as {
      catalog: {
        v1: {
          CatalogService: new (
            address: string,
            creds: grpc.ChannelCredentials,
          ) => RawCatalogGrpcClient;
        };
      };
    };

    this.client = new descriptor.catalog.v1.CatalogService(
      targetUrl,
      grpc.credentials.createInsecure(),
    );
  }

  onModuleDestroy(): void {
    this.client.close();
  }

  getBreakerState(): CircuitState {
    return this.breaker.getState();
  }

  async getNextEpisode(currentVideoId: string): Promise<GetNextEpisodeResponse> {
    return this.breaker.execute(
      () => this.callGetNextEpisode(currentVideoId),
      (err) => {
        logger.warn(
          {
            currentVideoId,
            breakerState: this.breaker.getState(),
            err: err instanceof Error ? err.message : String(err),
          },
          'Catalog gRPC GetNextEpisode degraded cleanly to no next episode',
        );
        return { ...EMPTY_NEXT_EPISODE };
      },
    );
  }

  private callGetNextEpisode(currentVideoId: string): Promise<GetNextEpisodeResponse> {
    const deadline = new Date(Date.now() + this.timeoutMs);
    return new Promise((resolve, reject) => {
      this.client.getNextEpisode({ currentVideoId }, { deadline }, (err, res) => {
        if (err) {
          return reject(err);
        }
        resolve(res);
      });
    });
  }
}
