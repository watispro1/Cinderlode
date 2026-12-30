# Phase 1: Core Ledger & Domain Math Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement Coppervein's integer-only currency math (`SHD`/`BLN` with `uint.U128` widening), double-entry ledger invariants, linear `TxGuard`, `LedgerStore` capability service with `MemLedgerStore` and `bsqlite` WAL adapters, full 10-table SQL schema migrations, and a 10,000-iteration `std.Tape` / `verify.property` conservation test suite.

**Architecture:** All domain math lives in `src/domain/` with zero Discord or I/O imports. Storage is abstracted behind a Blood `service LedgerStore` in `src/effects/store.blood` backed by a linear `TxGuard` (`src/storage/tx_guard.blood`) that the compiler forces every code path to consume via `commit` or `rollback`. Production/integration tests use `bsqlite` in WAL mode (`src/storage/bsqlite_store.blood`) with portable ANSI SQL migrations (`src/storage/migrations.blood`); deterministic unit and 10,000-trial property tests use `MemLedgerStore` + `std.sys.Clock.Fixed`.

**Tech Stack:** `anomalyco/blood` v0.0.25, `uint` (128-bit unsigned integer arithmetic), `bsqlite` (SQLite 3 WAL mode), `verify` (`verify.property` + `std.Tape` shrinking).

**Spec:** [`context.md`](../../../context.md) (Sections 2, 4, 5, 7, 9)

## Global Constraints

- Pinned to **`anomalyco/blood` v0.0.25** (`.blood-version` = `0.0.25`, `package.blood` `toolchain: "0.0.25"`).
- **Zero floating-point (`f32`/`f64`)** for any currency, fee, tax, reward, or price calculation. Balances are signed `i64` minor units; intermediate multiplication/division uses `uint.U128`.
- **Conservation of Supply:** Every transaction writes `>= 2` balanced `ledger_entries` rows where `SUM(amount_minor) == 0` per `currency_code`. Only `system_mint` accounts may have negative balances; all other accounts maintain `balance_minor >= 0`.
- **NO-TOUCH-INDEX Rule:** Do **not** modify `src/main.blood` or `edge-proxy/Caddyfile` in Phase 1.
- **One Feature = One Module:** Zero Discord imports inside `src/domain/`.
- **Zero Unaudited Blood Crypto/TLS:** Never import `std.crypto`, `pkg/tls`, `pkg/jwt`, or `pkg/secp256k1`.

## Review Focus

1. **`i64` overflow at extreme values (`i64.MAX` / `i64.MIN`):** `split_fee(i64.MAX, 9_999)` must compute exact floor division via `uint.U128` without overflowing; `checked_add_i64` / `checked_sub_i64` must fail with `.Overflow` instead of trapping or wrapping.
2. **Zero/negative amounts & self-transfers:** `amount_minor <= 0` must be rejected; self-transfer (`from_acct == to_acct`) with a fee must still enforce `available >= amount_minor`, charge the fee cleanly, and conserve total supply.
3. **Frozen account enforcement:** Any transfer debiting or crediting a frozen account (`is_frozen == true`) must fail with `.AccountFrozen` and leave all balances and `ledger_entries` untouched.
4. **Idempotency key replay:** Replaying `transfer_atomic` with an already-committed `idempotency_key` must never double-debit or double-credit; balances remain identical and total supply stays conserved.
5. **Unbalanced batches & mid-transaction SQLite rollback:** A `TxBatch` whose legs do not sum to `0` per currency, or a failure mid-transaction in `bsqlite`, must roll back cleanly via linear `TxGuard` so zero partial `ledger_entries` rows persist.

---

### Task 1: Phase 1 Dependencies, Domain Errors & Integer Currency Math

**Files:**
- Modify: `package.blood` (add `uint`, `bsqlite`, and test dep `verify`)
- Update: `package.lock` (via `blood pkg lock`)
- Create: `src/domain/errors.blood`
- Create: `src/domain/currency.blood`
- Test: `src/domain/currency_tests.blood`

