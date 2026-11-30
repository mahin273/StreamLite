export const UPLOAD_CONFIG = 'UPLOAD_CONFIG';

export interface UploadConfig {
  nodeEnv: string;
  httpPort: number;
  dbUrl: string;
  catalogGrpcUrl: string;
  jwksUrl: string;
  jwtIssuer: string;
  jwtAudience: string;
  rawBucket: string;
  maxSizeBytes: number;
  partSizeBytes: number;
  presignExpiresInSec: number;
  sessionTtlHours: number;
  maxActiveUploadsPerUser: number;
  dailyByteQuotaPerUser: number;
  initialPresignPartsLimit: number;
}

export function loadUploadConfig(overrides?: Partial<UploadConfig>): UploadConfig {
  return {
    nodeEnv: overrides?.nodeEnv ?? process.env['NODE_ENV'] ?? 'development',
    httpPort: overrides?.httpPort ?? Number(process.env['UPLOAD_HTTP_PORT'] || 3003),
    dbUrl:
      overrides?.dbUrl ??
      process.env['UPLOAD_DB_URL'] ??
      'postgres://upload:10273@localhost:5434/upload_db',
    catalogGrpcUrl:
      overrides?.catalogGrpcUrl ?? process.env['CATALOG_GRPC_URL'] ?? '127.0.0.1:50052',
    jwksUrl:
      overrides?.jwksUrl ??
      process.env['AUTH_JWKS_URL'] ??
      'http://localhost:3001/.well-known/jwks.json',
    jwtIssuer: overrides?.jwtIssuer ?? process.env['JWT_ISSUER'] ?? 'streamlite-auth',
    jwtAudience: overrides?.jwtAudience ?? process.env['JWT_AUDIENCE'] ?? 'streamlite-api',
    rawBucket: overrides?.rawBucket ?? process.env['S3_RAW_BUCKET'] ?? 'raw',
    maxSizeBytes:
      overrides?.maxSizeBytes ??
      Number(process.env['UPLOAD_MAX_SIZE_BYTES'] || 4 * 1024 * 1024 * 1024), // 4 GiB
    partSizeBytes:
      overrides?.partSizeBytes ?? Number(process.env['UPLOAD_PART_SIZE_BYTES'] || 16 * 1024 * 1024), // 16 MiB
    presignExpiresInSec:
      overrides?.presignExpiresInSec ?? Number(process.env['PRESIGN_EXPIRES_SEC'] || 900), // 15m
    sessionTtlHours: overrides?.sessionTtlHours ?? Number(process.env['UPLOAD_TTL_HOURS'] || 24),
    maxActiveUploadsPerUser:
      overrides?.maxActiveUploadsPerUser ??
      Number(process.env['UPLOAD_MAX_ACTIVE_PER_USER'] || 3),
    dailyByteQuotaPerUser:
      overrides?.dailyByteQuotaPerUser ??
      Number(process.env['UPLOAD_DAILY_BYTE_QUOTA'] || 20 * 1024 * 1024 * 1024), // 20 GiB
    initialPresignPartsLimit:
      overrides?.initialPresignPartsLimit ?? Number(process.env['UPLOAD_INITIAL_PRESIGN_PARTS'] || 50),
  };
}
