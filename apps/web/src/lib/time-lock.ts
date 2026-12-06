// Pure time-lock helpers for the setup and dashboard screens. No React, no runtime imports.
// The SDK defaults are asserted in time-lock.test.ts, not imported here.

/** Choices offered when a treasury is created. Each value is in seconds. */
export const TIME_LOCK_CHOICES: readonly { label: string; seconds: number }[] = [
  { label: 'None', seconds: 0 },
  { label: '1 hour', seconds: 3_600 },
  { label: '24 hours', seconds: 86_400 },
  { label: '7 days', seconds: 604_800 },
];

/** Preselected choice on the setup screen. Equals the SDK default. */
export const DEFAULT_TIME_LOCK_CHOICE_SECONDS = 86_400;

/** Unix seconds at which an approved proposal becomes executable. */
export function executableAt(approvedAt: number, timeLockSeconds: number): number {
  return approvedAt + timeLockSeconds;
}

/**
 * True while `nowSeconds` is before the executable time. A proposal that was
 * never approved on chain (`approvedAt` undefined) is not locked.
 */
export function isTimeLocked(
  approvedAt: number | undefined,
  timeLockSeconds: number,
  nowSeconds: number,
): boolean {
  if (approvedAt === undefined) return false;
  return nowSeconds < executableAt(approvedAt, timeLockSeconds);
}
