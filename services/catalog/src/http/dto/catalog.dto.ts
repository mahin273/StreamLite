import { z } from 'zod';
import { CursorPaginationQuerySchema } from '@streamlite/contracts';

export const CreateTitleDtoSchema = z.object({
  type: z.enum(['movie', 'series']),
  name: z.string().min(1, 'Title name is required').max(200).trim(),
  synopsis: z.string().max(5000).trim().optional().default(''),
  year: z.coerce.number().int().min(1888).max(2100),
  rating: z.coerce.number().int().min(0).max(18).optional().default(18),
  genres: z.array(z.string().min(1).max(50).trim()).max(10).optional().default([]),
  cast: z.array(z.string().min(1).max(100).trim()).max(30).optional().default([]),
});

export type CreateTitleDto = z.infer<typeof CreateTitleDtoSchema>;

export const UpdateTitleDtoSchema = z.object({
  name: z.string().min(1).max(200).trim().optional(),
  synopsis: z.string().max(5000).trim().optional(),
  year: z.coerce.number().int().min(1888).max(2100).optional(),
  rating: z.coerce.number().int().min(0).max(18).optional(),
  genres: z.array(z.string().min(1).max(50).trim()).max(10).optional(),
  cast: z.array(z.string().min(1).max(100).trim()).max(30).optional(),
});

export type UpdateTitleDto = z.infer<typeof UpdateTitleDtoSchema>;

export const CreateSeasonDtoSchema = z.object({
  number: z.coerce.number().int().min(1, 'Season number must be >= 1').max(100),
});

export type CreateSeasonDto = z.infer<typeof CreateSeasonDtoSchema>;

export const CreateEpisodeDtoSchema = z.object({
  seasonId: z.string().uuid('seasonId must be a valid UUID'),
  episodeNumber: z.coerce.number().int().min(1, 'episodeNumber must be >= 1').max(500),
  name: z.string().min(1, 'Episode name is required').max(200).trim(),
});

export type CreateEpisodeDto = z.infer<typeof CreateEpisodeDtoSchema>;

export const CreateImageUploadDtoSchema = z.object({
  kind: z.enum(['poster', 'backdrop']),
  contentType: z
    .enum(['image/jpeg', 'image/png', 'image/webp'])
    .optional()
    .default('image/jpeg'),
});

export type CreateImageUploadDto = z.infer<typeof CreateImageUploadDtoSchema>;

export const CreateSubtitleUploadDtoSchema = z.object({
  lang: z.string().min(2, 'Language code must be at least 2 characters').max(16).trim(),
  label: z.string().min(1, 'Language label is required').max(64).trim(),
});

export type CreateSubtitleUploadDto = z.infer<typeof CreateSubtitleUploadDtoSchema>;

export const SetFeaturedDtoSchema = z.object({
  featured: z.boolean(),
});

export type SetFeaturedDto = z.infer<typeof SetFeaturedDtoSchema>;

export const ListTitlesQuerySchema = CursorPaginationQuerySchema.extend({
  ids: z.string().optional(),
  genre: z.string().min(1).max(50).optional(),
  year: z.coerce.number().int().min(1888).max(2100).optional(),
  type: z.enum(['movie', 'series']).optional(),
  sort: z.enum(['newest', 'year', 'name']).optional().default('newest'),
});

export type ListTitlesQueryDto = z.infer<typeof ListTitlesQuerySchema>;

export const SearchTitlesQuerySchema = z.object({
  q: z.string().min(1, 'Search query q is required').max(200).trim(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type SearchTitlesQueryDto = z.infer<typeof SearchTitlesQuerySchema>;

export interface VideoResponse {
  id: string;
  titleId: string;
  seasonId: string | null;
  episodeNumber: number | null;
  name: string;
  status: string;
  durationSec: number;
  renditions: unknown;
  masterPlaylistKey: string | null;
  posterKey: string | null;
  spriteKey: string | null;
}

export interface TitleResponse {
  id: string;
  type: 'movie' | 'series';
  name: string;
  slug: string;
  synopsis: string;
  releaseYear: number;
  ageRating: number;
  genres: string[];
  castNames: string[];
  posterKey: string | null;
  backdropKey: string | null;
  status: 'draft' | 'published' | 'archived';
  featured: boolean;
  createdBy: string;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  videos?: VideoResponse[] | undefined;
}

export interface SeasonWithEpisodesResponse {
  id: string;
  titleId: string;
  number: number;
  episodes: VideoResponse[];
}

export interface PresignedUploadResponse {
  uploadUrl: string;
  objectKey: string;
  expiresIn: number;
}
