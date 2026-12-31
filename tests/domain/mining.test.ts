import { describe, expect, it } from 'vitest';
import { EconError } from '../../src/domain/errors.js';
import {
  MAX_STAMINA,
  STAMINA_REGEN_MS,
  computeMine,
  effectiveHeat,
  effectiveStamina,
} from '../../src/domain/mining.js';

describe('mining domain mechanics', () => {
  it('regenerates 1 stamina per 6 minutes capped at 100 and cools heat over time', () => {
    expect(effectiveStamina(50, 0, 10 * STAMINA_REGEN_MS)).toBe(60);
    expect(effectiveStamina(95, 0, 20 * STAMINA_REGEN_MS)).toBe(MAX_STAMINA);
    expect(effectiveHeat(80, 0, 10 * 60_000)).toBe(30); // cools 5 heat/min
    expect(effectiveHeat(10, 0, 10 * 60_000)).toBe(0);
  });

  it('mines ore and shards while consuming stamina and building heat', () => {
    const out = computeMine({
      depth: 1,
      stamina: 100,
      heat: 0,
      lastUpdatedMs: 0,
      nowMs: 0,
      roll: 0, // deterministic roll 0..99
    });
    expect(out.newStamina).toBe(90); // depth 1 costs 10 stamina
    expect(out.newHeat).toBe(15); // depth 1 adds 15 heat
    expect(out.oreCode).toBe('ore_copper');
    expect(out.oreQty).toBeGreaterThanOrEqual(1n);
    expect(out.shardYieldMinor).toBeGreaterThan(0n);
  });

  it('blocks mining when heat exceeds 90% (overheat lockout) or stamina is insufficient', () => {
    expect(() =>
      computeMine({
        depth: 1,
        stamina: 100,
        heat: 91,
        lastUpdatedMs: 0,
        nowMs: 0,
        roll: 50,
      }),
    ).toThrowError(EconError);

    expect(() =>
      computeMine({
        depth: 3,
        stamina: 10,
        heat: 0,
        lastUpdatedMs: 0,
        nowMs: 0,
        roll: 50,
      }),
    ).toThrowError(EconError);

    expect(() =>
      computeMine({
        depth: 4,
        stamina: 100,
        heat: 0,
        lastUpdatedMs: 0,
        nowMs: 0,
        roll: 50,
      }),
    ).toThrowError(EconError);
  });
});
