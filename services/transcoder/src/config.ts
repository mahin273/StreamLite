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
  };
}
