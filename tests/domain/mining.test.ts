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

  it('preserves fractional stamina regeneration progress when mining below MAX_STAMINA', () => {
    const t0 = 1_000_000;
    const FIVE_MIN = 5 * 60_000;
    const ONE_MIN = 60_000;

    // Mine at t0 + 5m when stamina is 80 (not full): 5m remainder must be preserved
    const first = computeMine({
      depth: 1,
      stamina: 80,
      heat: 0,
      lastUpdatedMs: t0,
      nowMs: t0 + FIVE_MIN,
      roll: 10,
    });
    expect(first.newStamina).toBe(70);
    expect(first.nextUpdatedMs).toBe(t0); // 5m remainder preserved!

    // 1 minute later (6m total since t0), player gains +1 stamina before spending 10
    const second = computeMine({
      depth: 1,
      stamina: first.newStamina,
      heat: first.newHeat,
      lastUpdatedMs: first.nextUpdatedMs,
      nowMs: t0 + FIVE_MIN + ONE_MIN,
      roll: 10,
    });
    expect(second.newStamina).toBe(61); // 70 + 1 - 10
  });

  it('still overheats when spamming swings after waiting 5m59s (heat clock independent of stamina remainder)', () => {
    const t0 = 1_000_000;
    // Swing 1 at t0
    const s1 = computeMine({
      depth: 1,
      stamina: 100,
      heat: 0,
      lastUpdatedMs: t0,
      nowMs: t0,
      roll: 10,
    });
    expect(s1.newHeat).toBe(15);

    // Wait 5m59s (359,000 ms) — stamina did not tick yet, heat cooled back to 0
    const t1 = t0 + 359_000;
    let stamina = s1.newStamina;
    let heat = s1.newHeat;
    let staminaTs = s1.nextUpdatedMs;
    let heatTs = s1.nextHeatUpdatedMs;

    const heats: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res = computeMine({
        depth: 1,
        stamina,
        heat,
        lastUpdatedMs: staminaTs,
        heatUpdatedMs: heatTs,
        nowMs: t1 + i,
        roll: 10,
      });
      heats.push(res.newHeat);
      stamina = res.newStamina;
      heat = res.newHeat;
      staminaTs = res.nextUpdatedMs;
      heatTs = res.nextHeatUpdatedMs;
    }
    // Must climb 15 -> 30 -> 45 -> 60 -> 75 -> 90 -> 100, NOT stay stuck at 15!
    expect(heats).toEqual([15, 30, 45, 60, 75, 90, 100]);

    // 8th swing 1 ms later must be blocked by Overheated
    expect(() =>
      computeMine({
        depth: 1,
        stamina,
        heat,
        lastUpdatedMs: staminaTs,
        heatUpdatedMs: heatTs,
        nowMs: t1 + 7,
        roll: 10,
      }),
    ).toThrowError(expect.objectContaining({ code: 'Overheated' }));
  });
});
