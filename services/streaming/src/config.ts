import { z } from 'zod';

export const STREAMING_CONFIG = 'STREAMING_CONFIG';

const StreamingConfigSchema = z.object({
  nodeEnv: z.string().min(1),
  httpPort: z.number().int().min(1).max(65535),
  redisUrl: z.string().url(),
  catalogGrpcUrl: z.string().min(1),
  watchGrpcUrl: z.string().min(1),
  jwksUrl: z.string().url(),
  jwtIssuer: z.string().min(1),
  jwtAudience: z.string().min(1),
  mediaBaseUrl: z.string().url(),
  mediaSecret: z.string().min(16, 'MEDIA_SECRET must be at least 16 characters'),
  signedUrlTtlSec: z.number().int().positive(),
  maxConcurrentStreams: z.number().int().positive(),
  streamSlotTtlSec: z.number().int().positive(),
  grpcTimeoutMs: z.number().int().positive(),
  watchBreakerFailureThreshold: z.number().int().positive(),
  watchBreakerResetTimeoutMs: z.number().int().positive(),
});

export type StreamingConfig = z.infer<typeof StreamingConfigSchema>;

/**
 * Loads and validates streaming service configuration from environment variables and optional overrides.
 * Fails fast via Zod validation if required secrets (such as MEDIA_SECRET) are missing or malformed.
 */
export function loadStreamingConfig(overrides?: Partial<StreamingConfig>): StreamingConfig {
  const raw = {
    nodeEnv: overrides?.nodeEnv ?? process.env['NODE_ENV'] ?? 'development',
    httpPort: overrides?.httpPort ?? Number(process.env['STREAMING_HTTP_PORT'] || 3004),
    redisUrl: overrides?.redisUrl ?? process.env['REDIS_URL'] ?? 'redis://localhost:6379',
    catalogGrpcUrl:
      overrides?.catalogGrpcUrl ?? process.env['CATALOG_GRPC_URL'] ?? '127.0.0.1:50052',
    watchGrpcUrl: overrides?.watchGrpcUrl ?? process.env['WATCH_GRPC_URL'] ?? '127.0.0.1:50055',
    jwksUrl:
      overrides?.jwksUrl ??
      process.env['AUTH_JWKS_URL'] ??
      'http://localhost:3001/.well-known/jwks.json',
    jwtIssuer: overrides?.jwtIssuer ?? process.env['JWT_ISSUER'] ?? 'streamlite-auth',
    jwtAudience: overrides?.jwtAudience ?? process.env['JWT_AUDIENCE'] ?? 'streamlite-api',
    mediaBaseUrl: overrides?.mediaBaseUrl ?? process.env['MEDIA_BASE_URL'] ?? 'http://localhost:8090',
    mediaSecret: overrides?.mediaSecret ?? process.env['MEDIA_SECRET'] ?? '',
    signedUrlTtlSec:
      overrides?.signedUrlTtlSec ?? Number(process.env['MEDIA_URL_TTL_SEC'] || 6 * 3600),
    maxConcurrentStreams:
      overrides?.maxConcurrentStreams ?? Number(process.env['STREAM_MAX_CONCURRENT'] || 2),
    streamSlotTtlSec:
      overrides?.streamSlotTtlSec ?? Number(process.env['STREAM_SLOT_TTL_SEC'] || 45),
    grpcTimeoutMs:
      overrides?.grpcTimeoutMs ?? Number(process.env['STREAMING_GRPC_TIMEOUT_MS'] || 2000),
    watchBreakerFailureThreshold:
      overrides?.watchBreakerFailureThreshold ??
      Number(process.env['WATCH_BREAKER_FAILURE_THRESHOLD'] || 3),
    watchBreakerResetTimeoutMs:
      overrides?.watchBreakerResetTimeoutMs ??
      Number(process.env['WATCH_BREAKER_RESET_MS'] || 15_000),
  };

  return StreamingConfigSchema.parse(raw);
}