**Interfaces:**
- Produces:
  - `coppervein.domain.EconErr` enum: `NegativeAmount`, `ZeroAmount`, `Overflow`, `FeeExceedsAmount`, `InsufficientFunds { available: i64, required: i64 }`, `AccountFrozen { account_id: str }`, `UnbalancedBatch { currency_code: str, drift: i64 }`, `EmptyBatch`.
  - `coppervein.domain.StoreErr` enum: `AccountNotFound { account_id: str }`, `DuplicateIdempotencyKey { key: str }`, `TxNotActive`, `DbError { message: str }`.
  - `coppervein.domain.Currency` enum: `Shards`, `Bullion` with `Currency.code(c: Currency) -> str` (`"SHD"` / `"BLN"`).
  - `coppervein.domain.FeeSplit` struct: `{ net_minor: i64, fee_minor: i64 }`.
  - `coppervein.domain.split_fee(amount_minor: i64, fee_bps: u32) -> FeeSplit fails { EconErr }`.
  - `coppervein.domain.checked_add_i64(a: i64, b: i64) -> i64 fails { EconErr }` and `checked_sub_i64(a: i64, b: i64) -> i64 fails { EconErr }`.
  - `coppervein.domain.format_minor(currency: Currency, minor: i64) -> str` (`1250` SHD -> `"12.50 SHD"`, `1_000_000` BLN -> `"1.0000 BLN"`).

- [ ] **Step 1: Add `uint`, `bsqlite`, and `verify` (test_dep) to `package.blood` and lock**

  Add `Dep { name: "uint", source: .Blood }`, `Dep { name: "bsqlite", source: .Blood, caps: [.Clock, .Fs, .Stdio] }`, and `test_deps: [Dep { name: "verify", source: .Blood }]` to `package.blood`. Run `blood pkg lock` and verify zero crypto/TLS grants were added.

- [ ] **Step 2: Write failing unit tests in `src/domain/currency_tests.blood`**

  Cover:
  - `split_fee` normal cases (`10_000` at `250` bps -> `fee=250, net=9_750`; floor rounding `101` at `50` bps -> `fee=0, net=101`; `0` bps -> `fee=0, net=amount`; `10_000` bps -> `fee=amount, net=0`).
  - `split_fee` boundary & Review Focus #1: `split_fee(std.i64.MAX, 9_999)` succeeds with exact `net + fee == std.i64.MAX` (proves `uint.U128` widening without overflow).
  - `split_fee` errors: negative amount -> `.NegativeAmount`, `fee_bps > 10_000` -> `.FeeExceedsAmount`.
  - `checked_add_i64` / `checked_sub_i64`: `std.i64.MAX + 1` -> `.Overflow`, `std.i64.MIN - 1` -> `.Overflow`, valid signed sums succeed.
  - `format_minor`: `SHD` (`0`, `5`, `1250`, `-1250`) and `BLN` (`0`, `1_000_000`, `1_234_567`).

- [ ] **Step 3: Run `blood test` to verify RED**

  Run: `blood test -k currency`
  Expected: FAIL (unbound `split_fee` / `Currency`).

- [ ] **Step 4: Implement `src/domain/errors.blood` and `src/domain/currency.blood`**

  Implement exact signatures above using `uint.U128` for `(amount * fee_bps) / 10_000` with explicit bounds checks and zero floats.

- [ ] **Step 5: Verify GREEN (`blood check` + `blood test`) and commit**

  Run: `blood check && blood test`
  Expected: `ok: check`, all currency tests pass.
  Commit: `git add package.blood package.lock src/domain/errors.blood src/domain/currency.blood src/domain/currency_tests.blood && git commit -m "feat(phase-1): add integer currency math and domain error types"`

---

### Task 2: Linear `TxGuard`, Double-Entry Ledger Rules, `LedgerStore` Service & `MemLedgerStore`

**Files:**
- Create: `src/storage/tx_guard.blood`
- Create: `src/domain/ledger.blood`
- Create: `src/effects/store.blood`
- Test: `src/domain/ledger_tests.blood`

