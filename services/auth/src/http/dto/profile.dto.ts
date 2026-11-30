import { z } from 'zod';

export const CreateProfileDtoSchema = z.object({
  name: z
    .string({ required_error: 'Profile name is required' })
    .min(1, 'Profile name must be at least 1 character')
    .max(32, 'Profile name must be at most 32 characters')
    .trim(),
  avatar: z.string().url('Avatar must be a valid URL').optional(),
  is_kids: z.boolean().optional().default(false),
  age_limit: z.coerce.number().int().min(0, 'Age limit must be at least 0').max(18, 'Age limit cannot exceed 18').optional(),
});

export type CreateProfileDto = z.infer<typeof CreateProfileDtoSchema>;

export const UpdateProfileDtoSchema = z.object({
  name: z
    .string()
    .min(1, 'Profile name must be at least 1 character')
    .max(32, 'Profile name must be at most 32 characters')
    .trim()
    .optional(),
  avatar: z.string().url('Avatar must be a valid URL').nullable().optional(),
  is_kids: z.boolean().optional(),
  age_limit: z.coerce.number().int().min(0, 'Age limit must be at least 0').max(18, 'Age limit cannot exceed 18').optional(),
});

export type UpdateProfileDto = z.infer<typeof UpdateProfileDtoSchema>;

export const ProfileTokenDtoSchema = z.object({
  profileId: z.string({ required_error: 'profileId is required' }).uuid('Invalid profileId UUID format'),
});

export type ProfileTokenDto = z.infer<typeof ProfileTokenDtoSchema>;

export interface ProfileResponse {
  id: string;
  userId: string;
  name: string;
  avatar: string | null;
  isKids: boolean;
  ageLimit: number;
  createdAt: string;
}

export interface ProfileTokenResponse {
  accessToken: string;
  expiresIn: number;
}
