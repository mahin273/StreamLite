export type RenditionName = '1080p' | '720p' | '480p';

export interface AbrRendition {
  name: RenditionName;
  height: number;
  maxVideoWidth: number;
  bitrate: number;
  maxrate: string;
  bufsize: string;
  audioBitrate: string;
}

const RENDITION_PRESETS: Record<RenditionName, AbrRendition> = {
  '1080p': {
    name: '1080p',
    height: 1080,
    maxVideoWidth: 1920,
    bitrate: 5_000_000,
    maxrate: '5000k',
    bufsize: '10000k',
    audioBitrate: '128k',
  },
  '720p': {
    name: '720p',
    height: 720,
    maxVideoWidth: 1280,
    bitrate: 2_800_000,
    maxrate: '2800k',
    bufsize: '5600k',
    audioBitrate: '128k',
  },
  '480p': {
    name: '480p',
    height: 480,
    maxVideoWidth: 854,
    bitrate: 1_400_000,
    maxrate: '1400k',
    bufsize: '2800k',
    audioBitrate: '96k',
  },
};

/**
 * Selects target HLS ABR ladder based on source height without upscaling:
 * - source >= 1080p -> 1080p, 720p, 480p
 * - source >= 720p  -> 720p, 480p
 * - otherwise       -> 480p only
 */
export function planAbrLadder(sourceHeight: number): AbrRendition[] {
  if (sourceHeight >= 1080) {
    return [RENDITION_PRESETS['1080p'], RENDITION_PRESETS['720p'], RENDITION_PRESETS['480p']];
  }
  if (sourceHeight >= 720) {
    return [RENDITION_PRESETS['720p'], RENDITION_PRESETS['480p']];
  }
  return [RENDITION_PRESETS['480p']];
}