**Interfaces:**
- Consumes: `Currency`, `FeeSplit`, `EconErr`, `StoreErr`, `split_fee`, `checked_add_i64` from Task 1.
- Produces:
  - `coppervein.storage.TxGuard` (`linear struct TxGuard { pub tx_id: str, pub idempotency_key: str }`) — constructed by store `begin`, consumed exactly once by `commit(move tx)` or `rollback(move tx)`.
  - `coppervein.domain.AccountKind` enum: `Wallet`, `Bank`, `Escrow`, `Syndicate`, `SystemMint`, `SystemSink`, `SystemPool` with `AccountKind.code(...) -> str` and `AccountKind.allows_negative(...) -> bool` (`true` only for `.SystemMint`).
  - `coppervein.domain.LedgerLeg` struct: `{ account_id: str, currency: Currency, amount_minor: i64, reason_code: str }`.
  - `coppervein.domain.validate_legs(legs: [LedgerLeg]) -> () fails { EconErr }` — verifies `legs.len >= 2`, every leg has `amount_minor != 0`, and `SUM(amount_minor) == 0` for each currency (`SHD`, `BLN`).
  - `coppervein.effects.LedgerStore` service:
    - `ensure_account(guild_id: str, account_id: str, owner_user_id: Option<str>, kind: AccountKind, currency: Currency, ts_ms: i64) -> () fails { StoreErr }`
    - `set_frozen(account_id: str, frozen: bool, ts_ms: i64) -> () fails { StoreErr }`
    - `is_frozen(account_id: str) -> bool fails { StoreErr }`
    - `balance(account_id: str) -> i64 fails { StoreErr }`
    - `has_idempotency_key(idem_key: str) -> bool fails { StoreErr }`
    - `begin(tx_id: str, idem_key: str) -> coppervein.storage.TxGuard fails { StoreErr }`
    - `append_leg(mut tx: coppervein.storage.TxGuard, guild_id: str, leg: LedgerLeg, actor_user_id: Option<str>, ts_ms: i64) -> () fails { EconErr, StoreErr }`
    - `commit(move tx: coppervein.storage.TxGuard) -> () fails { EconErr, StoreErr }`
    - `rollback(move tx: coppervein.storage.TxGuard) -> ()`
    - `audit_supply(guild_id: str, currency: Currency) -> i64 fails { StoreErr }` (returns `SUM(ledger_entries.amount_minor)` — must be `0`).
  - `coppervein.effects.MemLedgerStore` layer implementing `LedgerStore` for fast deterministic unit & property tests.
  - `coppervein.domain.transfer_atomic(...) -> FeeSplit needs { LedgerStore, std.sys.Clock } fails { EconErr, StoreErr }` (with `errdefer LedgerStore.rollback(move tx)` consuming linear `TxGuard` on every error path!).
  - `coppervein.domain.mint_atomic(...) -> ()` and `burn_atomic(...) -> ()` using `system_mint` / `system_sink` double-entry legs.

- [ ] **Step 1: Write failing unit tests in `src/domain/ledger_tests.blood`**

  Cover:
  - `validate_legs`: balanced 2-leg & 3-leg batches pass; empty/single-leg -> `.EmptyBatch`; zero-amount leg -> `.ZeroAmount`; unbalanced sum -> `.UnbalancedBatch`.
  - `transfer_atomic` on `MemLedgerStore` + `Clock.Fixed`:
    - Normal transfer with fee: `from -= gross`, `to += net`, `sink += fee`, `audit_supply == 0`.
    - Insufficient funds: fails `.InsufficientFunds`, `TxGuard` rolled back, balances unchanged.
    - Review Focus #2: zero/negative amount rejected; self-transfer (`from == to`) with fee succeeds when `available >= gross`, deducts only `fee` net from `from`, credits `sink`, and `audit_supply == 0`.
    - Review Focus #3: frozen `from` or frozen `to` account fails `.AccountFrozen`, balances unchanged.
    - Review Focus #4: replaying `transfer_atomic` with same `idempotency_key` does NOT double-debit or double-credit; balances unchanged and `audit_supply == 0`.

- [ ] **Step 2: Run `blood test` to verify RED**

  Run: `blood test -k ledger`
  Expected: FAIL (unbound `validate_legs`, `transfer_atomic`, `MemLedgerStore`).

- [ ] **Step 3: Implement `src/storage/tx_guard.blood`, `src/domain/ledger.blood`, and `src/effects/store.blood`**

  Use `linear struct TxGuard` so Blood's ownership checker statically guarantees every `begin` ends in `commit(move tx)` or `rollback(move tx)`. Implement `MemLedgerStore` with staged pending legs per active transaction so `rollback` discards uncommitted changes atomically and `commit` validates `validate_legs` + `balance >= 0` (except `SystemMint`) + records `idempotency_key`.

- [ ] **Step 4: Verify GREEN (`blood check` + `blood test`) and commit**

  Run: `blood check && blood test`
  Expected: `ok: check`, all currency + ledger tests pass.
  Commit: `git add src/storage/tx_guard.blood src/domain/ledger.blood src/effects/store.blood src/domain/ledger_tests.blood && git commit -m "feat(phase-1): add linear TxGuard, double-entry ledger, and MemLedgerStore"`

---

### Task 3: Portable SQL Schema Migrations & `bsqlite` WAL Store Adapter

**Files:**
- Create: `src/storage/migrations.blood`
- Create: `src/storage/bsqlite_store.blood`
- Test: `src/storage/bsqlite_store_tests.blood`

