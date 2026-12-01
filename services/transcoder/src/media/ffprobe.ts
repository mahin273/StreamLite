import { execFile } from 'node:child_process';
import { z } from 'zod';
import { PermanentMediaError } from '../worker/job-processor.port.js';

const FfprobeStreamSchema = z.object({
  index: z.number().int().optional(),
  codec_type: z.string(),
  codec_name: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  duration: z.coerce.number().optional(),
  tags: z.record(z.string()).optional(),
  side_data_list: z
    .array(
      z.object({
        rotation: z.coerce.number().optional(),
      }),
    )
    .optional(),
});

const FfprobeOutputSchema = z.object({
  streams: z.array(FfprobeStreamSchema).default([]),
  format: z
    .object({
      duration: z.coerce.number().optional(),
      size: z.coerce.number().optional(),
      format_name: z.string().optional(),
    })
    .optional(),
});

export interface MediaProbeResult {
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  videoCodec: string;
}

export interface RunFfprobeOptions {
  ffprobeBin?: string | undefined;
  signal?: AbortSignal | undefined;
  maxDurationSec?: number | undefined;
  maxHeight?: number | undefined;
  timeoutMs?: number | undefined;
}

function getStreamRotation(stream: z.infer<typeof FfprobeStreamSchema>): number {
  const tagRotate = stream.tags?.['rotate'];
  if (tagRotate) {
    const parsed = Number(tagRotate);
    if (Number.isFinite(parsed)) return Math.abs(Math.round(parsed)) % 360;
  }
  const sideRotate = stream.side_data_list?.find((d) => d.rotation !== undefined)?.rotation;
  if (sideRotate !== undefined && Number.isFinite(sideRotate)) {
    return Math.abs(Math.round(sideRotate)) % 360;
  }
  return 0;
}

export function runFfprobe(
  filePath: string,
  opts: RunFfprobeOptions = {},
): Promise<MediaProbeResult> {
  const ffprobeBin = opts.ffprobeBin ?? 'ffprobe';
  const maxDurationSec = opts.maxDurationSec ?? 4 * 3600;
  const maxHeight = opts.maxHeight ?? 4320;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  return new Promise((resolve, reject) => {
    execFile(
      ffprobeBin,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      {
        signal: opts.signal,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          if (opts.signal?.aborted) {
            return reject(opts.signal.reason ?? err);
          }
          return reject(
            new PermanentMediaError(
              `ffprobe failed to inspect media: ${stderr?.slice(-500) || err.message}`,
            ),
          );
        }

        let parsed: z.infer<typeof FfprobeOutputSchema>;
        try {
          const json = JSON.parse(stdout) as unknown;
          parsed = FfprobeOutputSchema.parse(json);
        } catch (parseErr) {
          return reject(
            new PermanentMediaError(
              `Invalid ffprobe JSON output: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
            ),
          );
        }

        const videoStream = parsed.streams.find((s) => s.codec_type === 'video');
        if (!videoStream || !videoStream.width || !videoStream.height) {
          return reject(new PermanentMediaError('Input file contains no valid video stream'));
        }

        const rawDuration = parsed.format?.duration ?? videoStream.duration ?? 0;
        if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
          return reject(
            new PermanentMediaError('Input video has invalid or zero duration'),
          );
        }
        if (rawDuration > maxDurationSec) {
          return reject(
            new PermanentMediaError(
              `Video duration ${rawDuration}s exceeds maximum allowed ${maxDurationSec}s`,
            ),
          );
        }

        // Handle rotated portrait mobile clips (90 or 270 degrees swaps display width/height)
        const rotation = getStreamRotation(videoStream);
        const swapped = rotation === 90 || rotation === 270;
        const width = swapped ? videoStream.height : videoStream.width;
        const height = swapped ? videoStream.width : videoStream.height;

        if (height > maxHeight || width > maxHeight * 2) {
          return reject(
            new PermanentMediaError(
              `Video resolution ${width}x${height} exceeds maximum allowed height ${maxHeight}`,
            ),
          );
        }

        const hasAudio = parsed.streams.some((s) => s.codec_type === 'audio');

        resolve({
          durationSec: rawDuration,
          width,
          height,
          hasAudio,
          videoCodec: videoStream.codec_name ?? 'unknown',
        });
      },
    );
  });
}
