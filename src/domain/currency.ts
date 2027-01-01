import { EconError } from './errors.js';

export type Currency = 'SHD' | 'BLN';

export interface FeeSplit {
  readonly netMinor: bigint;
  readonly feeMinor: bigint;
}

const BPS_DENOM = 10_000n;

/**
 * Exact integer basis-point fee split using bigint arithmetic (zero floats).
 * Computes `feeMinor = floor((amountMinor * feeBps) / 10_000)`.
 * When `feeBps > 0` and `minFeeMinor > 0n`, enforces a floor of `minFeeMinor`
 * and requires `amountMinor > feeMinor` so the recipient always receives at least 1 minor unit.
 */
export function splitFee(
  amountMinor: bigint,
  feeBps: number,
  minFeeMinor: bigint = 0n,
): FeeSplit {
  if (amountMinor < 0n) {
    throw new EconError('NegativeAmount', 'Amount cannot be negative.');
  }
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000) {
    throw new EconError('FeeExceedsAmount', 'Fee basis points must be an integer in 0..10000.');
  }
  if (minFeeMinor < 0n) {
    throw new EconError('NegativeAmount', 'Minimum fee cannot be negative.');
  }
  if (feeBps === 0 || amountMinor === 0n) {
    return { netMinor: amountMinor, feeMinor: 0n };
  }
  const rawFee = (amountMinor * BigInt(feeBps)) / BPS_DENOM;
  const feeMinor = rawFee < minFeeMinor ? minFeeMinor : rawFee;
  if (minFeeMinor > 0n && amountMinor > 0n && feeMinor >= amountMinor) {
    throw new EconError(
      'FeeExceedsAmount',
      `Transfer amount must exceed the minimum fee (${minFeeMinor.toString()} minor units).`,
    );
  }
  return {
    netMinor: amountMinor - feeMinor,
    feeMinor,
  };
}

/**
 * Formats integer minor units without floating-point arithmetic.
 * - SHD: 1 SHD = 100 flecks (2 decimals, e.g. `12.50 SHD`)
 * - BLN: 1 BLN = 1,000,000 micro-bars (4 display decimals, e.g. `1.0000 BLN`)
 */
export function formatMinor(currency: Currency, minor: bigint): string {
  const negative = minor < 0n;
  const mag = negative ? -minor : minor;

  if (currency === 'SHD') {
    const whole = mag / 100n;
    const frac = (mag % 100n).toString().padStart(2, '0');
    const sign = negative && mag > 0n ? '-' : '';
    return `${sign}${whole.toString()}.${frac} SHD`;
  }

  // BLN: 1,000,000 micro-bars, 4 display decimal places (avoid "-0.0000 BLN")
  const whole = mag / 1_000_000n;
  const frac4 = (mag % 1_000_000n) / 100n;
  const sign = negative && (whole > 0n || frac4 > 0n) ? '-' : '';
  return `${sign}${whole.toString()}.${frac4.toString().padStart(4, '0')} BLN`;
}

const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

/**
 * Parses a positive decimal string into exact bigint minor units for `currency`.
 * Rejects negative numbers, zero, scientific notation, and excess fractional precision.
 */
export function parseAmountToMinor(raw: string, currency: Currency): bigint {
  const trimmed = raw.trim();
  const match = DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new EconError('InvalidAmount', `Invalid ${currency} amount: "${raw}".`);
  }
  const wholeStr = match[1]!;
  const fracStr = match[2] ?? '';
  const maxDecimals = currency === 'SHD' ? 2 : 6;
  if (fracStr.length > maxDecimals) {
    throw new EconError(
      'InvalidAmount',
      `${currency} supports at most ${maxDecimals} decimal places.`,
    );
  }
  const scale = 10n ** BigInt(maxDecimals);
  const fracPadded = fracStr.padEnd(maxDecimals, '0');
  const minor = BigInt(wholeStr) * scale + (fracPadded.length > 0 ? BigInt(fracPadded) : 0n);
  if (minor <= 0n) {
    throw new EconError('ZeroAmount', 'Amount must be greater than zero.');
  }
  return minor;
}
