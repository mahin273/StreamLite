import { spawn } from 'node:child_process';
import readline from 'node:readline';
import type { AbrRendition } from './ladder.js';

export interface BuildHlsArgsParams {
  inputPath: string;
  outputDir: string;
  renditions: AbrRendition[];
  hasAudio: boolean;
  preset?: string | undefined;
  crf?: number | undefined;
  segmentDurationSec?: number | undefined;
}

export interface RunFfmpegOptions {
  ffmpegBin?: string | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((outTimeUs: number) => void) | undefined;
}

/**
 * Builds a single-decode multi-bitrate fMP4 HLS FFmpeg argument array.
 * Handles 1..N renditions, odd widths (-2), aligned keyframes, and silent sources.
 */
export function buildHlsTranscodeArgs(params: BuildHlsArgsParams): string[] {
  if (params.renditions.length === 0) {
    throw new Error('At least one rendition must be supplied');
  }

  const preset = params.preset ?? 'veryfast';
  const crf = params.crf ?? 22;
  const segDur = params.segmentDurationSec ?? 6;
  const n = params.renditions.length;

  let filterComplex: string;
  if (n === 1) {
    filterComplex = `[0:v]scale=-2:${params.renditions[0]!.height}[v0]`;
  } else {
    const splitLabels = params.renditions.map((_, i) => `[s${i}]`).join('');
    const scaleChains = params.renditions
      .map((r, i) => `[s${i}]scale=-2:${r.height}[v${i}]`)
      .join(';');
    filterComplex = `[0:v]split=${n}${splitLabels};${scaleChains}`;
  }

  const videoMaps = params.renditions.flatMap((_, i) => ['-map', `[v${i}]`]);
  const audioMaps = params.hasAudio ? params.renditions.flatMap(() => ['-map', '0:a:0']) : [];

  const bitrateFlags = params.renditions.flatMap((r, i) => [
    `-maxrate:v:${i}`,
    r.maxrate,
    `-bufsize:v:${i}`,
    r.bufsize,
  ]);

  const audioFlags = params.hasAudio
    ? [
        '-c:a',
        'aac',
        '-ac',
        '2',
        ...params.renditions.flatMap((r, i) => [`-b:a:${i}`, r.audioBitrate]),
      ]
    : ['-an'];

  const varStreamMap = params.renditions
    .map((r, i) => (params.hasAudio ? `v:${i},a:${i},name:${r.name}` : `v:${i},name:${r.name}`))
    .join(' ');

  return [
    '-hide_banner',
    '-y',
    '-nostats',
    '-progress',
    'pipe:1',
    '-i',
    params.inputPath,
    '-filter_complex',
    filterComplex,
    ...videoMaps,
    ...audioMaps,
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    String(crf),
    '-sc_threshold',
    '0',
    '-force_key_frames',
    `expr:gte(t,n_forced*${segDur})`,
    ...bitrateFlags,
    ...audioFlags,
    '-f',
    'hls',
    '-hls_time',
    String(segDur),
    '-hls_playlist_type',
    'vod',
    '-hls_flags',
    'independent_segments',
    '-hls_segment_type',
    'fmp4',
    '-hls_fmp4_init_filename',
    'init.mp4',
    '-master_pl_name',
    'master.m3u8',
    '-var_stream_map',
    varStreamMap,
    '-hls_segment_filename',
    `${params.outputDir}/%v/seg_%05d.m4s`,
    `${params.outputDir}/%v/index.m3u8`,
  ];
}

export function runFfmpeg(args: string[], opts: RunFfmpegOptions = {}): Promise<void> {
  const ffmpegBin = opts.ffmpegBin ?? 'ffmpeg';

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin, args, {
      ...(opts.signal ? { signal: opts.signal } : {}),
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      if (line.startsWith('out_time_us=')) {
        const val = Number(line.slice('out_time_us='.length));
        if (Number.isFinite(val) && val >= 0) {
          opts.onProgress?.(val);
        }
      }
    });

    let stderrTail = '';
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    });

    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      rl.close();
      reject(opts.signal?.aborted && opts.signal.reason ? opts.signal.reason : err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      rl.close();
      if (opts.signal?.aborted) {
        reject(opts.signal.reason ?? new Error('FFmpeg aborted'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg exited ${code}: ${stderrTail}`));
      }
    });
  });
}
