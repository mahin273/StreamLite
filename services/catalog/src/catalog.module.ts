import { type DynamicModule, Module } from '@nestjs/common';
import { AuthnModule, type AuthnModuleOptions } from '@streamlite/authn';
import { S3BlobStorage, type BlobStorage } from '@streamlite/blob';
import { OtelMetricsModule } from '@streamlite/otel';
import { CATALOG_CONFIG, loadCatalogConfig, type CatalogConfig } from './config.js';
import {
  CATALOG_DB,
  CATALOG_POOL,
  createCatalogDatabase,
  type DatabaseConfig,
} from './store/database.js';
import { CatalogRepository } from './store/catalog.repository.js';
import { CATALOG_BLOB_STORAGE, CatalogService } from './domain/catalog.service.js';
import { CatalogEventsHandler } from './events/catalog-events.handler.js';
import { TitlesController } from './http/titles.controller.js';
import { GenresController } from './http/genres.controller.js';
import { VideosController } from './http/videos.controller.js';
import { AdminTitlesController } from './http/admin-titles.controller.js';
import { HealthController } from './http/health.controller.js';
import { CatalogGrpcController } from './grpc/catalog.grpc.controller.js';

export interface CatalogModuleOptions extends DatabaseConfig {
  catalogConfig?: Partial<CatalogConfig> | undefined;
  authnOptions?: AuthnModuleOptions | undefined;
  blobStorage?: BlobStorage | undefined;
}

@Module({})
export class CatalogModule {
  static register(options?: CatalogModuleOptions): DynamicModule {
    const config = loadCatalogConfig(options?.catalogConfig);
    const { db, pool } = createCatalogDatabase({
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
      module: CatalogModule,
      imports: [
        AuthnModule.register(authnOptions),
        OtelMetricsModule.register({ serviceName: 'catalog' }),
      ],
      controllers: [
        TitlesController,
        GenresController,
        VideosController,
        AdminTitlesController,
        HealthController,
        CatalogGrpcController,
      ],
      providers: [
        { provide: CATALOG_CONFIG, useValue: config },
        { provide: CATALOG_DB, useValue: db },
        { provide: CATALOG_POOL, useValue: pool },
        { provide: CATALOG_BLOB_STORAGE, useValue: blobStorage },
        CatalogRepository,
        CatalogService,
        CatalogEventsHandler,
      ],
      exports: [
        CATALOG_CONFIG,
        CATALOG_DB,
        CATALOG_POOL,
        CATALOG_BLOB_STORAGE,
        CatalogRepository,
        CatalogService,
        CatalogEventsHandler,
      ],
    };
  }
}
