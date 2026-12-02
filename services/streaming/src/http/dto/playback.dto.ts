import { z } from 'zod';

export const StartPlaybackDtoSchema = z
  .object({
    videoId: z.string().uuid('videoId must be a valid UUID'),
  })
  .strict();

export type StartPlaybackDto = z.infer<typeof StartPlaybackDtoSchema>;

export interface SubtitleTrackResponse {
  id: string;
  lang: string;
  label: string;
  url: string;
}

export interface NextEpisodeResponse {
  videoId: string;
  title: string;
  episodeNumber: number;
  seasonNumber: number;
}

export interface StartPlaybackResponse {
  sessionId: string;
  manifestUrl: string;
  expiresAt: string;
  resumePositionSec: number;
  subtitles: SubtitleTrackResponse[];
  nextEpisode?: NextEpisodeResponse | undefined;
}

export interface HeartbeatResponse {
  sessionId: string;
  expiresAt: string;
}
