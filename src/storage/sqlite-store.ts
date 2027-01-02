import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { type Currency, type FeeSplit, splitFee } from '../domain/currency.js';
import {
  type DailyOutcome,
  MAX_VAULT_TIER,
  computeDaily,
  utcDayYYYYMMDD,
  vaultCapacity,
  vaultUpgradeCost,
} from '../domain/economy.js';
import { EconError, StoreError } from '../domain/errors.js';
import {
  type AccountKind,
  type LedgerLeg,
  allowsNegativeBalance,
  validateLegs,
} from '../domain/ledger.js';
import {
  MAX_STAMINA,
  type MineOutcome,
  type OreCode,
  computeMine,
  effectiveHeat,
  effectiveStamina,
} from '../domain/mining.js';
import {
  SMELT_BASE_FEE_BPS,
  type SmeltOutcome,
  computeSmelt,
} from '../domain/smelting.js';
import { migrateSqlite } from './migrations.js';

export interface UserAccountIds {
  readonly shdMint: string;
  readonly shdSink: string;
  readonly blnMint: string;
  readonly blnSink: string;
  readonly shdWallet: string;
  readonly shdBank: string;
  readonly shdEscrow: string;
  readonly blnWallet: string;
  readonly blnEscrow: string;
}

export function accountIds(guildId: string, userId: string): UserAccountIds {
  return {
    shdMint: `g:${guildId}:system:faucet_mint:SHD`,
    shdSink: `g:${guildId}:system:sink_burn:SHD`,
    blnMint: `g:${guildId}:system:faucet_mint:BLN`,
    blnSink: `g:${guildId}:system:sink_burn:BLN`,
    shdWallet: `g:${guildId}:u:${userId}:wallet:SHD`,
    shdBank: `g:${guildId}:u:${userId}:bank:SHD`,
    shdEscrow: `g:${guildId}:u:${userId}:escrow:SHD`,
    blnWallet: `g:${guildId}:u:${userId}:wallet:BLN`,
    blnEscrow: `g:${guildId}:u:${userId}:escrow:BLN`,
  };
}

export interface InventoryItem {
  readonly itemCode: string;
  readonly quantity: bigint;
}

export interface UserSnapshot {
  readonly shdWallet: bigint;
  readonly shdBank: bigint;
  readonly shdEscrow: bigint;
  readonly blnWallet: bigint;
  readonly blnEscrow: bigint;
  readonly vaultTier: number;
  readonly vaultCap: bigint;
  readonly stamina: number;
  readonly heat: number;
  readonly dailyStreak: number;
  readonly inventory: readonly InventoryItem[];
}

export interface TransferParams {
  readonly guildId: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly currency: Currency;
  readonly amountMinor: bigint;
  readonly feeBps: number;
  readonly minFeeMinor?: bigint;
  readonly actorUserId: string | null;
  readonly idempotencyKey: string;
  readonly nowMs: number;
}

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

export interface MintParams {
  readonly guildId: string;
  readonly toAccountId: string;
  readonly currency: Currency;
  readonly amountMinor: bigint;
  readonly reasonCode: string;
  readonly actorUserId: string | null;
  readonly idempotencyKey: string;
  readonly nowMs: number;
}

export interface BurnParams {
  readonly guildId: string;
  readonly fromAccountId: string;
  readonly currency: Currency;
  readonly amountMinor: bigint;
  readonly reasonCode: string;
  readonly actorUserId: string | null;
  readonly idempotencyKey: string;
  readonly nowMs: number;
}

interface AccountRow {
  account_id: string;
  guild_id: string;
  account_kind: AccountKind;
  currency_code: Currency;
  balance_minor: bigint;
  is_frozen: bigint;
}

interface ProgressionRow {
  daily_streak: bigint;
  last_daily_day_utc: bigint | null;
  last_daily_at_ms: bigint | null;
  vein_stamina: bigint;
  pickaxe_heat: bigint;
  stamina_updated_ms: bigint;
  heat_updated_ms: bigint | null;
  vault_tier: bigint;
}

const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

function assertFitsI64(v: bigint): void {
  if (v < I64_MIN || v > I64_MAX) {
    throw new EconError('Overflow', 'Balance exceeds signed 64-bit integer range.');
  }
}

export class SqliteLedgerStore {
  private readonly db: Database.Database;
  private readonly dbPath: string | null;

  private constructor(db: Database.Database, dbPath: string | null) {
    this.db = db;
    this.dbPath = dbPath;
  }

  public static open(dbPath: string): SqliteLedgerStore {
    const resolved = dbPath === ':memory:' ? null : path.resolve(dbPath);
    if (resolved !== null) {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    }
    const db = new Database(dbPath);
    migrateSqlite(db);
    db.defaultSafeIntegers(true);
    return new SqliteLedgerStore(db, resolved);
  }

  public close(): void {
    this.db.close();
  }

