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
