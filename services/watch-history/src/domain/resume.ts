/**
 * Computes playback resume offset per Design_Doc.md Section 7.7:
 * - Completed videos restart at `0`
 * - Plays shorter than `15s` restart at `0`
 * - Otherwise rewinds `5s` (`positionSec - 5`) to restore viewer context
 */
export function computeResumePosition(positionSec: number, completed: boolean): number {
  if (completed || !Number.isFinite(positionSec) || positionSec < 15) {
    return 0;
  }
  return Math.max(0, Math.floor(positionSec) - 5);
}
