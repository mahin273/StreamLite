import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { BlobStorage } from '@streamlite/blob';
import { loadTranscoderConfig, type TranscoderConfig } from '../config.js';
import { buildHlsTranscodeArgs, runFfmpeg } from './ffmpeg.js';
import { type MediaProbeResult, runFfprobe } from './ffprobe.js';
import { type AbrRendition, planAbrLadder } from './ladder.js';
import { generatePoster, generateSeekSprites } from './thumbnails.js';

export interface LocalTranscodeResult {
  workDir: string;
  hlsDir: string;
  probe: MediaProbeResult;
  renditions: AbrRendition[];
  posterPath: string;
  spritePath: string;
  spriteVttPath: string;
}

export async function downloadStreamToFile(
  stream: NodeJS.ReadableStream,
  destPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const writer = createWriteStream(destPath);
  await pipeline(stream, writer, signal ? { signal } : undefined);
}

/**
 * Executes local scratch validation, FFmpeg fMP4 HLS packaging, poster & sprite creation.
 * Separated from S3 segment publishing so it can be verified locally or composed in Chunk 17.
 */
export class TranscodePipeline {
  private readonly cfg: TranscoderConfig;

  constructor(config?: Partial<TranscoderConfig>) {
    this.cfg = loadTranscoderConfig(config);
  }

  async transcodeLocalFile(params: {
    videoId: string;
    inputPath: string;
    workDir?: string | undefined;
    signal?: AbortSignal | undefined;
    onProgress?: ((pct: number) => void) | undefined;
  }): Promise<LocalTranscodeResult> {
    // Build directory solely from system UUID videoId (never user filenames)
    const safeId = params.videoId.replace(/[^a-zA-Z0-9-]/g, '');
    const workDir = params.workDir ?? join(this.cfg.scratchDir, safeId);
    const hlsDir = join(workDir, 'hls');
    await mkdir(hlsDir, { recursive: true });

    const probe = await runFfprobe(params.inputPath, {
      ffprobeBin: this.cfg.ffprobeBin,
      signal: params.signal,
      maxDurationSec: this.cfg.maxVideoDurationSec,
      maxHeight: this.cfg.maxVideoHeight,
    });

    const renditions = planAbrLadder(probe.height);
    for (const r of renditions) {
      await mkdir(join(hlsDir, r.name), { recursive: true });
    }

    // Per-job timeout: max(3 * duration, 60s) combined with worker lease signal
    const timeoutMs = Math.max(Math.ceil(probe.durationSec * 3), 60) * 1000;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = params.signal
      ? AbortSignal.any([params.signal, timeoutSignal])
      : timeoutSignal;

    const totalUs = Math.max(1, probe.durationSec * 1_000_000);
    const args = buildHlsTranscodeArgs({
      inputPath: params.inputPath,
      outputDir: hlsDir,
      renditions,
      hasAudio: probe.hasAudio,
      preset: this.cfg.ffmpegPreset,
      crf: this.cfg.ffmpegCrf,
      segmentDurationSec: this.cfg.segmentDurationSec,
    });

    await runFfmpeg(args, {
      ffmpegBin: this.cfg.ffmpegBin,
      signal: combinedSignal,
      onProgress: (outTimeUs) => {
        const pct = Math.max(0, Math.min(90, Math.round((outTimeUs / totalUs) * 90)));
        params.onProgress?.(pct);
      },
    });

    const posterPath = join(hlsDir, 'poster.jpg');
    await generatePoster({
      ffmpegBin: this.cfg.ffmpegBin,
      inputPath: params.inputPath,
      outputPath: posterPath,
      durationSec: probe.durationSec,
      signal: combinedSignal,
    });

    const { spritePath, spriteVttPath } = await generateSeekSprites({
      ffmpegBin: this.cfg.ffmpegBin,
      inputPath: params.inputPath,
      outputDir: hlsDir,
      durationSec: probe.durationSec,
      sourceWidth: probe.width,
      sourceHeight: probe.height,
      signal: combinedSignal,
    });

    params.onProgress?.(95);

    return {
      workDir,
      hlsDir,
      probe,
      renditions,
      posterPath,
      spritePath,
      spriteVttPath,
    };
  }

  async downloadAndPrepareInput(params: {
    blobStorage: BlobStorage;
    bucket: string;
    sourceKey: string;
    workDir: string;
    signal?: AbortSignal | undefined;
  }): Promise<string> {
    await mkdir(params.workDir, { recursive: true });
    const inputPath = join(params.workDir, 'source.bin');
    const stream = await params.blobStorage.getObject(params.bucket, params.sourceKey);
    await downloadStreamToFile(stream, inputPath, params.signal);
    return inputPath;
  }

  async cleanupScratch(workDir: string): Promise<void> {
    await rm(workDir, { recursive: true, force: true });
  }
}
