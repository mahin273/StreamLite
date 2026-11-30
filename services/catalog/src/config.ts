export const CATALOG_CONFIG = 'CATALOG_CONFIG';

export interface CatalogConfig {
  nodeEnv: string;
  httpPort: number;
  grpcUrl: string;
  dbUrl: string;
  jwksUrl: string;
  jwtIssuer: string;
  jwtAudience: string;
  mediaBucket: string;
  presignExpiresInSec: number;
}

export function loadCatalogConfig(overrides?: Partial<CatalogConfig>): CatalogConfig {
  return {
    nodeEnv: overrides?.nodeEnv ?? process.env['NODE_ENV'] ?? 'development',
    httpPort: overrides?.httpPort ?? Number(process.env['CATALOG_HTTP_PORT'] || 3002),
    grpcUrl: overrides?.grpcUrl ?? process.env['CATALOG_GRPC_URL'] ?? '0.0.0.0:50052',
    dbUrl:
      overrides?.dbUrl ??
      process.env['CATALOG_DB_URL'] ??
      'postgres://catalog:10273@localhost:5433/catalog_db',
    jwksUrl:
      overrides?.jwksUrl ??
      process.env['AUTH_JWKS_URL'] ??
      'http://localhost:3001/.well-known/jwks.json',
    jwtIssuer: overrides?.jwtIssuer ?? process.env['JWT_ISSUER'] ?? 'streamlite-auth',
    jwtAudience: overrides?.jwtAudience ?? process.env['JWT_AUDIENCE'] ?? 'streamlite-api',
    mediaBucket: overrides?.mediaBucket ?? process.env['S3_MEDIA_BUCKET'] ?? 'media',
    presignExpiresInSec:
      overrides?.presignExpiresInSec ?? Number(process.env['PRESIGN_EXPIRES_SEC'] || 900),
  };
}
