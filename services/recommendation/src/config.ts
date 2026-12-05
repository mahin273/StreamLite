import { z } from 'zod';

export const RECO_CONFIG = 'RECO_CONFIG';

const RecoConfigSchema = z.object({
  nodeEnv: z.string().min(1),
  httpPort: z.number().int().min(1).max(65535),
  dbUrl: z.string().min(1),
  redisUrl: z.string().url(),
  jwksUrl: z.string().url(),
  jwtIssuer: z.string().min(1),
  jwtAudience: z.string().min(1),
  trendingHalfLifeDays: z.number().positive(),
  trendingWindowDays: z.number().int().positive(),
  similarityTopK: z.number().int().positive(),
  maxGenrePerRow: z.number().int().positive(),
});

export type RecoConfig = z.infer<typeof RecoConfigSchema>;

export function loadRecoConfig(overrides?: Partial<RecoConfig>): RecoConfig {
  return RecoConfigSchema.parse({
    nodeEnv: overrides?.nodeEnv ?? process.env['NODE_ENV'] ?? 'development',
    httpPort: overrides?.httpPort ?? Number(process.env['RECO_HTTP_PORT'] || 3006),
    dbUrl:
      overrides?.dbUrl ??
      process.env['RECO_DB_URL'] ??
      'postgres://reco:10273@localhost:5437/reco_db',
    redisUrl: overrides?.redisUrl ?? process.env['REDIS_URL'] ?? 'redis://localhost:6379',
    jwksUrl:
      overrides?.jwksUrl ??
      process.env['AUTH_JWKS_URL'] ??
      'http://localhost:3001/.well-known/jwks.json',
    jwtIssuer: overrides?.jwtIssuer ?? process.env['JWT_ISSUER'] ?? 'streamlite-auth',
    jwtAudience: overrides?.jwtAudience ?? process.env['JWT_AUDIENCE'] ?? 'streamlite-api',
    trendingHalfLifeDays:
      overrides?.trendingHalfLifeDays ?? Number(process.env['RECO_TRENDING_HALF_LIFE_DAYS'] || 3),
    trendingWindowDays:
      overrides?.trendingWindowDays ?? Number(process.env['RECO_TRENDING_WINDOW_DAYS'] || 30),
    similarityTopK:
      overrides?.similarityTopK ?? Number(process.env['RECO_SIMILARITY_TOP_K'] || 30),
    maxGenrePerRow:
      overrides?.maxGenrePerRow ?? Number(process.env['RECO_MAX_GENRE_PER_ROW'] || 3),
  });
}
