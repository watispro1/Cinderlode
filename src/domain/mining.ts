import { EconError } from './errors.js';

export const MAX_STAMINA = 100;
export const MAX_HEAT = 100;
export const OVERHEAT_THRESHOLD = 90;
export const STAMINA_REGEN_MS = 6 * 60 * 1_000; // 1 stamina per 6 minutes (context.md §2.2)
export const HEAT_COOL_PER_MIN = 5; // 5% heat cooled per minute

export type OreCode =
  | 'ore_copper'
  | 'ore_iron_slag'
  | 'ore_deep_quartz'
  | 'ore_oxblood_core';

export interface MineInput {
  readonly depth: number;
  readonly stamina: number;
  readonly heat: number;
  readonly lastUpdatedMs: number;
  readonly nowMs: number;
  /** Deterministic roll in 0..99 */
  readonly roll: number;
}

export interface MineOutcome {
  readonly depth: number;
  readonly oreCode: OreCode;
  readonly oreLabel: string;
  readonly oreQty: bigint;
  readonly shardYieldMinor: bigint;
  readonly newStamina: number;
  readonly newHeat: number;
  readonly overheatedAfter: boolean;
}

export function effectiveStamina(stamina: number, lastUpdatedMs: number, nowMs: number): number {
  const elapsed = Math.max(0, nowMs - lastUpdatedMs);
  const gained = Math.floor(elapsed / STAMINA_REGEN_MS);
  return Math.min(MAX_STAMINA, Math.max(0, stamina) + gained);
}

export function effectiveHeat(heat: number, lastUpdatedMs: number, nowMs: number): number {
  const elapsed = Math.max(0, nowMs - lastUpdatedMs);
  const cooled = Math.floor(elapsed / 60_000) * HEAT_COOL_PER_MIN;
  return Math.max(0, Math.min(MAX_HEAT, heat) - cooled);
}

interface DepthConfig {
  readonly staminaCost: number;
  readonly heatGain: number;
  readonly baseShardsMinor: bigint;
}

const DEPTH_TABLE: Record<number, DepthConfig> = {
  1: { staminaCost: 10, heatGain: 15, baseShardsMinor: 1_500n },
  2: { staminaCost: 18, heatGain: 24, baseShardsMinor: 3_000n },
  3: { staminaCost: 28, heatGain: 34, baseShardsMinor: 5_200n },
};

function selectOre(depth: number, roll: number): { code: OreCode; label: string; qty: bigint; bonusMinor: bigint } {
  const r = Math.max(0, Math.min(99, Math.trunc(roll)));
  if (depth === 1) {
    if (r < 70) return { code: 'ore_copper', label: 'Copper Ore', qty: 2n, bonusMinor: 250n };
    if (r < 95) return { code: 'ore_iron_slag', label: 'Iron Slag', qty: 2n, bonusMinor: 400n };
    return { code: 'ore_deep_quartz', label: 'Deep Quartz', qty: 1n, bonusMinor: 900n };
  }
  if (depth === 2) {
    if (r < 35) return { code: 'ore_copper', label: 'Copper Ore', qty: 3n, bonusMinor: 500n };
    if (r < 75) return { code: 'ore_iron_slag', label: 'Iron Slag', qty: 2n, bonusMinor: 800n };
    if (r < 95) return { code: 'ore_deep_quartz', label: 'Deep Quartz', qty: 2n, bonusMinor: 1_500n };
    return { code: 'ore_oxblood_core', label: 'Oxblood Core', qty: 1n, bonusMinor: 2_800n };
  }
  // depth === 3
  if (r < 20) return { code: 'ore_iron_slag', label: 'Iron Slag', qty: 3n, bonusMinor: 1_000n };
  if (r < 70) return { code: 'ore_deep_quartz', label: 'Deep Quartz', qty: 2n, bonusMinor: 2_200n };
  return { code: 'ore_oxblood_core', label: 'Oxblood Core', qty: 1n, bonusMinor: 4_200n };
}

/**
 * Pure mining transition: applies stamina regen & heat cooling, enforces overheat (>90%)
 * and stamina cost, and deterministically computes ore + Shard yield.
 */
export function computeMine(input: MineInput): MineOutcome {
  const cfg = DEPTH_TABLE[input.depth];
  if (!cfg) {
    throw new EconError('InvalidInput', 'Mine depth must be 1, 2, or 3.');
  }
  const curStamina = effectiveStamina(input.stamina, input.lastUpdatedMs, input.nowMs);
  const curHeat = effectiveHeat(input.heat, input.lastUpdatedMs, input.nowMs);

  if (curHeat > OVERHEAT_THRESHOLD) {
    throw new EconError(
      'Overheated',
      `Pickaxe overheated (${curHeat}%). Let it cool to ${OVERHEAT_THRESHOLD}% or below.`,
    );
  }
  if (curStamina < cfg.staminaCost) {
    throw new EconError(
      'InsufficientStamina',
      `Need ${cfg.staminaCost} Vein Stamina for depth ${input.depth} (have ${curStamina}).`,
    );
  }

  const pick = selectOre(input.depth, input.roll);
  const newStamina = curStamina - cfg.staminaCost;
  const newHeat = Math.min(MAX_HEAT, curHeat + cfg.heatGain);

  return {
    depth: input.depth,
    oreCode: pick.code,
    oreLabel: pick.label,
    oreQty: pick.qty,
    shardYieldMinor: cfg.baseShardsMinor + pick.bonusMinor,
    newStamina,
    newHeat,
    overheatedAfter: newHeat > OVERHEAT_THRESHOLD,
  };
}
