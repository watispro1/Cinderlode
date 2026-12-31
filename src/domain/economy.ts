import { EconError } from './errors.js';

export const DAILY_BASE_MINOR = 10_000n; // 100.00 SHD
export const DAILY_STREAK_STEP_BPS = 500n; // +5% per consecutive day
export const DAILY_STREAK_CAP_BPS = 5_000n; // +50% cap
export const MAX_VAULT_TIER = 20;

const MANAGE_SERVER_BIT = 0x20n; // Discord Manage Guild permission (least-privilege)

export interface DailyOutcome {
  readonly newStreak: number;
  readonly rewardMinor: bigint;
  readonly bonusBps: number;
}

export function utcDayYYYYMMDD(tsMs: number): number {
  const d = new Date(tsMs);
  return d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

export function isNextUtcDay(prevYYYYMMDD: number, currYYYYMMDD: number): boolean {
  const year = Math.floor(prevYYYYMMDD / 10_000);
  const month = Math.floor((prevYYYYMMDD % 10_000) / 100);
  const day = prevYYYYMMDD % 100;
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const expected =
    next.getUTCFullYear() * 10_000 + (next.getUTCMonth() + 1) * 100 + next.getUTCDate();
  return currYYYYMMDD === expected;
}

/**
 * Computes `/daily` reward using exact bigint arithmetic:
 * base 100.00 SHD + 5% per consecutive streak day, capped at +50% (day 11+).
 */
export function computeDaily(
  prevDay: number | null,
  todayDay: number,
  prevStreak: number,
): DailyOutcome {
  if (prevDay !== null && prevDay === todayDay) {
    throw new EconError('AlreadyClaimedToday', 'Daily stipend already claimed for today (UTC).');
  }
  const newStreak =
    prevDay !== null && isNextUtcDay(prevDay, todayDay) ? Math.max(1, prevStreak + 1) : 1;
  const rawBonusBps = BigInt(newStreak - 1) * DAILY_STREAK_STEP_BPS;
  const bonusBpsBig = rawBonusBps > DAILY_STREAK_CAP_BPS ? DAILY_STREAK_CAP_BPS : rawBonusBps;
  const rewardMinor = DAILY_BASE_MINOR + (DAILY_BASE_MINOR * bonusBpsBig) / 10_000n;
  return {
    newStreak,
    rewardMinor,
    bonusBps: Number(bonusBpsBig),
  };
}

/**
 * Progressive quadratic bank vault capacity (`50_000 * t * t` flecks).
 * Tier 1 = 500.00 SHD, Tier 2 = 2,000.00 SHD, Tier 3 = 4,500.00 SHD.
 */
export function vaultCapacity(tier: number): bigint {
  const t = BigInt(Math.max(1, Math.trunc(tier)));
  return 50_000n * t * t;
}

/**
 * Progressive quadratic bank vault upgrade cost (`25_000 * t * t` flecks per context.md §2.3 #1).
 */
export function vaultUpgradeCost(nextTier: number): bigint {
  if (!Number.isInteger(nextTier) || nextTier < 2 || nextTier > MAX_VAULT_TIER) {
    throw new EconError('InvalidInput', `Vault tier must be between 2 and ${MAX_VAULT_TIER}.`);
  }
  const t = BigInt(nextTier);
  return 25_000n * t * t;
}

/**
 * Checks Discord's `Manage Server` permission bit (`0x20`) without requiring `Administrator` (`0x8`).
 */
export function hasManageServerPerm(permsDecimal: string | undefined): boolean {
  if (!permsDecimal || !/^\d+$/.test(permsDecimal)) {
    return false;
  }
  const bits = BigInt(permsDecimal);
  return (bits & MANAGE_SERVER_BIT) === MANAGE_SERVER_BIT;
}