**Interfaces:**
- Consumes: `TxGuard`, `LedgerStore`, `AccountKind`, `LedgerLeg`, `Currency`, `EconErr`, `StoreErr`, `validate_legs` from Tasks 1–2.
- Produces:
  - `coppervein.storage.migrate_bsqlite(mut db: bsqlite.Db) -> () fails { StoreErr }` — enables `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`, creates `schema_migrations`, and applies Migration 1 creating all tables & indexes from `context.md` Section 4 (`accounts`, `ledger_entries`, `inventories`, `market_orders`, `jobs_and_streaks`, `guilds`, `syndicate_members`, `guild_config`, `audit_log`, `idempotency_keys`) idempotently.
  - `coppervein.storage.BsqliteStore` layer implementing `coppervein.effects.LedgerStore` over a `bsqlite.Db` handle with real SQLite `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` transactions tied to linear `TxGuard`.

- [ ] **Step 1: Write failing integration tests in `src/storage/bsqlite_store_tests.blood`**

  Using `std.r#test.TempDir` (cleaning up temp DB files):
  - `migrate_bsqlite` is idempotent (running twice succeeds) and creates all 10 tables from `context.md` §4 plus `schema_migrations`, with WAL mode enabled.
  - `transfer_atomic` through `provide { BsqliteStore, Clock.Fixed }`:
    - Persists balanced `ledger_entries` rows and updated `accounts.balance_minor` across reopen; `audit_supply == 0`.
    - Review Focus #3: frozen account fails `.AccountFrozen` and writes zero `ledger_entries`.
    - Review Focus #4: duplicate `idempotency_key` replay leaves balances and `ledger_entries` count unchanged.
    - Review Focus #5: insufficient funds / unbalanced batch rolls back SQLite transaction cleanly (zero partial rows in `ledger_entries`, unchanged `accounts`).

- [ ] **Step 2: Run `blood test` to verify RED**

  Run: `blood test -k bsqlite`
  Expected: FAIL (unbound `migrate_bsqlite` / `BsqliteStore`).

- [ ] **Step 3: Implement `src/storage/migrations.blood` and `src/storage/bsqlite_store.blood`**

  Use parameterized `bsqlite` queries (zero SQL string interpolation for user values!), `BEGIN IMMEDIATE` on `begin`, `COMMIT` on `commit` (after `validate_legs` + updating `accounts` + recording `idempotency_keys`), and `ROLLBACK` on `rollback`.

- [ ] **Step 4: Verify GREEN (`blood check` + `blood test`) and commit**

  Run: `blood check && blood test`
  Expected: `ok: check`, all unit + `bsqlite` integration tests pass.
  Commit: `git add src/storage/migrations.blood src/storage/bsqlite_store.blood src/storage/bsqlite_store_tests.blood && git commit -m "feat(phase-1): add portable SQL schema migrations and bsqlite WAL store"`

---

### Task 4: 10,000-Trial `std.Tape` / `verify.property` Conservation Suite & CI Gate

**Files:**
- Create: `src/domain/prop_ledger_tests.blood`

**Interfaces:**
- Consumes: `split_fee`, `transfer_atomic`, `mint_atomic`, `burn_atomic`, `MemLedgerStore`, `LedgerStore.audit_supply` from Tasks 1–2.
- Produces: Phase 1 exit-criteria property tests running **10,000 trials** via `verify.property(seed:, trials: 10_000)` + `std.Tape` proving:
  1. `split_fee` exactness across random `amount_minor` (up to `i64.MAX`) and `fee_bps` (`0..=10_000`): `fee >= 0`, `net >= 0`, `fee <= amount`, `net + fee == amount`.
  2. Multi-account randomized sequences (mints, transfers with fees, self-transfers, burns, frozen-account attempts, and duplicate `idempotency_key` replays) across 10,000 trials:
     - `SUM(all ledger_entries) == 0` (`audit_supply == 0`) after every step
     - Zero negative balances on all non-mint accounts (`alice`, `bob`, `charlie`, `sink`)
     - Total circulating + burned == total minted at all times.

- [ ] **Step 1: Write `src/domain/prop_ledger_tests.blood`**

  Include both `verify.property(seed: 1, trials: 10_000)` tests for fee math and multi-account ledger sequences, plus a `(seed: u64, mut random: std.Tape)` test compatible with `blood test --replay`.

- [ ] **Step 2: Run full Phase 1 verification (`blood check`, `blood test`, release build, crypto guard, smoke test)**

  Run:
  ```bash
  blood check
  blood test
  BLOOD_CPU=generic blood build --release -o ./coppervein
  bash scripts/phase0_smoke.sh
  ```
  Expected: `ok: check`, all tests pass including 10,000 property iterations with `0` conservation violations and `0` negative balances, release binary builds with zero unaudited crypto/TLS symbols, Phase 0 smoke still passes.

- [ ] **Step 3: Commit Task 4**

  ```bash
  git add src/domain/prop_ledger_tests.blood
  git commit -m "test(phase-1): add 10,000-trial verify.property and std.Tape ledger conservation tests"
  ```
