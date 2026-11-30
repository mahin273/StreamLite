import { Inject, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { InternalServerError } from '@streamlite/http';
import { logger } from '@streamlite/logger';
import {
  getProtoPath,
  type CheckVideoOwnershipRequest,
  type CheckVideoOwnershipResponse,
} from '@streamlite/proto-gen';
import { UPLOAD_CONFIG, type UploadConfig } from '../config.js';

export const CATALOG_OWNERSHIP_PORT = 'CATALOG_OWNERSHIP_PORT';

export interface CatalogOwnershipPort {
  checkVideoOwnership(videoId: string, userId: string): Promise<CheckVideoOwnershipResponse>;
}

interface RawCatalogGrpcClient {
  checkVideoOwnership: (
    req: CheckVideoOwnershipRequest,
    options: grpc.CallOptions,
    cb: (err: grpc.ServiceError | null, res: CheckVideoOwnershipResponse) => void,
  ) => void;
  close: () => void;
}

@Injectable()
export class CatalogOwnershipGrpcClient implements CatalogOwnershipPort, OnModuleDestroy {
  private readonly client: RawCatalogGrpcClient;

  constructor(@Optional() @Inject(UPLOAD_CONFIG) config?: UploadConfig) {
    const targetUrl = config?.catalogGrpcUrl || process.env['CATALOG_GRPC_URL'] || '127.0.0.1:50052';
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

  async checkVideoOwnership(
    videoId: string,
    userId: string,
  ): Promise<CheckVideoOwnershipResponse> {
    const deadline = new Date(Date.now() + 5000);
    return new Promise((resolve, reject) => {
      this.client.checkVideoOwnership({ videoId, userId }, { deadline }, (err, res) => {
        if (err) {
          logger.error({ err, videoId, userId }, 'Catalog gRPC CheckVideoOwnership call failed');
          return reject(new InternalServerError('Unable to verify video ownership with catalog service'));
        }
        resolve(res);
      });
    });
  }
}
