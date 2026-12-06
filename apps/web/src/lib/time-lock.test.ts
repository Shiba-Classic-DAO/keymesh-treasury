import { describe, it, expect } from 'vitest';
import { DEFAULT_TIME_LOCK_SECONDS, MAX_TIME_LOCK_SECONDS } from '@keymesh/sdk';
import {
  TIME_LOCK_CHOICES,
  DEFAULT_TIME_LOCK_CHOICE_SECONDS,
  executableAt,
  isTimeLocked,
} from './time-lock';

describe('time-lock choices', () => {
  it('keeps every choice an integer within the SDK bounds', () => {
    expect(TIME_LOCK_CHOICES.length).toBeGreaterThan(0);
    for (const choice of TIME_LOCK_CHOICES) {
      expect(Number.isInteger(choice.seconds)).toBe(true);
      expect(choice.seconds).toBeGreaterThanOrEqual(0);
      expect(choice.seconds).toBeLessThanOrEqual(MAX_TIME_LOCK_SECONDS);
    }
  });

  it('offers the SDK default as the preselected choice', () => {
    expect(DEFAULT_TIME_LOCK_CHOICE_SECONDS).toBe(DEFAULT_TIME_LOCK_SECONDS);
    expect(TIME_LOCK_CHOICES.map((c) => c.seconds)).toContain(DEFAULT_TIME_LOCK_CHOICE_SECONDS);
  });
});

describe('executableAt', () => {
  it('adds the lock to the approval time', () => {
    expect(executableAt(1_000, 86_400)).toBe(87_400);
  });
});

describe('isTimeLocked', () => {
  const approvedAt = 1_000;
  const lock = 86_400;
  const executable = approvedAt + lock;

  it('is locked one second before the executable time', () => {
    expect(isTimeLocked(approvedAt, lock, executable - 1)).toBe(true);
  });

  it('is unlocked at the exact executable second', () => {
    expect(isTimeLocked(approvedAt, lock, executable)).toBe(false);
  });

  it('is unlocked when the proposal was never approved on chain', () => {
    expect(isTimeLocked(undefined, lock, executable - 1)).toBe(false);
  });
});
