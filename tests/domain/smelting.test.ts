import { describe, expect, it } from 'vitest';
import { EconError } from '../../src/domain/errors.js';
import { SMELT_BASE_FEE_BPS, computeSmelt, isOreCode } from '../../src/domain/smelting.js';

describe('smelting domain math', () => {
  it('computes exact bigint SHD and BLN smelting outputs with 4% refining fee and fuel burn', () => {
    const copper = computeSmelt('ore_copper', 3n);
    expect(copper.outputCurrency).toBe('SHD');
    expect(copper.grossOutputMinor).toBe(3_000n); // 30.00 SHD
    expect(copper.feeMinor).toBe(120n); // 4% = 1.20 SHD
    expect(copper.netOutputMinor).toBe(2_880n); // 28.80 SHD
    expect(copper.netOutputMinor + copper.feeMinor).toBe(copper.grossOutputMinor);
    expect(copper.fuelCostShdMinor).toBe(300n); // 3.00 SHD fuel
    expect(copper.feeBps).toBe(SMELT_BASE_FEE_BPS);

    // Oxblood Core smelts into scarce BLN while burning SHD fuel
    const oxblood = computeSmelt('ore_oxblood_core', 2n);
    expect(oxblood.outputCurrency).toBe('BLN');
    expect(oxblood.grossOutputMinor).toBe(100_000n); // 0.1000 BLN
    expect(oxblood.feeMinor).toBe(4_000n); // 4%
    expect(oxblood.netOutputMinor).toBe(96_000n);
    expect(oxblood.netOutputMinor + oxblood.feeMinor).toBe(oxblood.grossOutputMinor);
    expect(oxblood.fuelCostShdMinor).toBe(3_000n); // 30.00 SHD fuel
  });

  it('rejects non-positive quantities and validates ore codes', () => {
    expect(() => computeSmelt('ore_copper', 0n)).toThrowError(EconError);
    expect(() => computeSmelt('ore_copper', -5n)).toThrowError(EconError);
    expect(isOreCode('ore_copper')).toBe(true);
    expect(isOreCode('ore_oxblood_core')).toBe(true);
    expect(isOreCode('gold_bar')).toBe(false);
  });
});
