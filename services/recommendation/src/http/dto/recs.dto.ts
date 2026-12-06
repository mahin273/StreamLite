import { z } from 'zod';

export const TrendingQuerySchema = z.object({
  genre: z.string().trim().min(1).max(50).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type TrendingQueryDto = z.infer<typeof TrendingQuerySchema>;

export interface TrendingResponse {
  items: string[];
  genre?: string | undefined;
}

export const HomeQuerySchema = z.object({
  genres: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(15),
});

export type HomeQueryDto = z.infer<typeof HomeQuerySchema>;

export const SimilarQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(30).default(12),
});

export type SimilarQueryDto = z.infer<typeof SimilarQuerySchema>;

export interface HomeRecommendationRow {
  key: string;
  title: string;
  reasonTitleId?: string | undefined;
  items: string[];
}

export interface HomeRecsResponse {
  coldStart: boolean;
  rows: HomeRecommendationRow[];
}

export interface SimilarTitlesResponse {
  titleId: string;
  items: string[];
}
