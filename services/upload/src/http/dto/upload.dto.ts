import { z } from 'zod';
import type { UploadedPartInfo } from '@streamlite/blob';

export const ALLOWED_VIDEO_CONTENT_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/x-matroska',
  'video/webm',
] as const;

export const CreateUploadDtoSchema = z.object({
  videoId: z.string({ required_error: 'videoId is required' }).uuid('videoId must be a valid UUID'),
  fileName: z
    .string({ required_error: 'fileName is required' })
    .min(1, 'fileName cannot be empty')
    .max(255, 'fileName cannot exceed 255 characters')
    .trim(),
  sizeBytes: z.coerce
    .number({ required_error: 'sizeBytes is required' })
    .int('sizeBytes must be an integer')
    .positive('sizeBytes must be greater than 0'),
  contentType: z.enum(ALLOWED_VIDEO_CONTENT_TYPES, {
    errorMap: () => ({
      message: `contentType must be one of: ${ALLOWED_VIDEO_CONTENT_TYPES.join(', ')}`,
    }),
  }),
});

export type CreateUploadDto = z.infer<typeof CreateUploadDtoSchema>;

export const PresignPartsDtoSchema = z.object({
  partNumbers: z
    .array(z.coerce.number().int().min(1).max(10000))
    .min(1, 'At least one partNumber is required')
    .max(100, 'Cannot presign more than 100 parts per request'),
});

export type PresignPartsDto = z.infer<typeof PresignPartsDtoSchema>;

export const CompleteUploadDtoSchema = z.object({
  parts: z
    .array(
      z.object({
        n: z.coerce.number().int().min(1).max(10000),
        etag: z.string().min(1, 'Part etag is required').trim(),
      }),
    )
    .min(1, 'At least one completed part is required')
    .max(10000),
});

export type CompleteUploadDto = z.infer<typeof CompleteUploadDtoSchema>;

export interface PresignedPartUrl {
  n: number;
  url: string;
}

export interface CreateUploadResponse {
  uploadId: string;
  videoId: string;
  objectKey: string;
  partSize: number;
  totalParts: number;
  parts: PresignedPartUrl[];
  expiresAt: string;
}

export interface UploadStatusResponse {
  uploadId: string;
  videoId: string;
  status: string;
  partSize: number;
  sizeBytes: number;
  expiresAt: string;
  uploadedParts: UploadedPartInfo[];
}

export interface PresignPartsResponse {
  uploadId: string;
  expiresIn: number;
  parts: PresignedPartUrl[];
}

export interface CompleteUploadResponse {
  uploadId: string;
  videoId: string;
  status: 'completed';
  objectKey: string;
  completedAt: string;
}
