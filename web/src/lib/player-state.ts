import { ApiRequestError } from './api-error.js';

export interface HlsLevelLike {
  height: number;
  bitrate: number;
}

export interface QualityOption {
  index: number;
  label: string;
  height: number;
  bitrate: number;
}

/**
 * Formats HLS rendition levels into selector options (`-1` Auto first, followed by highest -> lowest).
 */
export function mapHlsLevelsToQualityOptions(levels: readonly HlsLevelLike[]): QualityOption[] {
  const mapped: QualityOption[] = levels.map((lvl, index) => {
    const mbps = (lvl.bitrate / 1_000_000).toFixed(1);
    const heightLabel = lvl.height > 0 ? `${lvl.height}p` : `Track ${index + 1}`;
    return {
      index,
      label: lvl.bitrate > 0 ? `${heightLabel} (${mbps} Mbps)` : heightLabel,
      height: lvl.height,
      bitrate: lvl.bitrate,
    };
  });

  mapped.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);

  return [
    {
      index: -1,
      label: 'Auto (ABR)',
      height: Number.MAX_SAFE_INTEGER,
      bitrate: 0,
    },
    ...mapped,
  ];
}

/**
 * Clamps initial seek target cleanly within `[0, durationSec - 5]` when resumePositionSec > 0.
 */
export function computeInitialSeek(resumePositionSec: number, durationSec?: number): number {
  if (!Number.isFinite(resumePositionSec) || resumePositionSec <= 0) {
    return 0;
  }

  if (durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0) {
    const maxSeek = Math.max(0, durationSec - 5);
    return Math.min(resumePositionSec, maxSeek);
  }

  return resumePositionSec;
}

/**
 * Extracts expiration unix timestamp (seconds) from `/media/{exp}/{sig}/{vid}/master.m3u8`.
 */
export function parseSignedManifestExpiry(manifestUrl: string): number | null {
  const match = manifestUrl.match(/\/media\/([0-9]+)\/[A-Za-z0-9_-]+\/[0-9a-fA-F-]{36}\//);
  if (!match?.[1]) {
    return null;
  }
  const exp = Number(match[1]);
  return Number.isFinite(exp) ? exp : null;
}

export interface PlaybackErrorPresentation {
  heading: string;
  message: string;
  canRetry: boolean;
  suggestProfileSwitch: boolean;
}

export function formatPlaybackError(err: unknown): PlaybackErrorPresentation {
  if (err instanceof ApiRequestError) {
    if (err.status === 429 || err.code === 'STREAM_LIMIT') {
      return {
        heading: 'Concurrent Stream Limit Reached',
        message:
          'Too many devices are streaming on your account right now. Stop playback on another screen and try again.',
        canRetry: true,
        suggestProfileSwitch: false,
      };
    }

    if (err.status === 403) {
      return {
        heading: 'Restricted Content or Profile Required',
        message: err.detail || 'This video is restricted for the currently active profile.',
        canRetry: false,
        suggestProfileSwitch: true,
      };
    }

    if (err.status === 409) {
      return {
        heading: 'Video Not Ready Yet',
        message: 'This video is still transcoding or unavailable for streaming right now.',
        canRetry: true,
        suggestProfileSwitch: false,
      };
    }

    if (err.status === 404) {
      return {
        heading: 'Video Not Found',
        message: 'The requested video is unavailable or unpublished.',
        canRetry: false,
        suggestProfileSwitch: false,
      };
    }

    return {
      heading: err.title || 'Playback Error',
      message: err.detail,
      canRetry: true,
      suggestProfileSwitch: false,
    };
  }

  return {
    heading: 'Playback Failed',
    message: err instanceof Error ? err.message : 'Unable to start video playback',
    canRetry: true,
    suggestProfileSwitch: false,
  };
}

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
