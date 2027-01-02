import type Database from 'better-sqlite3';

const MIGRATION_1_SQL = `
CREATE TABLE IF NOT EXISTS accounts (
    account_id      TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    owner_user_id   TEXT,
    account_kind    TEXT NOT NULL CHECK (account_kind IN (
                        'wallet', 'bank', 'escrow', 'syndicate',
                        'system_mint', 'system_sink', 'system_pool'
                    )),
    currency_code   TEXT NOT NULL CHECK (currency_code IN ('SHD', 'BLN')),
    balance_minor   BIGINT NOT NULL DEFAULT 0,
    is_frozen       INTEGER NOT NULL DEFAULT 0,
    updated_at_ms   BIGINT NOT NULL,
    CHECK (account_kind = 'system_mint' OR balance_minor >= 0)
);
CREATE INDEX IF NOT EXISTS idx_accounts_guild_user ON accounts (guild_id, owner_user_id);

CREATE TABLE IF NOT EXISTS ledger_entries (
    entry_id        TEXT PRIMARY KEY,
    tx_id           TEXT NOT NULL,
    guild_id        TEXT NOT NULL,
    account_id      TEXT NOT NULL REFERENCES accounts(account_id),
    currency_code   TEXT NOT NULL CHECK (currency_code IN ('SHD', 'BLN')),
    amount_minor    BIGINT NOT NULL CHECK (amount_minor <> 0),
    reason_code     TEXT NOT NULL,
    actor_user_id   TEXT,
    idempotency_key TEXT NOT NULL,
    created_at_ms   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_tx ON ledger_entries (tx_id);
CREATE INDEX IF NOT EXISTS idx_ledger_account_time ON ledger_entries (account_id, created_at_ms DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_idem_account ON ledger_entries (idempotency_key, account_id, reason_code);

CREATE TABLE IF NOT EXISTS inventories (
    guild_id        TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    item_code       TEXT NOT NULL,
    quantity        BIGINT NOT NULL CHECK (quantity >= 0),
    durability      INTEGER,
    meta_json       TEXT NOT NULL DEFAULT '{}',
    updated_at_ms   BIGINT NOT NULL,
    PRIMARY KEY (guild_id, user_id, item_code)
);

CREATE TABLE IF NOT EXISTS market_orders (
    order_id        TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    pair            TEXT NOT NULL,
    side            TEXT NOT NULL CHECK (side IN ('bid', 'ask')),
    price_minor     BIGINT NOT NULL CHECK (price_minor > 0),
    qty_initial     BIGINT NOT NULL CHECK (qty_initial > 0),
    qty_remaining   BIGINT NOT NULL CHECK (qty_remaining >= 0 AND qty_remaining <= qty_initial),
    escrow_locked   BIGINT NOT NULL CHECK (escrow_locked >= 0),
    status          TEXT NOT NULL CHECK (status IN ('open', 'partial', 'filled', 'cancelled')),
    created_at_ms   BIGINT NOT NULL,
    updated_at_ms   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_book ON market_orders (guild_id, pair, side, status, price_minor, created_at_ms);

CREATE TABLE IF NOT EXISTS jobs_and_streaks (
    guild_id            TEXT NOT NULL,
    user_id             TEXT NOT NULL,
    job_role            TEXT NOT NULL DEFAULT 'assayer',
    job_level           INTEGER NOT NULL DEFAULT 1,
    job_xp              BIGINT NOT NULL DEFAULT 0,
    daily_streak        INTEGER NOT NULL DEFAULT 0,
    last_daily_day_utc  INTEGER,
    vein_stamina        INTEGER NOT NULL DEFAULT 100 CHECK (vein_stamina BETWEEN 0 AND 100),
    pickaxe_heat        INTEGER NOT NULL DEFAULT 0 CHECK (pickaxe_heat BETWEEN 0 AND 100),
    stamina_updated_ms  BIGINT NOT NULL,
    rob_shield_enabled  INTEGER NOT NULL DEFAULT 0,
    shield_changed_ms   BIGINT NOT NULL DEFAULT 0,
    vault_tier          INTEGER NOT NULL DEFAULT 1 CHECK (vault_tier BETWEEN 1 AND 20),
    PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE IF NOT EXISTS guilds (
    syndicate_id    TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    name            TEXT NOT NULL,
    leader_user_id  TEXT NOT NULL,
    tier            INTEGER NOT NULL DEFAULT 1,
    treasury_acct   TEXT NOT NULL REFERENCES accounts(account_id),
    created_at_ms   BIGINT NOT NULL,
    UNIQUE (guild_id, name)
);

CREATE TABLE IF NOT EXISTS syndicate_members (
    syndicate_id    TEXT NOT NULL REFERENCES guilds(syndicate_id),
    user_id         TEXT NOT NULL,
    role            TEXT NOT NULL CHECK (role IN ('leader', 'officer', 'member')),
    joined_at_ms    BIGINT NOT NULL,
    PRIMARY KEY (syndicate_id, user_id)
);

CREATE TABLE IF NOT EXISTS guild_config (
    guild_id                TEXT PRIMARY KEY,
    maker_fee_bps           INTEGER NOT NULL DEFAULT 50 CHECK (maker_fee_bps BETWEEN 0 AND 500),
    taker_fee_bps           INTEGER NOT NULL DEFAULT 250 CHECK (taker_fee_bps BETWEEN 0 AND 1000),
    refining_base_fee_bps   INTEGER NOT NULL DEFAULT 400 CHECK (refining_base_fee_bps BETWEEN 100 AND 1500),
    collapse_threshold_shd  BIGINT NOT NULL DEFAULT 50000000,
    vault_theme             TEXT NOT NULL DEFAULT 'obsidian_copper',
    market_channel_id       TEXT,
    audit_channel_id        TEXT,
    updated_at_ms           BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    audit_id        TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    actor_user_id   TEXT NOT NULL,
    action          TEXT NOT NULL,
    target_id       TEXT,
    detail_json     TEXT NOT NULL,
    created_at_ms   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_guild_time ON audit_log (guild_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    idempotency_key TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    command_name    TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('in_flight', 'completed', 'failed')),
    response_json   TEXT,
    created_at_ms   BIGINT NOT NULL,
    expires_at_ms   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_idem_expires ON idempotency_keys (expires_at_ms);
`;

