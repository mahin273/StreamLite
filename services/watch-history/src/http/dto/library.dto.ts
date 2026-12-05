import { z } from 'zod';

export const PutRatingDtoSchema = z
  .object({
    value: z.union([z.literal(1), z.literal(-1)]),
  })
  .strict();

export type PutRatingDto = z.infer<typeof PutRatingDtoSchema>;

export const ContinueWatchingQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type ContinueWatchingQueryDto = z.infer<typeof ContinueWatchingQuerySchema>;

export interface ContinueWatchingNextEpisode {
  videoId: string;
  title: string;
  episodeNumber: number;
  seasonNumber: number;
}

export interface ContinueWatchingItem {
  titleId: string;
  videoId: string;
  positionSec: number;
  durationSec: number;
  lastWatchedAt: string;
  nextEpisode?: ContinueWatchingNextEpisode | undefined;
}

export interface WatchHistoryItem {
  videoId: string;
  titleId: string;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  lastWatchedAt: string;
}

export interface MyListItem {
  titleId: string;
  addedAt: string;
}

export interface RatingResponse {
  titleId: string;
  value: -1 | 1;
  updatedAt: string;
}
