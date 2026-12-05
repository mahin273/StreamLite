import { z } from 'zod';

export const WATCH_CONFIG = 'WATCH_CONFIG';

const WatchConfigSchema = z.object({
  nodeEnv: z.string().min(1),
  httpPort: z.number().int().min(1).max(65535),
  grpcUrl: z.string().min(1),
  catalogGrpcUrl: z.string().min(1),
  dbUrl: z.string().min(1),
  redisUrl: z.string().url(),
  jwksUrl: z.string().url(),
  jwtIssuer: z.string().min(1),
  jwtAudience: z.string().min(1),
  flushIntervalMs: z.number().int().positive(),
  flushBatchSize: z.number().int().positive(),
  redisProgressTtlSec: z.number().int().positive(),
  completionRatioThreshold: z.number().positive().max(1),
  autoStartFlusher: z.boolean(),
  grpcTimeoutMs: z.number().int().positive(),
  catalogBreakerFailureThreshold: z.number().int().positive(),
  catalogBreakerResetTimeoutMs: z.number().int().positive(),
});

export type WatchConfig = z.infer<typeof WatchConfigSchema>;

export function loadWatchConfig(overrides?: Partial<WatchConfig>): WatchConfig {
  return WatchConfigSchema.parse({
    nodeEnv: overrides?.nodeEnv ?? process.env['NODE_ENV'] ?? 'development',
    httpPort: overrides?.httpPort ?? Number(process.env['WATCH_HTTP_PORT'] || 3005),
    grpcUrl: overrides?.grpcUrl ?? process.env['WATCH_GRPC_URL'] ?? '0.0.0.0:50055',
    catalogGrpcUrl:
      overrides?.catalogGrpcUrl ?? process.env['CATALOG_GRPC_URL'] ?? '127.0.0.1:50052',
    dbUrl:
      overrides?.dbUrl ??
      process.env['WATCH_DB_URL'] ??
      'postgres://watch:10273@localhost:5436/watch_db',
    redisUrl: overrides?.redisUrl ?? process.env['REDIS_URL'] ?? 'redis://localhost:6379',
    jwksUrl:
      overrides?.jwksUrl ??
      process.env['AUTH_JWKS_URL'] ??
      'http://localhost:3001/.well-known/jwks.json',
    jwtIssuer: overrides?.jwtIssuer ?? process.env['JWT_ISSUER'] ?? 'streamlite-auth',
    jwtAudience: overrides?.jwtAudience ?? process.env['JWT_AUDIENCE'] ?? 'streamlite-api',
    flushIntervalMs:
      overrides?.flushIntervalMs ?? Number(process.env['WATCH_FLUSH_INTERVAL_MS'] || 10_000),
    flushBatchSize:
      overrides?.flushBatchSize ?? Number(process.env['WATCH_FLUSH_BATCH_SIZE'] || 100),
    redisProgressTtlSec:
      overrides?.redisProgressTtlSec ??
      Number(process.env['WATCH_REDIS_PROGRESS_TTL_SEC'] || 7 * 24 * 3600),
    completionRatioThreshold:
      overrides?.completionRatioThreshold ??
      Number(process.env['WATCH_COMPLETION_THRESHOLD'] || 0.92),
    autoStartFlusher: overrides?.autoStartFlusher ?? true,
    grpcTimeoutMs: overrides?.grpcTimeoutMs ?? Number(process.env['WATCH_GRPC_TIMEOUT_MS'] || 2000),
    catalogBreakerFailureThreshold:
      overrides?.catalogBreakerFailureThreshold ??
      Number(process.env['CATALOG_BREAKER_FAILURE_THRESHOLD'] || 3),
    catalogBreakerResetTimeoutMs:
      overrides?.catalogBreakerResetTimeoutMs ??
      Number(process.env['CATALOG_BREAKER_RESET_MS'] || 15_000),
  });
}
