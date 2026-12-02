import { Inject, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { logger } from '@streamlite/logger';
import {
  getProtoPath,
  type GetPositionRequest,
  type GetPositionResponse,
} from '@streamlite/proto-gen';
import { STREAMING_CONFIG, type StreamingConfig } from '../config.js';
import { CircuitBreaker, type CircuitState } from '../domain/circuit-breaker.js';

export const WATCH_POSITION_PORT = 'WATCH_POSITION_PORT';

export interface WatchPositionPort {
  getPosition(profileId: string, videoId: string): Promise<number>;
  getBreakerState(): CircuitState;
}

interface RawWatchGrpcClient {
  getPosition: (
    req: GetPositionRequest,
    options: grpc.CallOptions,
    cb: (err: grpc.ServiceError | null, res: GetPositionResponse) => void,
  ) => void;
  close: () => void;
}

@Injectable()
export class WatchPositionGrpcClient implements WatchPositionPort, OnModuleDestroy {
  private readonly client: RawWatchGrpcClient;
  private readonly timeoutMs: number;
  private readonly breaker: CircuitBreaker;

  constructor(@Optional() @Inject(STREAMING_CONFIG) config?: StreamingConfig) {
    const targetUrl = config?.watchGrpcUrl || process.env['WATCH_GRPC_URL'] || '127.0.0.1:50055';
    this.timeoutMs = config?.grpcTimeoutMs ?? 2000;
    this.breaker = new CircuitBreaker({
      name: 'watch-position-grpc',
      failureThreshold: config?.watchBreakerFailureThreshold ?? 3,
      resetTimeoutMs: config?.watchBreakerResetTimeoutMs ?? 15_000,
    });

    const protoPath = getProtoPath('watch', 'v1');
    const packageDefinition = protoLoader.loadSync(protoPath, {
      keepCase: false,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });

    const descriptor = grpc.loadPackageDefinition(packageDefinition) as unknown as {
      watch: {
        v1: {
          WatchService: new (
            address: string,
            creds: grpc.ChannelCredentials,
          ) => RawWatchGrpcClient;
        };
      };
    };

    this.client = new descriptor.watch.v1.WatchService(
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

  /**
   * Fetches resume position in seconds for `(profileId, videoId)`.
   * Protected by CircuitBreaker: degrades gracefully to `0` if `watch-svc` is down or slow.
   */
  async getPosition(profileId: string, videoId: string): Promise<number> {
    return this.breaker.execute(
      () => this.callGetPosition(profileId, videoId),
      (err) => {
        logger.warn(
          {
            profileId,
            videoId,
            breakerState: this.breaker.getState(),
            err: err instanceof Error ? err.message : String(err),
          },
          'Watch gRPC GetPosition degraded to resumePositionSec = 0',
        );
        return 0;
      },
    );
  }

  private callGetPosition(profileId: string, videoId: string): Promise<number> {
    const deadline = new Date(Date.now() + this.timeoutMs);
    return new Promise((resolve, reject) => {
      this.client.getPosition({ profileId, videoId }, { deadline }, (err, res) => {
        if (err) {
          return reject(err);
        }
        resolve(Math.max(0, Number(res.positionSec ?? 0)));
      });
    });
  }
}
