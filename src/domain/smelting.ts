import { type Currency, splitFee } from './currency.js';
import { EconError } from './errors.js';
import { ORE_LABELS, type OreCode } from './mining.js';

export const SMELT_BASE_FEE_BPS = 400; // 4% refining fee burned to system:sink_burn

export interface SmeltRecipe {
  readonly oreCode: OreCode;
  readonly oreLabel: string;
  readonly outputCurrency: Currency;
  /** Gross output minted per 1 unit of ore before refining fee. */
  readonly grossPerUnitMinor: bigint;
  /** Shard fuel burned per 1 unit of ore. */
  readonly fuelPerUnitShdMinor: bigint;
}

export const SMELT_RECIPES: Record<OreCode, SmeltRecipe> = {
  ore_copper: {
    oreCode: 'ore_copper',
    oreLabel: ORE_LABELS.ore_copper,
    outputCurrency: 'SHD',
    grossPerUnitMinor: 1_000n, // 10.00 SHD per ore
    fuelPerUnitShdMinor: 100n, // 1.00 SHD fuel
  },
  ore_iron_slag: {
    oreCode: 'ore_iron_slag',
    oreLabel: ORE_LABELS.ore_iron_slag,
    outputCurrency: 'SHD',
    grossPerUnitMinor: 1_800n, // 18.00 SHD per ore
    fuelPerUnitShdMinor: 150n, // 1.50 SHD fuel
  },
  ore_deep_quartz: {
    oreCode: 'ore_deep_quartz',
    oreLabel: ORE_LABELS.ore_deep_quartz,
    outputCurrency: 'SHD',
    grossPerUnitMinor: 3_500n, // 35.00 SHD per ore
    fuelPerUnitShdMinor: 300n, // 3.00 SHD fuel
  },
  ore_oxblood_core: {
    oreCode: 'ore_oxblood_core',
    oreLabel: ORE_LABELS.ore_oxblood_core,
    outputCurrency: 'BLN',
    grossPerUnitMinor: 50_000n, // 0.0500 BLN per core
    fuelPerUnitShdMinor: 1_500n, // 15.00 SHD fuel
  },
};

export interface SmeltOutcome {
  readonly oreCode: OreCode;
  readonly oreLabel: string;
  readonly quantity: bigint;
  readonly outputCurrency: Currency;
  readonly grossOutputMinor: bigint;
  readonly feeMinor: bigint;
  readonly netOutputMinor: bigint;
  readonly fuelCostShdMinor: bigint;
  readonly feeBps: number;
}

export function isOreCode(raw: string): raw is OreCode {
  return Object.prototype.hasOwnProperty.call(SMELT_RECIPES, raw);
}

/**
 * Pure bigint smelting calculation:
 * - Converts `quantity` units of `oreCode` into `SHD` or `BLN`.
 * - Burns `fuelCostShdMinor` in Shards and `feeMinor` in output currency.
 * - Guarantees `netOutputMinor + feeMinor === grossOutputMinor`.
 */
export function computeSmelt(
  oreCode: OreCode,
  quantity: bigint,
  feeBps: number = SMELT_BASE_FEE_BPS,
): SmeltOutcome {
  if (quantity <= 0n) {
    throw new EconError('InvalidAmount', 'Smelt quantity must be a positive integer.');
  }
  const recipe = SMELT_RECIPES[oreCode];
  const grossOutputMinor = recipe.grossPerUnitMinor * quantity;
  const fuelCostShdMinor = recipe.fuelPerUnitShdMinor * quantity;
  const { netMinor, feeMinor } = splitFee(grossOutputMinor, feeBps);

  return {
    oreCode: recipe.oreCode,
    oreLabel: recipe.oreLabel,
    quantity,
    outputCurrency: recipe.outputCurrency,
    grossOutputMinor,
    feeMinor,
    netOutputMinor: netMinor,
    fuelCostShdMinor,
    feeBps,
  };
}
