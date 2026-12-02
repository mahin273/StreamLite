import { z } from 'zod';

export const PutProgressDtoSchema = z
  .object({
    titleId: z.string().uuid('titleId must be a valid UUID'),
    videoId: z.string().uuid('videoId must be a valid UUID'),
    positionSec: z.number().int().min(0, 'positionSec must be >= 0'),
    durationSec: z.number().int().min(0, 'durationSec must be >= 0'),
    state: z.enum(['playing', 'paused', 'ended']),
  })
  .strict();

export type PutProgressDto = z.infer<typeof PutProgressDtoSchema>;

export interface PutProgressResponse {
  videoId: string;
  titleId: string;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  persistedMode: 'redis_buffered' | 'postgres_fallback';
  updatedAt: string;
}

export interface ProgressResponse {
  videoId: string;
  titleId: string | null;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  source: 'redis' | 'postgres' | 'default';
  lastWatchedAt: string | null;
}