const MIGRATION_2_SQL = `
ALTER TABLE jobs_and_streaks ADD COLUMN last_daily_at_ms BIGINT;
CREATE INDEX IF NOT EXISTS idx_ledger_guild_currency ON ledger_entries (guild_id, currency_code);
CREATE INDEX IF NOT EXISTS idx_accounts_guild_currency ON accounts (guild_id, currency_code);
`;

const MIGRATION_3_SQL = `
CREATE TRIGGER IF NOT EXISTS trg_ledger_entries_no_update
BEFORE UPDATE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'ledger_entries is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_ledger_entries_no_delete
BEFORE DELETE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'ledger_entries is append-only');
END;
`;

const MIGRATION_4_SQL = `
ALTER TABLE jobs_and_streaks ADD COLUMN heat_updated_ms BIGINT;
UPDATE jobs_and_streaks SET heat_updated_ms = stamina_updated_ms WHERE heat_updated_ms IS NULL;
`;

export function migrateSqlite(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at_ms BIGINT NOT NULL);',
  );

  const hasVersion = (v: number): boolean =>
    db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(v) !== undefined;

  if (!hasVersion(1)) {
    const applyV1 = db.transaction(() => {
      db.exec(MIGRATION_1_SQL);
      db.prepare('INSERT INTO schema_migrations (version, applied_at_ms) VALUES (?, ?)').run(
        1,
        BigInt(Date.now()),
      );
    });
    applyV1.immediate();
  }

  if (!hasVersion(2)) {
    const applyV2 = db.transaction(() => {
      db.exec(MIGRATION_2_SQL);
      db.prepare('INSERT INTO schema_migrations (version, applied_at_ms) VALUES (?, ?)').run(
        2,
        BigInt(Date.now()),
      );
    });
    applyV2.immediate();
  }

  if (!hasVersion(3)) {
    const applyV3 = db.transaction(() => {
      db.exec(MIGRATION_3_SQL);
      db.prepare('INSERT INTO schema_migrations (version, applied_at_ms) VALUES (?, ?)').run(
        3,
        BigInt(Date.now()),
      );
    });
    applyV3.immediate();
  }

  if (!hasVersion(4)) {
    const applyV4 = db.transaction(() => {
      db.exec(MIGRATION_4_SQL);
      db.prepare('INSERT INTO schema_migrations (version, applied_at_ms) VALUES (?, ?)').run(
        4,
        BigInt(Date.now()),
      );
    });
    applyV4.immediate();
  }
}
