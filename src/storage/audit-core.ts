import type Database from 'better-sqlite3';
import type { Currency } from '../domain/currency.js';
import { type AccountKind, allowsNegativeBalance } from '../domain/ledger.js';

export interface CurrencyAuditReport {
  readonly currency: Currency;
  readonly accountBalanceDrift: bigint;
  readonly ledgerDrift: bigint;
  readonly unbalancedTransactions: number;
  readonly accountLedgerMismatches: number;
  readonly negativeNonMintAccounts: number;
  readonly invalidLedgerReferences: number;
  readonly healthy: boolean;
}

export interface GuildAuditReport {
  readonly guildId: string;
  readonly shd: CurrencyAuditReport;
  readonly bln: CurrencyAuditReport;
  readonly healthy: boolean;
}

/**
 * Independently verifies account balances, historical ledger entries, per-transaction zero-sum,
 * account-to-ledger reconciliation, non-mint non-negativity, and ledger account references
 * inside a single consistent SQLite read snapshot.
 *
 * Shared by both `SqliteLedgerStore` (main thread / `:memory:`) and `audit-worker.ts`
 * (off-thread read-only connection for production file databases).
 */
export function runCurrencyAuditOnDb(
  db: Database.Database,
  guildId: string,
  currency: Currency,
): CurrencyAuditReport {
  const run = db.transaction((): CurrencyAuditReport => {
    let accountBalanceDrift = 0n;
    let negativeNonMintAccounts = 0;
    const accountBalances = new Map<string, bigint>();

    const acctStmt = db.prepare(
      `SELECT account_id, account_kind, balance_minor
       FROM accounts
       WHERE guild_id = ? AND currency_code = ?`,
    );
    for (const row of acctStmt.iterate(guildId, currency) as IterableIterator<{
      account_id: string;
      account_kind: AccountKind;
      balance_minor: bigint;
    }>) {
      accountBalanceDrift += row.balance_minor;
      accountBalances.set(row.account_id, row.balance_minor);
      if (!allowsNegativeBalance(row.account_kind) && row.balance_minor < 0n) {
        negativeNonMintAccounts += 1;
      }
    }

    let ledgerDrift = 0n;
    let invalidLedgerReferences = 0;
    const txSums = new Map<string, bigint>();
    const ledgerByAccount = new Map<string, bigint>();

    const ledgerStmt = db.prepare(
      `SELECT le.tx_id, le.account_id, le.amount_minor,
              a.guild_id AS acct_guild_id, a.currency_code AS acct_currency
       FROM ledger_entries le
       LEFT JOIN accounts a ON a.account_id = le.account_id
       WHERE le.guild_id = ? AND le.currency_code = ?`,
    );
    for (const row of ledgerStmt.iterate(guildId, currency) as IterableIterator<{
      tx_id: string;
      account_id: string;
      amount_minor: bigint;
      acct_guild_id: string | null;
      acct_currency: string | null;
    }>) {
      ledgerDrift += row.amount_minor;
      txSums.set(row.tx_id, (txSums.get(row.tx_id) ?? 0n) + row.amount_minor);
      ledgerByAccount.set(
        row.account_id,
        (ledgerByAccount.get(row.account_id) ?? 0n) + row.amount_minor,
      );
      if (row.acct_guild_id !== guildId || row.acct_currency !== currency) {
        invalidLedgerReferences += 1;
      }
    }

    let unbalancedTransactions = 0;
    for (const sum of txSums.values()) {
      if (sum !== 0n) {
        unbalancedTransactions += 1;
      }
    }

    let accountLedgerMismatches = 0;
    const checkedAccounts = new Set<string>([
      ...accountBalances.keys(),
      ...ledgerByAccount.keys(),
    ]);
    for (const acctId of checkedAccounts) {
      const currentBal = accountBalances.get(acctId) ?? 0n;
      const ledgerSum = ledgerByAccount.get(acctId) ?? 0n;
      if (currentBal !== ledgerSum) {
        accountLedgerMismatches += 1;
      }
    }

    const healthy =
      accountBalanceDrift === 0n &&
      ledgerDrift === 0n &&
      unbalancedTransactions === 0 &&
      accountLedgerMismatches === 0 &&
      negativeNonMintAccounts === 0 &&
      invalidLedgerReferences === 0;

    return {
      currency,
      accountBalanceDrift,
      ledgerDrift,
      unbalancedTransactions,
      accountLedgerMismatches,
      negativeNonMintAccounts,
      invalidLedgerReferences,
      healthy,
    };
  });
  return run();
}

export function runGuildAuditOnDb(db: Database.Database, guildId: string): GuildAuditReport {
  const shd = runCurrencyAuditOnDb(db, guildId, 'SHD');
  const bln = runCurrencyAuditOnDb(db, guildId, 'BLN');
  return {
    guildId,
    shd,
    bln,
    healthy: shd.healthy && bln.healthy,
  };
}
