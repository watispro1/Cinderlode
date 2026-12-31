import type { Currency } from './currency.js';
import { EconError } from './errors.js';

export type AccountKind =
  | 'wallet'
  | 'bank'
  | 'escrow'
  | 'syndicate'
  | 'system_mint'
  | 'system_sink'
  | 'system_pool';

export interface LedgerLeg {
  readonly accountId: string;
  readonly currency: Currency;
  readonly amountMinor: bigint;
  readonly reasonCode: string;
}

export function allowsNegativeBalance(kind: AccountKind): boolean {
  return kind === 'system_mint';
}

/**
 * Enforces double-entry conservation of supply:
 * - At least 2 legs per transaction
 * - Every leg has `amountMinor !== 0n`
 * - `SUM(amountMinor) === 0n` for each currency (`SHD`, `BLN`)
 */
export function validateLegs(legs: readonly LedgerLeg[]): void {
  if (legs.length < 2) {
    throw new EconError('EmptyBatch', 'A ledger transaction requires at least 2 legs.');
  }
  let shdSum = 0n;
  let blnSum = 0n;
  for (const leg of legs) {
    if (leg.amountMinor === 0n) {
      throw new EconError('ZeroAmount', 'Ledger legs cannot have a zero amount.');
    }
    if (leg.currency === 'SHD') {
      shdSum += leg.amountMinor;
    } else {
      blnSum += leg.amountMinor;
    }
  }
  if (shdSum !== 0n) {
    throw new EconError('UnbalancedBatch', `Unbalanced SHD batch (drift=${shdSum.toString()}).`);
  }
  if (blnSum !== 0n) {
    throw new EconError('UnbalancedBatch', `Unbalanced BLN batch (drift=${blnSum.toString()}).`);
  }
}
