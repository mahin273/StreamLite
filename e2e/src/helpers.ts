import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';

const execFileAsync = promisify(execFile);

export function resolveEnvValue(key: string, fallback: string): string {
  if (process.env[key]) {
    return process.env[key];
  }

  for (const candidate of [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../.env'),
    resolve(process.cwd(), '.env.example'),
    resolve(process.cwd(), '../.env.example'),
  ]) {
    if (existsSync(candidate)) {
      const content = readFileSync(candidate, 'utf8');
      const match = content.match(new RegExp(`^${key}=(.+)$`, 'm'));
      if (match?.[1]?.trim()) {
        return match[1].trim();
      }
    }
  }

  return fallback;
}

export async function generateSampleMp4(outputPath: string): Promise<void> {
  const bin = typeof ffmpegPath === 'string' ? ffmpegPath : (ffmpegPath as unknown as string);
  if (!bin) {
    throw new Error('ffmpeg-static binary path not found');
  }

  await execFileAsync(bin, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=24:duration=2',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=2',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '24',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    outputPath,
  ]);
}

export async function pollUntil<T>(
  fn: () => Promise<T | null | undefined>,
  timeoutMs: number,
  intervalMs = 250,
  label = 'condition',
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fn();
    if (res !== null && res !== undefined) {
      return res;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

export function extractSetCookieValue(headers: Headers, cookieName: string): string | null {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const list = getSetCookie ? getSetCookie.call(headers) : [headers.get('set-cookie') ?? ''];
  for (const raw of list) {
    const match = raw.match(new RegExp(`${cookieName}=([^;]+)`));
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

export async function requestJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<{ status: number; data: T; headers: Headers }> {
  const res = await fetch(url, init);
  const text = await res.text();
  const data = (text ? JSON.parse(text) : undefined) as T;
  return { status: res.status, data, headers: res.headers };
}
