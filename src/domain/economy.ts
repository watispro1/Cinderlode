import { EconError } from './errors.js';

export const DAILY_BASE_MINOR = 10_000n; // 100.00 SHD
export const DAILY_STREAK_STEP_BPS = 500n; // +5% per consecutive day
export const DAILY_STREAK_CAP_BPS = 5_000n; // +50% cap (reached on day 11)
export const DAILY_COOLDOWN_MS = 86_400_000; // 24 hours rolling cooldown
export const DAILY_STREAK_WINDOW_MS = 172_800_000; // 48 hours from last claim to preserve streak
export const TRANSFER_FEE_BPS = 100; // 1% transfer fee burned to system:sink_burn
export const TRANSFER_MIN_FEE_MINOR = 1n; // minimum 0.01 SHD (1 fleck) or 1 micro-bar BLN
export const MAX_VAULT_TIER = 20;

const MANAGE_SERVER_BIT = 0x20n; // Discord Manage Guild permission (least-privilege)

export interface DailyOutcome {
  readonly newStreak: number;
  readonly rewardMinor: bigint;
  readonly bonusBps: number;
  readonly nextClaimAtMs: number;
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

function formatRemainingCooldown(remainingMs: number): string {
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return `${hours}h ${minutes}m`;
}

/**
 * Computes `/daily` reward using exact bigint arithmetic with a rolling 24-hour cooldown:
 * - Requires at least 24 hours (`DAILY_COOLDOWN_MS`) since `lastDailyAtMs` (also rejects clock regression).
 * - Preserves and increments streak if claimed within 48 hours (`DAILY_STREAK_WINDOW_MS`); otherwise resets to 1.
 * - Base 100.00 SHD + 5% per consecutive streak day after day 1, capped at +50% on day 11+.
 */
export function computeDaily(
  lastDailyAtMs: number | null,
  nowMs: number,
  prevStreak: number,
): DailyOutcome {
  let newStreak = 1;
  if (lastDailyAtMs !== null) {
    const elapsedMs = nowMs - lastDailyAtMs;
    if (elapsedMs < DAILY_COOLDOWN_MS) {
      const remainingMs = DAILY_COOLDOWN_MS - Math.max(0, elapsedMs);
      throw new EconError(
        'AlreadyClaimedToday',
        `Daily stipend is on cooldown. Try again in ${formatRemainingCooldown(remainingMs)}.`,
      );
    }
    newStreak = elapsedMs <= DAILY_STREAK_WINDOW_MS ? Math.max(1, prevStreak + 1) : 1;
  }
  const rawBonusBps = BigInt(newStreak - 1) * DAILY_STREAK_STEP_BPS;
  const bonusBpsBig = rawBonusBps > DAILY_STREAK_CAP_BPS ? DAILY_STREAK_CAP_BPS : rawBonusBps;
  const rewardMinor = DAILY_BASE_MINOR + (DAILY_BASE_MINOR * bonusBpsBig) / 10_000n;
  return {
    newStreak,
    rewardMinor,
    bonusBps: Number(bonusBpsBig),
    nextClaimAtMs: nowMs + DAILY_COOLDOWN_MS,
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
