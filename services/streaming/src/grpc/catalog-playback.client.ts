import { Inject, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { InternalServerError, NotFoundError } from '@streamlite/http';
import { logger } from '@streamlite/logger';
import {
  getProtoPath,
  type GetNextEpisodeRequest,
  type GetNextEpisodeResponse,
  type GetPlayableVideoRequest,
  type GetPlayableVideoResponse,
} from '@streamlite/proto-gen';
import { STREAMING_CONFIG, type StreamingConfig } from '../config.js';
import { UpstreamUnavailableError } from '../domain/errors.js';

export const CATALOG_PLAYBACK_PORT = 'CATALOG_PLAYBACK_PORT';

export interface CatalogPlaybackPort {
  getPlayableVideo(videoId: string, userId: string): Promise<GetPlayableVideoResponse>;
  getNextEpisode(currentVideoId: string): Promise<GetNextEpisodeResponse>;
}

interface RawCatalogGrpcClient {
  getPlayableVideo: (
    req: GetPlayableVideoRequest,
    options: grpc.CallOptions,
    cb: (err: grpc.ServiceError | null, res: GetPlayableVideoResponse) => void,
  ) => void;
  getNextEpisode: (
    req: GetNextEpisodeRequest,
    options: grpc.CallOptions,
    cb: (err: grpc.ServiceError | null, res: GetNextEpisodeResponse) => void,
  ) => void;
  close: () => void;
}

@Injectable()
export class CatalogPlaybackGrpcClient implements CatalogPlaybackPort, OnModuleDestroy {
  private readonly client: RawCatalogGrpcClient;
  private readonly timeoutMs: number;

  constructor(@Optional() @Inject(STREAMING_CONFIG) config?: StreamingConfig) {
    const targetUrl = config?.catalogGrpcUrl || process.env['CATALOG_GRPC_URL'] || '127.0.0.1:50052';
    this.timeoutMs = config?.grpcTimeoutMs ?? 2000;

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

  async getPlayableVideo(videoId: string, userId: string): Promise<GetPlayableVideoResponse> {
    const deadline = new Date(Date.now() + this.timeoutMs);
    return new Promise((resolve, reject) => {
      this.client.getPlayableVideo({ videoId, userId }, { deadline }, (err, res) => {
        if (err) {
          if (err.code === grpc.status.NOT_FOUND) {
            return reject(new NotFoundError(`Video ${videoId} not found`));
          }
          logger.error({ err, videoId, userId }, 'Catalog gRPC GetPlayableVideo call failed');
          if (
            err.code === grpc.status.UNAVAILABLE ||
            err.code === grpc.status.DEADLINE_EXCEEDED
          ) {
            return reject(new UpstreamUnavailableError('Catalog service is temporarily unavailable'));
          }
          return reject(new InternalServerError('Unable to verify playable video with catalog service'));
        }
        resolve(res);
      });
    });
  }

  async getNextEpisode(currentVideoId: string): Promise<GetNextEpisodeResponse> {
    const deadline = new Date(Date.now() + this.timeoutMs);
    return new Promise((resolve) => {
      this.client.getNextEpisode({ currentVideoId }, { deadline }, (err, res) => {
        if (err) {
          // Next episode metadata is an optional player enhancement; degrade cleanly on error.
          logger.warn(
            { err, currentVideoId },
            'Catalog gRPC GetNextEpisode call failed; omitting next episode',
          );
          return resolve({
            hasNext: false,
            nextVideoId: '',
            title: '',
            episodeNumber: 0,
            seasonNumber: 0,
          });
        }
        resolve(res);
      });
    });
  }
}
