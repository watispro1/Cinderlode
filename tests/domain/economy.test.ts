import { describe, expect, it } from 'vitest';
import {
  computeDaily,
  hasManageServerPerm,
  isNextUtcDay,
  utcDayYYYYMMDD,
  vaultCapacity,
  vaultUpgradeCost,
} from '../../src/domain/economy.js';
import { EconError } from '../../src/domain/errors.js';

describe('economy rules (daily, vault, permissions)', () => {
  it('computes UTC YYYYMMDD and consecutive day rollovers including leap years', () => {
    expect(utcDayYYYYMMDD(0)).toBe(19700101);
    expect(utcDayYYYYMMDD(Date.UTC(2026, 11, 30, 18, 0, 0))).toBe(20261230);
    expect(isNextUtcDay(20261230, 20261231)).toBe(true);
    expect(isNextUtcDay(20261231, 20270101)).toBe(true);
    expect(isNextUtcDay(20240228, 20240229)).toBe(true);
    expect(isNextUtcDay(20240229, 20240301)).toBe(true);
    expect(isNextUtcDay(20261229, 20261231)).toBe(false);
  });

  it('enforces rolling 24-hour cooldown, 48-hour streak window, and +50% cap on day 11', () => {
    const t0 = Date.UTC(2026, 11, 30, 23, 55, 0); // 23:55 UTC
    const H24 = 86_400_000;
    const H48 = 172_800_000;

    const day1 = computeDaily(null, t0, 0);
    expect(day1.newStreak).toBe(1);
    expect(day1.rewardMinor).toBe(10_000n); // 100.00 SHD
    expect(day1.nextClaimAtMs).toBe(t0 + H24);

    // Midnight crossing 10 minutes later (00:05 UTC next day) MUST be rejected
    expect(() => computeDaily(t0, t0 + 10 * 60_000, 1)).toThrowError(
      expect.objectContaining({ code: 'AlreadyClaimedToday' }),
    );

    // 1 ms before 24h MUST be rejected
    expect(() => computeDaily(t0, t0 + H24 - 1, 1)).toThrowError(EconError);

    // Clock regression (nowMs < lastDailyAtMs) MUST be rejected
    expect(() => computeDaily(t0, t0 - 5_000, 1)).toThrowError(EconError);

    // Exactly 24h later succeeds and increments streak
    const day2 = computeDaily(t0, t0 + H24, 1);
    expect(day2.newStreak).toBe(2);
    expect(day2.rewardMinor).toBe(10_500n); // +5%

    // Claiming at exactly 48h preserves streak
    const day10 = computeDaily(t0, t0 + H48, 9);
    expect(day10.newStreak).toBe(10);
    expect(day10.rewardMinor).toBe(14_500n); // (10-1)*5% = +45%

    // Day 11 reaches the +50% cap
    const day11 = computeDaily(t0, t0 + H24, 10);
    expect(day11.newStreak).toBe(11);
    expect(day11.rewardMinor).toBe(15_000n); // +50% cap

    const day25 = computeDaily(t0, t0 + H24, 24);
    expect(day25.rewardMinor).toBe(15_000n); // still capped at +50%

    // 1 ms past 48h window resets streak to 1
    const reset = computeDaily(t0, t0 + H48 + 1, 8);
    expect(reset.newStreak).toBe(1);
    expect(reset.rewardMinor).toBe(10_000n);
  });

  it('computes progressive quadratic vault capacity and upgrade costs', () => {
    expect(vaultCapacity(1)).toBe(50_000n);
    expect(vaultCapacity(2)).toBe(200_000n);
    expect(vaultUpgradeCost(2)).toBe(100_000n); // 25_000 * 2 * 2
    expect(vaultUpgradeCost(3)).toBe(225_000n);
    expect(() => vaultUpgradeCost(1)).toThrowError(EconError);
    expect(() => vaultUpgradeCost(21)).toThrowError(EconError);
  });

  it('enforces Manage Server (0x20) without requiring Administrator (0x8)', () => {
    expect(hasManageServerPerm('32')).toBe(true);
    expect(hasManageServerPerm('48')).toBe(true);
    expect(hasManageServerPerm('8')).toBe(false); // Administrator bit alone does NOT satisfy least-privilege check
    expect(hasManageServerPerm('0')).toBe(false);
    expect(hasManageServerPerm(undefined)).toBe(false);
    expect(hasManageServerPerm('not-a-number')).toBe(false);
    expect(hasManageServerPerm('-32')).toBe(false);
  });
});
