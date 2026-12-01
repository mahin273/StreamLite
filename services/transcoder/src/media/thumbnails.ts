import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runFfmpeg } from './ffmpeg.js';

function formatVttTime(totalSec: number): string {
  const safe = Math.max(0, totalSec);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return (
    `${String(hours).padStart(2, '0')}:` +
    `${String(mins).padStart(2, '0')}:` +
    `${String(secs).padStart(2, '0')}.` +
    `${String(ms).padStart(3, '0')}`
  );
}

export function buildSpriteVttContent(params: {
  durationSec: number;
  intervalSec: number;
  tileWidth: number;
  tileHeight: number;
  cols: number;
  spriteFileName?: string | undefined;
}): string {
  const spriteFile = params.spriteFileName ?? 'sprite.jpg';
  const totalFrames = Math.max(1, Math.ceil(params.durationSec / params.intervalSec));
  const lines: string[] = ['WEBVTT', ''];

  for (let i = 0; i < totalFrames; i++) {
    const startSec = i * params.intervalSec;
    const endSec = Math.min(params.durationSec, (i + 1) * params.intervalSec);
    if (endSec <= startSec && i > 0) break;

    const col = i % params.cols;
    const row = Math.floor(i / params.cols);
    const x = col * params.tileWidth;
    const y = row * params.tileHeight;

    lines.push(`${formatVttTime(startSec)} --> ${formatVttTime(Math.max(endSec, startSec + 0.1))}`);
    lines.push(`${spriteFile}#xywh=${x},${y},${params.tileWidth},${params.tileHeight}`);
    lines.push('');
  }

  return lines.join('\n');
}

export async function generatePoster(params: {
  ffmpegBin?: string | undefined;
  inputPath: string;
  outputPath: string;
  durationSec: number;
  signal?: AbortSignal | undefined;
}): Promise<void> {
  const captureAt = Math.max(0, Number((params.durationSec * 0.1).toFixed(2)));
  const args = [
    '-hide_banner',
    '-y',
    '-ss',
    String(captureAt),
    '-i',
    params.inputPath,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    params.outputPath,
  ];
  await runFfmpeg(args, { ffmpegBin: params.ffmpegBin, signal: params.signal });
}

export async function generateSeekSprites(params: {
  ffmpegBin?: string | undefined;
  inputPath: string;
  outputDir: string;
  durationSec: number;
  sourceWidth: number;
  sourceHeight: number;
  signal?: AbortSignal | undefined;
}): Promise<{ spritePath: string; spriteVttPath: string }> {
  const intervalSec =
    params.durationSec < 10 ? Math.max(1, Math.floor(params.durationSec / 2)) : 10;
  const cols = 10;
  const tileWidth = 240;
  // Match FFmpeg scale=240:-2 rounding to even integer height
  const tileHeight = Math.max(2, Math.round((params.sourceHeight * tileWidth) / params.sourceWidth / 2) * 2);
  const totalFrames = Math.max(1, Math.min(100, Math.ceil(params.durationSec / intervalSec)));
  const rows = Math.max(1, Math.min(10, Math.ceil(totalFrames / cols)));

  const spritePath = join(params.outputDir, 'sprite.jpg');
  const spriteVttPath = join(params.outputDir, 'sprite.vtt');

  const args = [
    '-hide_banner',
    '-y',
    '-i',
    params.inputPath,
    '-vf',
    `fps=1/${intervalSec},scale=${tileWidth}:-2,tile=${cols}x${rows}`,
    '-frames:v',
    '1',
    '-q:v',
    '4',
    spritePath,
  ];

  await runFfmpeg(args, { ffmpegBin: params.ffmpegBin, signal: params.signal });

  const vttContent = buildSpriteVttContent({
    durationSec: params.durationSec,
    intervalSec,
    tileWidth,
    tileHeight,
    cols,
    spriteFileName: 'sprite.jpg',
  });
  await writeFile(spriteVttPath, vttContent, 'utf8');

  return { spritePath, spriteVttPath };
}
