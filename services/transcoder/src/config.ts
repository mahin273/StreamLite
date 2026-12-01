import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';

export const TRANSCODER_CONFIG = 'TRANSCODER_CONFIG';

export interface TranscoderConfig {
  nodeEnv: string;
  dbUrl: string;
  workerId: string;
  leaseDurationSec: number;
  heartbeatIntervalMs: number;
  pollIntervalMs: number;
  pollJitterMs: number;
  progressThrottleMs: number;
  maxAttempts: number;
  baseBackoffSec: number;
  maxBackoffSec: number;
  rawBucket: string;
  mediaBucket: string;
  scratchDir: string;
  ffmpegBin: string;
  ffprobeBin: string;
  maxVideoDurationSec: number;
  maxVideoHeight: number;
  segmentDurationSec: number;
  ffmpegPreset: string;
  ffmpegCrf: number;
  uploadPoolConcurrency: number;
}

export function loadTranscoderConfig(overrides?: Partial<TranscoderConfig>): TranscoderConfig {
  return {
    nodeEnv: overrides?.nodeEnv ?? process.env['NODE_ENV'] ?? 'development',
    dbUrl:
      overrides?.dbUrl ??
      process.env['TRANSCODER_DB_URL'] ??
      'postgres://transcoder:10273@localhost:5439/transcoder_db',
    workerId:
      overrides?.workerId ??
      process.env['TRANSCODER_WORKER_ID'] ??
      `${hostname()}-${process.pid}-${randomUUID().slice(0, 6)}`,
    leaseDurationSec:
      overrides?.leaseDurationSec ?? Number(process.env['TRANSCODER_LEASE_SEC'] || 60),
    heartbeatIntervalMs:
      overrides?.heartbeatIntervalMs ?? Number(process.env['TRANSCODER_HEARTBEAT_MS'] || 15_000),
    pollIntervalMs:
      overrides?.pollIntervalMs ?? Number(process.env['TRANSCODER_POLL_MS'] || 2_000),
    pollJitterMs:
      overrides?.pollJitterMs ?? Number(process.env['TRANSCODER_POLL_JITTER_MS'] || 500),
    progressThrottleMs:
      overrides?.progressThrottleMs ??
      Number(process.env['TRANSCODER_PROGRESS_THROTTLE_MS'] || 2_000),
    maxAttempts: overrides?.maxAttempts ?? Number(process.env['TRANSCODER_MAX_ATTEMPTS'] || 3),
    baseBackoffSec:
      overrides?.baseBackoffSec ?? Number(process.env['TRANSCODER_BASE_BACKOFF_SEC'] || 60),
    maxBackoffSec:
      overrides?.maxBackoffSec ?? Number(process.env['TRANSCODER_MAX_BACKOFF_SEC'] || 1800),
    rawBucket: overrides?.rawBucket ?? process.env['S3_RAW_BUCKET'] ?? 'raw',
    mediaBucket: overrides?.mediaBucket ?? process.env['S3_MEDIA_BUCKET'] ?? 'media',
    scratchDir: overrides?.scratchDir ?? process.env['TRANSCODER_SCRATCH_DIR'] ?? '/tmp/streamlite-scratch',
    ffmpegBin: overrides?.ffmpegBin ?? process.env['FFMPEG_PATH'] ?? 'ffmpeg',
    ffprobeBin: overrides?.ffprobeBin ?? process.env['FFPROBE_PATH'] ?? 'ffprobe',
    maxVideoDurationSec:
      overrides?.maxVideoDurationSec ?? Number(process.env['MAX_VIDEO_DURATION_SEC'] || 4 * 3600),
    maxVideoHeight: overrides?.maxVideoHeight ?? Number(process.env['MAX_VIDEO_HEIGHT'] || 4320),
    segmentDurationSec:
      overrides?.segmentDurationSec ?? Number(process.env['HLS_SEGMENT_DURATION_SEC'] || 6),
    ffmpegPreset: overrides?.ffmpegPreset ?? process.env['FFMPEG_PRESET'] ?? 'veryfast',
    ffmpegCrf: overrides?.ffmpegCrf ?? Number(process.env['FFMPEG_CRF'] || 22),
    uploadPoolConcurrency:
      overrides?.uploadPoolConcurrency ??
      Number(process.env['TRANSCODER_UPLOAD_CONCURRENCY'] || 16),
  };
}
