import { type DynamicModule, Module } from '@nestjs/common';
import { AuthnModule, type AuthnModuleOptions } from '@streamlite/authn';
import { S3BlobStorage, type BlobStorage } from '@streamlite/blob';
import { OtelMetricsModule } from '@streamlite/otel';
import { UPLOAD_CONFIG, loadUploadConfig, type UploadConfig } from './config.js';
import {
  CATALOG_OWNERSHIP_PORT,
  CatalogOwnershipGrpcClient,
  type CatalogOwnershipPort,
} from './grpc/catalog-ownership.client.js';
import {
  UPLOAD_DB,
  UPLOAD_POOL,
  createUploadDatabase,
  type DatabaseConfig,
} from './store/database.js';
import { UploadRepository } from './store/upload.repository.js';
import { UPLOAD_BLOB_STORAGE, UploadService } from './domain/upload.service.js';
import { UploadsController } from './http/uploads.controller.js';
import { HealthController } from './http/health.controller.js';

export interface UploadModuleOptions extends DatabaseConfig {
  uploadConfig?: Partial<UploadConfig> | undefined;
  authnOptions?: AuthnModuleOptions | undefined;
  blobStorage?: BlobStorage | undefined;
  catalogOwnership?: CatalogOwnershipPort | undefined;
}

@Module({})
export class UploadModule {
  static register(options?: UploadModuleOptions): DynamicModule {
    const config = loadUploadConfig(options?.uploadConfig);
    const { db, pool } = createUploadDatabase({
      connectionString: options?.connectionString ?? config.dbUrl,
      maxConnections: options?.maxConnections,
    });

    const authnOptions: AuthnModuleOptions = options?.authnOptions ?? {
      jwksUrl: config.jwksUrl,
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    };

    const blobStorage = options?.blobStorage ?? new S3BlobStorage();

    return {
      module: UploadModule,
      imports: [
        AuthnModule.register(authnOptions),
        OtelMetricsModule.register({ serviceName: 'upload' }),
      ],
      controllers: [UploadsController, HealthController],
      providers: [
        { provide: UPLOAD_CONFIG, useValue: config },
        { provide: UPLOAD_DB, useValue: db },
        { provide: UPLOAD_POOL, useValue: pool },
        { provide: UPLOAD_BLOB_STORAGE, useValue: blobStorage },
        options?.catalogOwnership
          ? { provide: CATALOG_OWNERSHIP_PORT, useValue: options.catalogOwnership }
          : { provide: CATALOG_OWNERSHIP_PORT, useClass: CatalogOwnershipGrpcClient },
        UploadRepository,
        UploadService,
      ],
      exports: [
        UPLOAD_CONFIG,
        UPLOAD_DB,
        UPLOAD_POOL,
        UPLOAD_BLOB_STORAGE,
        CATALOG_OWNERSHIP_PORT,
        UploadRepository,
        UploadService,
      ],
    };
  }
}