  public ping(): boolean {
    try {
      const row = this.db.prepare('SELECT 1 AS ok').get() as { ok: bigint } | undefined;
      return row?.ok === 1n;
    } catch {
      return false;
    }
  }

  public ensureAccount(
    guildId: string,
    accountId: string,
    ownerUserId: string | null,
    kind: AccountKind,
    currency: Currency,
    nowMs: number,
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO accounts
         (account_id, guild_id, owner_user_id, account_kind, currency_code, balance_minor, is_frozen, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
      )
      .run(accountId, guildId, ownerUserId, kind, currency, BigInt(nowMs));
  }

  public ensureUserAccounts(guildId: string, userId: string, nowMs: number): UserAccountIds {
    const ids = accountIds(guildId, userId);
    const run = this.db.transaction(() => {
      this.ensureAccount(guildId, ids.shdMint, null, 'system_mint', 'SHD', nowMs);
      this.ensureAccount(guildId, ids.shdSink, null, 'system_sink', 'SHD', nowMs);
      this.ensureAccount(guildId, ids.blnMint, null, 'system_mint', 'BLN', nowMs);
      this.ensureAccount(guildId, ids.blnSink, null, 'system_sink', 'BLN', nowMs);
      this.ensureAccount(guildId, ids.shdWallet, userId, 'wallet', 'SHD', nowMs);
      this.ensureAccount(guildId, ids.shdBank, userId, 'bank', 'SHD', nowMs);
      this.ensureAccount(guildId, ids.shdEscrow, userId, 'escrow', 'SHD', nowMs);
      this.ensureAccount(guildId, ids.blnWallet, userId, 'wallet', 'BLN', nowMs);
      this.ensureAccount(guildId, ids.blnEscrow, userId, 'escrow', 'BLN', nowMs);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO jobs_and_streaks
           (guild_id, user_id, stamina_updated_ms)
           VALUES (?, ?, ?)`,
        )
        .run(guildId, userId, BigInt(nowMs));
    });
    run.immediate();
    return ids;
  }

  public balance(accountId: string): bigint {
    const row = this.db
      .prepare('SELECT balance_minor FROM accounts WHERE account_id = ?')
      .get(accountId) as { balance_minor: bigint } | undefined;
    if (!row) {
      throw new StoreError('AccountNotFound', `Account not found: ${accountId}`);
    }
    return row.balance_minor;
  }

  public isFrozen(accountId: string): boolean {
    const row = this.db
      .prepare('SELECT is_frozen FROM accounts WHERE account_id = ?')
      .get(accountId) as { is_frozen: bigint } | undefined;
    if (!row) {
      throw new StoreError('AccountNotFound', `Account not found: ${accountId}`);
    }
    return row.is_frozen !== 0n;
  }

  public setFrozen(accountId: string, frozen: boolean, nowMs: number): void {
    const info = this.db
      .prepare('UPDATE accounts SET is_frozen = ?, updated_at_ms = ? WHERE account_id = ?')
      .run(frozen ? 1n : 0n, BigInt(nowMs), accountId);
    if (info.changes === 0) {
      throw new StoreError('AccountNotFound', `Account not found: ${accountId}`);
    }
  }

  public getInventory(guildId: string, userId: string): InventoryItem[] {
    const rows = this.db
      .prepare(
        'SELECT item_code, quantity FROM inventories WHERE guild_id = ? AND user_id = ? AND quantity > 0 ORDER BY item_code ASC',
      )
      .all(guildId, userId) as Array<{ item_code: string; quantity: bigint }>;
    return rows.map((r) => ({ itemCode: r.item_code, quantity: r.quantity }));
  }

  public getUserSnapshot(guildId: string, userId: string, nowMs: number): UserSnapshot {
    const ids = this.ensureUserAccounts(guildId, userId, nowMs);
    const prog = this.getProgressionRow(guildId, userId, nowMs);
    const vaultTier = Number(prog.vault_tier);
    const staminaUpdated = Number(prog.stamina_updated_ms);
    const heatUpdated =
      prog.heat_updated_ms === null ? staminaUpdated : Number(prog.heat_updated_ms);
    return {
      shdWallet: this.balance(ids.shdWallet),
      shdBank: this.balance(ids.shdBank),
      shdEscrow: this.balance(ids.shdEscrow),
      blnWallet: this.balance(ids.blnWallet),
      blnEscrow: this.balance(ids.blnEscrow),
      vaultTier,
      vaultCap: vaultCapacity(vaultTier),
      stamina: effectiveStamina(Number(prog.vein_stamina), staminaUpdated, nowMs),
      heat: effectiveHeat(Number(prog.pickaxe_heat), heatUpdated, nowMs),
      dailyStreak: Number(prog.daily_streak),
      inventory: this.getInventory(guildId, userId),
    };
  }

  /**
   * Deletes up to `limit` expired response-cache rows from `idempotency_keys`.
   * Never touches `ledger_entries`.
   */
  public pruneExpiredIdempotencyKeys(nowMs: number, limit = 500): number {
    const safeLimit = Math.max(1, Math.min(10_000, Math.trunc(limit)));
    const info = this.db
      .prepare(
        `DELETE FROM idempotency_keys
         WHERE idempotency_key IN (
           SELECT idempotency_key FROM idempotency_keys
           WHERE expires_at_ms <= ?
           ORDER BY expires_at_ms ASC
           LIMIT ?
         )`,
      )
      .run(BigInt(nowMs), BigInt(safeLimit));
    return info.changes;
  }

  /**
   * Takes a consistent online SQLite snapshot using parameterised `VACUUM INTO ?`
   * into a temporary file, then atomically renames it into place.
   * Refuses to target the live database path so an active DB can never be unlinked.
   */
  public backupTo(destPath: string): void {
    const resolved = path.resolve(destPath);
    if (this.dbPath !== null && resolved === this.dbPath) {
      throw new StoreError('DbError', 'Backup destination cannot be the live database path.');
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
    try {
      this.db.prepare('VACUUM INTO ?').run(tmpPath);
      fs.renameSync(tmpPath, resolved);
    } catch (err) {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
      throw err;
    }
  }

  public getCachedResponse(idempotencyKey: string, guildId: string, nowMs: number): string | null {
    const row = this.db
      .prepare(
        'SELECT response_json FROM idempotency_keys WHERE idempotency_key = ? AND guild_id = ? AND expires_at_ms > ?',
      )
      .get(idempotencyKey, guildId, BigInt(nowMs)) as { response_json: string | null } | undefined;
    return row?.response_json ?? null;
  }

  public saveCachedResponse(
    idempotencyKey: string,
    guildId: string,
    commandName: string,
    responseJson: string,
    nowMs: number,
  ): void {
    const now = BigInt(nowMs);
    this.db
      .prepare(
        `INSERT INTO idempotency_keys
         (idempotency_key, guild_id, command_name, status, response_json, created_at_ms, expires_at_ms)
         VALUES (?, ?, ?, 'completed', ?, ?, ?)
         ON CONFLICT(idempotency_key) DO UPDATE SET
           command_name = excluded.command_name,
           status = 'completed',
           response_json = excluded.response_json,
           expires_at_ms = excluded.expires_at_ms`,
      )
      .run(idempotencyKey, guildId, commandName, responseJson, now, now + 86_400_000n);
  }

  /**
   * Executes a mutating command and persists its cached response in a SINGLE `BEGIN IMMEDIATE`
   * SQLite transaction so ledger mutations and `idempotency_keys` commit or roll back atomically.
   */
  public runIdempotentCommand(
    idempotencyKey: string,
    guildId: string,
    commandName: string,
    nowMs: number,
    execute: () => string,
  ): string {
    const run = this.db.transaction(() => {
      const cached = this.getCachedResponse(idempotencyKey, guildId, nowMs);
      if (cached !== null) {
        return cached;
      }
      const responseJson = execute();
      this.saveCachedResponse(idempotencyKey, guildId, commandName, responseJson, nowMs);
      return responseJson;
    });
    return run.immediate();
  }

  /**
   * Exact bigint sum of all ledger_entries for `(guildId, currency)`.
   * Retained for lightweight callers; use `auditCurrency` / `auditGuild` for full integrity checks.
   */
  public auditSupply(guildId: string, currency: Currency): bigint {
    return this.auditCurrency(guildId, currency).ledgerDrift;
  }

  /**
   * Independently verifies account balances, historical ledger entries, per-transaction zero-sum,
   * account-to-ledger reconciliation, non-mint non-negativity, and ledger account references
   * inside a single consistent SQLite read snapshot.
   */
  public auditCurrency(guildId: string, currency: Currency): CurrencyAuditReport {
    const run = this.db.transaction((): CurrencyAuditReport => {
      let accountBalanceDrift = 0n;
      let negativeNonMintAccounts = 0;
      const accountBalances = new Map<string, bigint>();

      const acctStmt = this.db.prepare(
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

      const ledgerStmt = this.db.prepare(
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

  public auditGuild(guildId: string): GuildAuditReport {
    const shd = this.auditCurrency(guildId, 'SHD');
    const bln = this.auditCurrency(guildId, 'BLN');
    return {
      guildId,
      shd,
      bln,
      healthy: shd.healthy && bln.healthy,
    };
  }

  private hasLedgerIdempotency(idempotencyKey: string, guildId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS found FROM ledger_entries WHERE idempotency_key = ? AND guild_id = ? LIMIT 1')
      .get(idempotencyKey, guildId);
    return row !== undefined;
  }

  private assertAccountValidInTx(
    accountId: string,
    expectedGuildId: string,
    expectedCurrency: Currency,
  ): AccountRow {
    const acct = this.db
      .prepare(
        'SELECT account_id, guild_id, account_kind, currency_code, balance_minor, is_frozen FROM accounts WHERE account_id = ?',
      )
      .get(accountId) as AccountRow | undefined;
    if (!acct) {
      throw new StoreError('AccountNotFound', `Account not found: ${accountId}`);
    }
    if (acct.guild_id !== expectedGuildId) {
      throw new EconError(
        'GuildMismatch',
        `Account ${accountId} belongs to guild ${acct.guild_id}, expected ${expectedGuildId}.`,
      );
    }
    if (acct.currency_code !== expectedCurrency) {
      throw new EconError(
        'CurrencyMismatch',
        `Account ${accountId} is ${acct.currency_code}, cannot post ${expectedCurrency}.`,
      );
    }
    if (acct.is_frozen !== 0n) {
      throw new EconError('AccountFrozen', `Account ${accountId} is frozen.`);
    }
    return acct;
  }

  private getProgressionRow(guildId: string, userId: string, nowMs: number): ProgressionRow {
    const row = this.db
      .prepare(
        `SELECT daily_streak, last_daily_day_utc, last_daily_at_ms, vein_stamina, pickaxe_heat, stamina_updated_ms, heat_updated_ms, vault_tier
         FROM jobs_and_streaks WHERE guild_id = ? AND user_id = ?`,
      )
      .get(guildId, userId) as ProgressionRow | undefined;
    if (row) {
      return row;
    }
    this.db
      .prepare(
        'INSERT INTO jobs_and_streaks (guild_id, user_id, stamina_updated_ms, heat_updated_ms) VALUES (?, ?, ?, ?)',
      )
      .run(guildId, userId, BigInt(nowMs), BigInt(nowMs));
    return {
      daily_streak: 0n,
      last_daily_day_utc: null,
      last_daily_at_ms: null,
      vein_stamina: BigInt(MAX_STAMINA),
      pickaxe_heat: 0n,
      stamina_updated_ms: BigInt(nowMs),
      heat_updated_ms: BigInt(nowMs),
      vault_tier: 1n,
    };
  }

  /**
   * Core atomic double-entry posting inside an already-open `BEGIN IMMEDIATE` transaction.
   * Enforces:
   * - `validateLegs(legs)` (SUM === 0n per currency, >= 2 legs, no 0n legs)
   * - Account existence, currency match, guild match, and unfrozen status
   * - Signed 64-bit bounds and non-negative non-mint balances
   * - Idempotent skip if `idempotencyKey` was already committed to `ledger_entries`
   */
  private postBalancedLegsInTx(
    guildId: string,
    legs: readonly LedgerLeg[],
    actorUserId: string | null,
    idempotencyKey: string,
    nowMs: number,
  ): boolean {
    if (this.hasLedgerIdempotency(idempotencyKey, guildId)) {
      return false;
    }
    validateLegs(legs);

    const accounts = new Map<string, AccountRow>();
    const staged = new Map<string, bigint>();
    const selectAcct = this.db.prepare(
      'SELECT account_id, guild_id, account_kind, currency_code, balance_minor, is_frozen FROM accounts WHERE account_id = ?',
    );

    for (const leg of legs) {
      let acct = accounts.get(leg.accountId);
      if (!acct) {
        acct = selectAcct.get(leg.accountId) as AccountRow | undefined;
        if (!acct) {
          throw new StoreError('AccountNotFound', `Account not found: ${leg.accountId}`);
        }
        accounts.set(leg.accountId, acct);
        staged.set(leg.accountId, acct.balance_minor);
      }
      if (acct.guild_id !== guildId) {
        throw new EconError(
          'GuildMismatch',
          `Account ${leg.accountId} belongs to guild ${acct.guild_id}, expected ${guildId}.`,
        );
      }
      if (acct.currency_code !== leg.currency) {
        throw new EconError(
          'CurrencyMismatch',
          `Account ${leg.accountId} is ${acct.currency_code}, cannot post ${leg.currency}.`,
        );
      }
      if (acct.is_frozen !== 0n) {
        throw new EconError('AccountFrozen', `Account ${leg.accountId} is frozen.`);
      }
      const nextBal = (staged.get(leg.accountId) ?? 0n) + leg.amountMinor;
      assertFitsI64(nextBal);
      staged.set(leg.accountId, nextBal);
    }

    for (const [acctId, finalBal] of staged.entries()) {
      const acct = accounts.get(acctId)!;
      if (!allowsNegativeBalance(acct.account_kind) && finalBal < 0n) {
        throw new EconError(
          'InsufficientFunds',
          `Insufficient balance on ${acctId} (available=${acct.balance_minor.toString()}).`,
        );
      }
    }

    const now = BigInt(nowMs);
    const updateAcct = this.db.prepare(
      'UPDATE accounts SET balance_minor = ?, updated_at_ms = ? WHERE account_id = ?',
    );
    for (const [acctId, newBal] of staged.entries()) {
      updateAcct.run(newBal, now, acctId);
    }

    const txId = `tx-${idempotencyKey}`;
    const insertEntry = this.db.prepare(
      `INSERT INTO ledger_entries
       (entry_id, tx_id, guild_id, account_id, currency_code, amount_minor, reason_code, actor_user_id, idempotency_key, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i]!;
      insertEntry.run(
        `${txId}-${i}`,
        txId,
        guildId,
        leg.accountId,
        leg.currency,
        leg.amountMinor,
        leg.reasonCode,
        actorUserId,
        idempotencyKey,
        now,
      );
    }
    return true;
  }

  public transferAtomic(params: TransferParams): FeeSplit {
    if (params.fromAccountId === params.toAccountId) {
      throw new EconError('InvalidInput', 'Cannot transfer to your own account.');
    }
    if (params.amountMinor <= 0n) {
      throw new EconError(
        params.amountMinor === 0n ? 'ZeroAmount' : 'NegativeAmount',
        'Transfer amount must be positive.',
      );
    }
    const split = splitFee(params.amountMinor, params.feeBps, params.minFeeMinor ?? 0n);
    const sinkAcct = `g:${params.guildId}:system:sink_burn:${params.currency}`;

    const run = this.db.transaction(() => {
      if (this.hasLedgerIdempotency(params.idempotencyKey, params.guildId)) {
        return;
      }
      // Validate guild, currency, and frozen status BEFORE checking balance
      const fromAcct = this.assertAccountValidInTx(
        params.fromAccountId,
        params.guildId,
        params.currency,
      );
      if (fromAcct.balance_minor < params.amountMinor) {
        throw new EconError(
          'InsufficientFunds',
          `Insufficient balance (available=${fromAcct.balance_minor.toString()}, required=${params.amountMinor.toString()}).`,
        );
      }
      const legs: LedgerLeg[] = [
        {
          accountId: params.fromAccountId,
          currency: params.currency,
          amountMinor: -params.amountMinor,
          reasonCode: 'transfer_out',
        },
      ];
      if (split.netMinor > 0n) {
        legs.push({
          accountId: params.toAccountId,
          currency: params.currency,
          amountMinor: split.netMinor,
          reasonCode: 'transfer_in',
        });
      }
      if (split.feeMinor > 0n) {
        legs.push({
          accountId: sinkAcct,
          currency: params.currency,
          amountMinor: split.feeMinor,
          reasonCode: 'transfer_fee',
        });
      }
      this.postBalancedLegsInTx(
        params.guildId,
        legs,
        params.actorUserId,
        params.idempotencyKey,
        params.nowMs,
      );
    });
    run.immediate();
    return split;
  }

  public mintAtomic(params: MintParams): void {
    if (params.amountMinor <= 0n) {
      throw new EconError(
        params.amountMinor === 0n ? 'ZeroAmount' : 'NegativeAmount',
        'Mint amount must be positive.',
      );
    }
    const mintAcct = `g:${params.guildId}:system:faucet_mint:${params.currency}`;
    const run = this.db.transaction(() => {
      this.postBalancedLegsInTx(
        params.guildId,
        [
          {
            accountId: mintAcct,
            currency: params.currency,
            amountMinor: -params.amountMinor,
            reasonCode: `${params.reasonCode}_mint`,
          },
          {
            accountId: params.toAccountId,
            currency: params.currency,
            amountMinor: params.amountMinor,
            reasonCode: params.reasonCode,
          },
        ],
        params.actorUserId,
        params.idempotencyKey,
        params.nowMs,
      );
    });
    run.immediate();
  }

  public burnAtomic(params: BurnParams): void {
    if (params.amountMinor <= 0n) {
      throw new EconError(
        params.amountMinor === 0n ? 'ZeroAmount' : 'NegativeAmount',
        'Burn amount must be positive.',
      );
    }
    const sinkAcct = `g:${params.guildId}:system:sink_burn:${params.currency}`;
    const run = this.db.transaction(() => {
      this.postBalancedLegsInTx(
        params.guildId,
        [
          {
            accountId: params.fromAccountId,
            currency: params.currency,
            amountMinor: -params.amountMinor,
            reasonCode: params.reasonCode,
          },
          {
            accountId: sinkAcct,
            currency: params.currency,
            amountMinor: params.amountMinor,
            reasonCode: `${params.reasonCode}_burn`,
          },
        ],
        params.actorUserId,
        params.idempotencyKey,
        params.nowMs,
      );
    });
    run.immediate();
  }

  public depositAtomic(
    guildId: string,
    userId: string,
    amount: bigint | 'all',
    idempotencyKey: string,
    nowMs: number,
  ): { movedMinor: bigint; newWallet: bigint; newBank: bigint; vaultCap: bigint } {
    const ids = this.ensureUserAccounts(guildId, userId, nowMs);
    let movedMinor = 0n;
    let cap = 0n;
    const run = this.db.transaction(() => {
      const prog = this.getProgressionRow(guildId, userId, nowMs);
      cap = vaultCapacity(Number(prog.vault_tier));
      if (this.hasLedgerIdempotency(idempotencyKey, guildId)) {
        return;
      }
      const walletAcct = this.assertAccountValidInTx(ids.shdWallet, guildId, 'SHD');
      const bankAcct = this.assertAccountValidInTx(ids.shdBank, guildId, 'SHD');
      const walletBal = walletAcct.balance_minor;
      const bankBal = bankAcct.balance_minor;
      const headroom = cap > bankBal ? cap - bankBal : 0n;

      if (amount === 'all') {
        if (walletBal <= 0n) {
          throw new EconError('InsufficientFunds', 'Your wallet is empty.');
        }
        if (headroom <= 0n) {
          throw new EconError('VaultCapacityExceeded', 'Your bank vault is already at full capacity.');
        }
        movedMinor = walletBal < headroom ? walletBal : headroom;
      } else {
        if (amount <= 0n) {
          throw new EconError('InvalidAmount', 'Deposit amount must be positive.');
        }
        if (amount > walletBal) {
          throw new EconError('InsufficientFunds', 'Insufficient Shards in wallet.');
        }
        if (bankBal + amount > cap) {
          throw new EconError('VaultCapacityExceeded', 'Deposit exceeds bank vault capacity.');
        }
        movedMinor = amount;
      }

      this.postBalancedLegsInTx(
        guildId,
        [
          { accountId: ids.shdWallet, currency: 'SHD', amountMinor: -movedMinor, reasonCode: 'deposit_out' },
          { accountId: ids.shdBank, currency: 'SHD', amountMinor: movedMinor, reasonCode: 'deposit_in' },
        ],
        userId,
        idempotencyKey,
        nowMs,
      );
    });
    run.immediate();
    return {
      movedMinor,
      newWallet: this.balance(ids.shdWallet),
      newBank: this.balance(ids.shdBank),
      vaultCap: cap,
    };
  }

  public withdrawAtomic(
    guildId: string,
    userId: string,
    amount: bigint | 'all',
    idempotencyKey: string,
    nowMs: number,
  ): { movedMinor: bigint; newWallet: bigint; newBank: bigint } {
    const ids = this.ensureUserAccounts(guildId, userId, nowMs);
    let movedMinor = 0n;
    const run = this.db.transaction(() => {
      if (this.hasLedgerIdempotency(idempotencyKey, guildId)) {
        return;
      }
      const bankAcct = this.assertAccountValidInTx(ids.shdBank, guildId, 'SHD');
      this.assertAccountValidInTx(ids.shdWallet, guildId, 'SHD');
      const bankBal = bankAcct.balance_minor;
      if (amount === 'all') {
        if (bankBal <= 0n) {
          throw new EconError('InsufficientFunds', 'Your bank vault is empty.');
        }
        movedMinor = bankBal;
      } else {
        if (amount <= 0n) {
          throw new EconError('InvalidAmount', 'Withdraw amount must be positive.');
        }
        if (amount > bankBal) {
          throw new EconError('InsufficientFunds', 'Insufficient Shards in bank vault.');
        }
        movedMinor = amount;
      }

      this.postBalancedLegsInTx(
        guildId,
        [
          { accountId: ids.shdBank, currency: 'SHD', amountMinor: -movedMinor, reasonCode: 'withdraw_out' },
          { accountId: ids.shdWallet, currency: 'SHD', amountMinor: movedMinor, reasonCode: 'withdraw_in' },
        ],
        userId,
        idempotencyKey,
        nowMs,
      );
    });
    run.immediate();
    return {
      movedMinor,
      newWallet: this.balance(ids.shdWallet),
      newBank: this.balance(ids.shdBank),
    };
  }

  public claimDailyAtomic(
    guildId: string,
    userId: string,
    idempotencyKey: string,
    nowMs: number,
  ): DailyOutcome & { newWallet: bigint } {
    const ids = this.ensureUserAccounts(guildId, userId, nowMs);
    let outcome!: DailyOutcome;
    const run = this.db.transaction(() => {
      const prog = this.getProgressionRow(guildId, userId, nowMs);
      const today = utcDayYYYYMMDD(nowMs);
      const lastDailyAtMs = prog.last_daily_at_ms === null ? null : Number(prog.last_daily_at_ms);
      outcome = computeDaily(lastDailyAtMs, nowMs, Number(prog.daily_streak));

      const posted = this.postBalancedLegsInTx(
        guildId,
        [
          { accountId: ids.shdMint, currency: 'SHD', amountMinor: -outcome.rewardMinor, reasonCode: 'daily_mint' },
          { accountId: ids.shdWallet, currency: 'SHD', amountMinor: outcome.rewardMinor, reasonCode: 'daily' },
        ],
        userId,
        idempotencyKey,
        nowMs,
      );
      if (posted) {
        this.db
          .prepare(
            'UPDATE jobs_and_streaks SET daily_streak = ?, last_daily_day_utc = ?, last_daily_at_ms = ? WHERE guild_id = ? AND user_id = ?',
          )
          .run(BigInt(outcome.newStreak), BigInt(today), BigInt(nowMs), guildId, userId);
      }
    });
    run.immediate();
    return { ...outcome, newWallet: this.balance(ids.shdWallet) };
  }

  public mineAtomic(
    guildId: string,
    userId: string,
    depth: number,
    idempotencyKey: string,
    nowMs: number,
    roll: number,
  ): MineOutcome & { newWallet: bigint } {
    const ids = this.ensureUserAccounts(guildId, userId, nowMs);
    let outcome!: MineOutcome;
    const run = this.db.transaction(() => {
      const prog = this.getProgressionRow(guildId, userId, nowMs);
      const staminaClock = Number(prog.stamina_updated_ms);
      const heatClock =
        prog.heat_updated_ms === null ? staminaClock : Number(prog.heat_updated_ms);
      outcome = computeMine({
        depth,
        stamina: Number(prog.vein_stamina),
        heat: Number(prog.pickaxe_heat),
        lastUpdatedMs: staminaClock,
        heatUpdatedMs: heatClock,
        nowMs,
        roll,
      });

      const posted = this.postBalancedLegsInTx(
        guildId,
        [
          { accountId: ids.shdMint, currency: 'SHD', amountMinor: -outcome.shardYieldMinor, reasonCode: 'mine_mint' },
          { accountId: ids.shdWallet, currency: 'SHD', amountMinor: outcome.shardYieldMinor, reasonCode: 'mine' },
        ],
        userId,
        idempotencyKey,
        nowMs,
      );
      if (posted) {
        this.db
          .prepare(
            `UPDATE jobs_and_streaks
             SET vein_stamina = ?, pickaxe_heat = ?, stamina_updated_ms = ?, heat_updated_ms = ?
             WHERE guild_id = ? AND user_id = ?`,
          )
          .run(
            BigInt(outcome.newStamina),
            BigInt(outcome.newHeat),
            BigInt(outcome.nextUpdatedMs),
            BigInt(outcome.nextHeatUpdatedMs),
            guildId,
            userId,
          );
        this.db
          .prepare(
            `INSERT INTO inventories (guild_id, user_id, item_code, quantity, updated_at_ms)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(guild_id, user_id, item_code) DO UPDATE SET
               quantity = quantity + excluded.quantity,
               updated_at_ms = excluded.updated_at_ms`,
          )
          .run(guildId, userId, outcome.oreCode, outcome.oreQty, BigInt(nowMs));
      }
    });
    run.immediate();
    return { ...outcome, newWallet: this.balance(ids.shdWallet) };
  }

  /**
   * Atomically smelts mined ore into refined Shards (`SHD`) or Bullion (`BLN`):
   * - Decrements ore inventory
   * - Burns Shard fuel (`wallet:SHD -> system:sink_burn:SHD`)
   * - Mints gross output (`system:faucet_mint -> wallet + system:sink_burn` fee)
   * Every currency stays strictly zero-sum across the transaction.
   */
  public smeltAtomic(
    guildId: string,
    userId: string,
    oreCode: OreCode,
    quantity: bigint | 'all',
    idempotencyKey: string,
    nowMs: number,
  ): SmeltOutcome & { remainingOre: bigint; newShdWallet: bigint; newBlnWallet: bigint } {
    const ids = this.ensureUserAccounts(guildId, userId, nowMs);
    let outcome!: SmeltOutcome;
    let remainingOre = 0n;

    const run = this.db.transaction(() => {
      const invRow = this.db
        .prepare(
          'SELECT quantity FROM inventories WHERE guild_id = ? AND user_id = ? AND item_code = ?',
        )
        .get(guildId, userId, oreCode) as { quantity: bigint } | undefined;
      const available = invRow?.quantity ?? 0n;

      const qty = quantity === 'all' ? available : quantity;
      if (qty <= 0n || available < qty) {
        throw new EconError(
          'InsufficientFunds',
          `Not enough ${oreCode} to smelt (available=${available.toString()}).`,
        );
      }

      outcome = computeSmelt(oreCode, qty, SMELT_BASE_FEE_BPS);

      if (this.hasLedgerIdempotency(idempotencyKey, guildId)) {
        remainingOre = available;
        return;
      }

      const shdWalletAcct = this.assertAccountValidInTx(ids.shdWallet, guildId, 'SHD');
      if (shdWalletAcct.balance_minor < outcome.fuelCostShdMinor) {
        throw new EconError(
          'InsufficientFunds',
          `Need ${outcome.fuelCostShdMinor.toString()} SHD flecks for furnace fuel.`,
        );
      }

      const legs: LedgerLeg[] = [];
      if (outcome.fuelCostShdMinor > 0n) {
        legs.push(
          {
            accountId: ids.shdWallet,
            currency: 'SHD',
            amountMinor: -outcome.fuelCostShdMinor,
            reasonCode: 'smelt_fuel_out',
          },
          {
            accountId: ids.shdSink,
            currency: 'SHD',
            amountMinor: outcome.fuelCostShdMinor,
            reasonCode: 'smelt_fuel_burn',
          },
        );
      }

      const outMint = outcome.outputCurrency === 'SHD' ? ids.shdMint : ids.blnMint;
      const outWallet = outcome.outputCurrency === 'SHD' ? ids.shdWallet : ids.blnWallet;
      const outSink = outcome.outputCurrency === 'SHD' ? ids.shdSink : ids.blnSink;

      legs.push({
        accountId: outMint,
        currency: outcome.outputCurrency,
        amountMinor: -outcome.grossOutputMinor,
        reasonCode: 'smelt_mint',
      });
      if (outcome.netOutputMinor > 0n) {
        legs.push({
          accountId: outWallet,
          currency: outcome.outputCurrency,
          amountMinor: outcome.netOutputMinor,
          reasonCode: 'smelt_out',
        });
      }
      if (outcome.feeMinor > 0n) {
        legs.push({
          accountId: outSink,
          currency: outcome.outputCurrency,
          amountMinor: outcome.feeMinor,
          reasonCode: 'smelt_fee_burn',
        });
      }

      const posted = this.postBalancedLegsInTx(guildId, legs, userId, idempotencyKey, nowMs);
      if (posted) {
        remainingOre = available - qty;
        this.db
          .prepare(
            `UPDATE inventories
             SET quantity = ?, updated_at_ms = ?
             WHERE guild_id = ? AND user_id = ? AND item_code = ?`,
          )
          .run(remainingOre, BigInt(nowMs), guildId, userId, oreCode);
      } else {
        remainingOre = available;
      }
    });
    run.immediate();

    return {
      ...outcome,
      remainingOre,
      newShdWallet: this.balance(ids.shdWallet),
      newBlnWallet: this.balance(ids.blnWallet),
    };
  }

  /**
   * Atomically upgrades a player's bank vault tier by burning the quadratic Shard upgrade cost
   * (`25_000 * nextTier^2` flecks) to `system:sink_burn:SHD`.
   */
  public upgradeVaultAtomic(
    guildId: string,
    userId: string,
    idempotencyKey: string,
    nowMs: number,
  ): { newTier: number; costMinor: bigint; newCap: bigint; newWallet: bigint } {
    const ids = this.ensureUserAccounts(guildId, userId, nowMs);
    let newTier = 1;
    let costMinor = 0n;

    const run = this.db.transaction(() => {
      const prog = this.getProgressionRow(guildId, userId, nowMs);
      const currentTier = Number(prog.vault_tier);
      if (currentTier >= MAX_VAULT_TIER) {
        throw new EconError(
          'VaultCapacityExceeded',
          `Your bank vault is already at maximum tier (${MAX_VAULT_TIER}).`,
        );
      }
      newTier = currentTier + 1;
      costMinor = vaultUpgradeCost(newTier);

      if (this.hasLedgerIdempotency(idempotencyKey, guildId)) {
        return;
      }

      const walletAcct = this.assertAccountValidInTx(ids.shdWallet, guildId, 'SHD');
      if (walletAcct.balance_minor < costMinor) {
        throw new EconError(
          'InsufficientFunds',
          `Need ${costMinor.toString()} SHD flecks in wallet to upgrade to Tier ${newTier}.`,
        );
      }

      const posted = this.postBalancedLegsInTx(
        guildId,
        [
          {
            accountId: ids.shdWallet,
            currency: 'SHD',
            amountMinor: -costMinor,
            reasonCode: 'vault_upgrade',
          },
          {
            accountId: ids.shdSink,
            currency: 'SHD',
            amountMinor: costMinor,
            reasonCode: 'vault_upgrade_burn',
          },
        ],
        userId,
        idempotencyKey,
        nowMs,
      );
      if (posted) {
        this.db
          .prepare(
            'UPDATE jobs_and_streaks SET vault_tier = ? WHERE guild_id = ? AND user_id = ?',
          )
          .run(BigInt(newTier), guildId, userId);
      }
    });
    run.immediate();

    return {
      newTier,
      costMinor,
      newCap: vaultCapacity(newTier),
      newWallet: this.balance(ids.shdWallet),
    };
  }
}
