const MS_PER_DAY = 86_400_000;

/**
 * Implicit watch weight per Design_Doc.md Section 7.8:
 * - COMPLETED = 1.0
 * - watched >= 50% = 0.6
 * - started / < 50% = 0.2
 */
export function computeWatchImplicitScore(
  eventType: 'PLAY_STARTED' | 'COMPLETED' | 'STOPPED',
  positionSeconds: number,
  durationSeconds: number,
): number {
  if (eventType === 'COMPLETED') {
    return 1.0;
  }
  if (durationSeconds > 0 && positionSeconds / durationSeconds >= 0.5) {
    return 0.6;
  }
  return 0.2;
}

export function computeRatingImplicitScore(value: -1 | 0 | 1): number {
  if (value === 1) {
    return 0.5;
  }
  if (value === -1) {
    return -1.0;
  }
  return 0;
}

export function computeListImplicitScore(action: 'ADDED' | 'REMOVED'): number {
  return action === 'ADDED' ? 0.3 : 0;
}

/**
 * Exponential time-decay weight with configurable half-life (default 3 days).
 */
export function computeDecayedWeight(
  rawWeight: number,
  ageMs: number,
  halfLifeDays = 3,
): number {
  if (rawWeight <= 0) {
    return 0;
  }
  const safeAgeMs = Math.max(0, ageMs);
  const halfLifeMs = halfLifeDays * MS_PER_DAY;
  return rawWeight * Math.pow(2, -safeAgeMs / halfLifeMs);
}

/**
 * Formats an ISO timestamp or Date as UTC YYYY-MM-DD for `title_daily_stats.day`.
 */
export function toUtcDayString(isoOrDate: string | Date): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  return date.toISOString().slice(0, 10);
}
