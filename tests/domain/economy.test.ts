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

  it('computes daily streak rewards (+5%/day capped at +50% on day 10) and rejects same-day claim', () => {
    const day1 = computeDaily(null, 20261230, 0);
    expect(day1.newStreak).toBe(1);
    expect(day1.rewardMinor).toBe(10_000n); // 100.00 SHD

    const day2 = computeDaily(20261230, 20261231, 1);
    expect(day2.newStreak).toBe(2);
    expect(day2.rewardMinor).toBe(10_500n); // +5%

    const day10 = computeDaily(20261230, 20261231, 9);
    expect(day10.newStreak).toBe(10);
    expect(day10.rewardMinor).toBe(14_500n); // (10-1)*5% = +45%

    const day11 = computeDaily(20261230, 20261231, 10);
    expect(day11.newStreak).toBe(11);
    expect(day11.rewardMinor).toBe(15_000n); // capped at +50%

    const day25 = computeDaily(20261230, 20261231, 24);
    expect(day25.rewardMinor).toBe(15_000n); // still capped at +50%

    // Skipped day resets streak to 1
    const reset = computeDaily(20261228, 20261230, 8);
    expect(reset.newStreak).toBe(1);
    expect(reset.rewardMinor).toBe(10_000n);

    // Same day rejected
    expect(() => computeDaily(20261230, 20261230, 1)).toThrowError(EconError);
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
