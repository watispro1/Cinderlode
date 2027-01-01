import { describe, expect, it } from 'vitest';
import {
  formatMinor,
  parseAmountToMinor,
  splitFee,
} from '../../src/domain/currency.js';
import { EconError } from '../../src/domain/errors.js';
import { validateLegs } from '../../src/domain/ledger.js';

describe('currency bigint math', () => {
  it('computes exact floor basis-point fees and optional minimum fee floor', () => {
    expect(splitFee(10_000n, 250)).toEqual({ netMinor: 9_750n, feeMinor: 250n });
    expect(splitFee(101n, 50)).toEqual({ netMinor: 101n, feeMinor: 0n });
    expect(splitFee(5_000n, 0)).toEqual({ netMinor: 5_000n, feeMinor: 0n });
    expect(splitFee(5_000n, 10_000)).toEqual({ netMinor: 0n, feeMinor: 5_000n });

    // 1% fee with 1 minor-unit minimum floor
    expect(splitFee(1_000n, 100, 1n)).toEqual({ netMinor: 990n, feeMinor: 10n });
    expect(splitFee(50n, 100, 1n)).toEqual({ netMinor: 49n, feeMinor: 1n });
    expect(splitFee(2n, 100, 1n)).toEqual({ netMinor: 1n, feeMinor: 1n });
    expect(splitFee(0n, 100, 1n)).toEqual({ netMinor: 0n, feeMinor: 0n });
    expect(() => splitFee(1n, 100, 1n)).toThrowError(
      expect.objectContaining({ code: 'FeeExceedsAmount' }),
    );
  });

  it('handles i64.MAX and values > Number.MAX_SAFE_INTEGER with zero precision loss', () => {
    const maxI64 = (1n << 63n) - 1n;
    const split = splitFee(maxI64, 9_999);
    expect(split.feeMinor).toBe((maxI64 * 9_999n) / 10_000n);
    expect(split.netMinor + split.feeMinor).toBe(maxI64);
    expect(split.feeMinor).toBeGreaterThanOrEqual(0n);
    expect(split.netMinor).toBeGreaterThanOrEqual(0n);
  });

  it('rejects negative amounts and invalid fee bps', () => {
    expect(() => splitFee(-1n, 100)).toThrowError(EconError);
    expect(() => splitFee(1_000n, 10_001)).toThrowError(EconError);
    expect(() => splitFee(1_000n, -1)).toThrowError(EconError);
    expect(() => splitFee(1_000n, 1.5)).toThrowError(EconError);
  });

  it('formats SHD and BLN minor units cleanly without floats', () => {
    expect(formatMinor('SHD', 0n)).toBe('0.00 SHD');
    expect(formatMinor('SHD', 5n)).toBe('0.05 SHD');
    expect(formatMinor('SHD', 1_250n)).toBe('12.50 SHD');
    expect(formatMinor('SHD', -1_250n)).toBe('-12.50 SHD');
    expect(formatMinor('BLN', 0n)).toBe('0.0000 BLN');
    expect(formatMinor('BLN', 1_000_000n)).toBe('1.0000 BLN');
    expect(formatMinor('BLN', 1_234_567n)).toBe('1.2345 BLN');
    expect(formatMinor('BLN', -50n)).toBe('0.0000 BLN');
  });

  it('parses decimal currency strings into exact bigint minor units', () => {
    expect(parseAmountToMinor('12.50', 'SHD')).toBe(1_250n);
    expect(parseAmountToMinor('12.5', 'SHD')).toBe(1_250n);
    expect(parseAmountToMinor('100', 'SHD')).toBe(10_000n);
    expect(parseAmountToMinor('1.25', 'BLN')).toBe(1_250_000n);
    expect(parseAmountToMinor('0.000001', 'BLN')).toBe(1n);

    expect(() => parseAmountToMinor('0', 'SHD')).toThrowError(EconError);
    expect(() => parseAmountToMinor('-5', 'SHD')).toThrowError(EconError);
    expect(() => parseAmountToMinor('1.234', 'SHD')).toThrowError(EconError);
    expect(() => parseAmountToMinor('NaN', 'SHD')).toThrowError(EconError);
    expect(() => parseAmountToMinor('', 'SHD')).toThrowError(EconError);
  });
});

describe('double-entry ledger validation', () => {
  it('accepts balanced batches and rejects empty, zero, or unbalanced batches', () => {
    expect(() =>
      validateLegs([
        { accountId: 'g:1:u:a:wallet', currency: 'SHD', amountMinor: -1_000n, reasonCode: 'transfer_out' },
        { accountId: 'g:1:u:b:wallet', currency: 'SHD', amountMinor: 975n, reasonCode: 'transfer_in' },
        { accountId: 'g:1:system:sink_burn', currency: 'SHD', amountMinor: 25n, reasonCode: 'transfer_fee' },
      ]),
    ).not.toThrow();

    expect(() =>
      validateLegs([
        { accountId: 'g:1:u:a:wallet', currency: 'SHD', amountMinor: 100n, reasonCode: 'mint' },
      ]),
    ).toThrowError(EconError);

    expect(() =>
      validateLegs([
        { accountId: 'g:1:u:a:wallet', currency: 'SHD', amountMinor: 0n, reasonCode: 'a' },
        { accountId: 'g:1:u:b:wallet', currency: 'SHD', amountMinor: 0n, reasonCode: 'b' },
      ]),
    ).toThrowError(EconError);

    expect(() =>
      validateLegs([
        { accountId: 'g:1:u:a:wallet', currency: 'SHD', amountMinor: -1_000n, reasonCode: 'a' },
        { accountId: 'g:1:u:b:wallet', currency: 'SHD', amountMinor: 999n, reasonCode: 'b' },
      ]),
    ).toThrowError(EconError);
  });
});
