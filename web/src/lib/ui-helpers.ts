import type { CatalogTitleItem } from './playback-client.js';

export interface AvatarTheme {
  gradient: string;
  initials: string;
}

const AVATAR_GRADIENTS = [
  'linear-gradient(135deg, #e50914 0%, #8b0012 100%)',
  'linear-gradient(135deg, #2563eb 0%, #1e3a8a 100%)',
  'linear-gradient(135deg, #9333ea 0%, #4c1d95 100%)',
  'linear-gradient(135deg, #d97706 0%, #78350f 100%)',
  'linear-gradient(135deg, #059669 0%, #064e3b 100%)',
] as const;

const KIDS_GRADIENT = 'linear-gradient(135deg, #06b6d4 0%, #0284c7 60%, #4f46e5 100%)';

const CARD_BACKDROPS = [
  'linear-gradient(135deg, #1b1026 0%, #0d1326 60%, #090b12 100%)',
  'linear-gradient(135deg, #261015 0%, #13111c 60%, #08090f 100%)',
  'linear-gradient(135deg, #0f1f2c 0%, #0e1324 60%, #07090e 100%)',
  'linear-gradient(135deg, #191d12 0%, #121722 60%, #080a10 100%)',
] as const;

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function selectHeroTitle(titles: readonly CatalogTitleItem[]): CatalogTitleItem | null {
  if (titles.length === 0) {
    return null;
  }
  return titles.find((t) => t.featured) ?? titles[0] ?? null;
}

export function buildWatchHref(videoId: string, titleId?: string | null): string {
  const base = `/watch/${encodeURIComponent(videoId)}`;
  if (!titleId) {
    return base;
  }
  return `${base}?titleId=${encodeURIComponent(titleId)}`;
}

export function getAvatarTheme(name: string, isKids: boolean): AvatarTheme {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials =
    words.length >= 2
      ? `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase()
      : (words[0]?.slice(0, 2) || 'ST').toUpperCase();

  if (isKids) {
    return { gradient: KIDS_GRADIENT, initials };
  }

  const idx = hashString(name) % AVATAR_GRADIENTS.length;
  return {
    gradient: AVATAR_GRADIENTS[idx]!,
    initials,
  };
}

export function getCardBackdropGradient(titleName: string): string {
  const idx = hashString(titleName) % CARD_BACKDROPS.length;
  return CARD_BACKDROPS[idx]!;
}

export function buildProgressPayload(
  titleId: string,
  videoId: string,
  positionSec: number,
  durationSec: number,
  state: 'playing' | 'paused' | 'ended',
): {
  titleId: string;
  videoId: string;
  positionSec: number;
  durationSec: number;
  state: 'playing' | 'paused' | 'ended';
} {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 0;
  const rawPos = Number.isFinite(positionSec) && positionSec > 0 ? Math.floor(positionSec) : 0;
  const clampedPos = safeDuration > 0 ? Math.min(rawPos, safeDuration) : rawPos;

  return {
    titleId,
    videoId,
    positionSec: clampedPos,
    durationSec: safeDuration,
    state,
  };
}
