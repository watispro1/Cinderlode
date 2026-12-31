# Cinderlode TypeScript Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebrand Coppervein to **Cinderlode** in-place on a new branch, replace the experimental Blood core with a production-ready **TypeScript (Node.js 22+)** core backed by `better-sqlite3` (WAL + `bigint`), keep the audited Go Ed25519 verifier + Caddy edge proxy, and ship the verified minimal playable loop (`/balance`, `/daily`, `/mine`, `/deposit`, `/withdraw`, `/transfer`, `/audit-supply`).

**Architecture:** External Discord HTTPS traffic terminates at Caddy (TLS 1.3) and passes through the existing static Go `ed25519_verifier` (`edge-proxy/ed25519_verifier/`), which enforces Ed25519 signatures, `±5s` timestamp replay protection, 1 MiB body caps, and 2.5s upstream timeouts before forwarding over loopback HTTP (`127.0.0.1:8080`) to Cinderlode Core (Node.js 22+ TypeScript). Core enforces exact `bigint` integer-only minor-unit math, double-entry ledger invariants inside `BEGIN IMMEDIATE` SQLite WAL transactions (`safeIntegers(true)`), and `idempotency_keys` response caching.

**Tech Stack:** TypeScript 5, Node.js 22+, `better-sqlite3` (WAL + `bigint`), `discord-api-types/v10`, `@discordjs/rest`, `vitest`, `fast-check` (10,000-trial property tests), Go 1.24 (`edge-proxy/ed25519_verifier`), Caddyfile.

**Spec:** [`context.md`](../../../context.md) (updated in Task 1 for Cinderlode branding & TypeScript core runtime)

## Global Constraints

- **Brand:** **Cinderlode** (*"Smelt deep. Trade sharp. Hold the vein."*), official palette: Matte Obsidian `#111315` (`1118997`), Brushed Copper `#C87D4B` (`13139275`), Deep Oxblood `#5E141D` (`6165533`), Warm Off-White `#EAE5DC` (`15394268`).
- **Zero floating-point (`number` floats)** for any currency, fee, wage, reward, balance, or supply calculation — use `bigint` minor units everywhere (`1 SHD = 100 flecks`, `1 BLN = 1,000,000 micro-bars`), with `better-sqlite3` `safeIntegers(true)`.
- **Conservation of Supply:** Every ledger mutation writes `>= 2` balanced `ledger_entries` rows inside one SQLite `BEGIN IMMEDIATE` transaction where `SUM(amount_minor) == 0n` per `currency_code`. Only `system_mint` may go negative.
- **Least-Privilege Discord Posture:** Zero `Administrator` permission anywhere; `/audit-supply` checks only `Manage Server` (`0x20n`).
- **Audited Edge Boundary:** Keep `edge-proxy/ed25519_verifier/` and `edge-proxy/Caddyfile`; Core binds only to loopback (`INTERNAL_BIND`, default `127.0.0.1:8080`).

## Review Focus

1. **Duplicate webhook replay on every mutating command:** Replaying the same Discord `interaction.id` on `/daily`, `/mine`, `/deposit`, `/withdraw`, `/transfer` must return the exact cached `response_json` with zero double-mint, zero double-debit, and zero false cooldown/overheat errors.
2. **Account-currency & cross-guild isolation:** Posting a `SHD` leg to a `BLN` account or mixing `guild_id`s in one transaction must fail closed (`CurrencyMismatch` / `GuildMismatch`) and roll back completely.
3. **Permission gate on `/audit-supply`:** Missing, malformed, or non-`Manage Server` (`0x20n`) permissions must be rejected with an Oxblood error embed without reading supply data; `Manage Server` alone without `Administrator` (`0x8n`) must succeed.
4. **Mining stamina/heat boundaries & overdrafts:** Stamina regenerates `1` per `6m` capped at `100`, heat cools over time, mining at `>90%` heat triggers overheat lockout cleanly, and `/deposit` / `/withdraw` `all` edge cases (empty wallet/bank or full vault) never produce negative balances or exceed vault capacity.
5. **Untrusted input & extreme `bigint` values:** Malformed amounts (`"NaN"`, `"-5"`, `"1.234"` for SHD, `"0"`), huge `bigint` values (`> Number.MAX_SAFE_INTEGER`), and frozen accounts must fail cleanly without throwing unhandled exceptions or losing precision.

---

### Task 1: Rebrand to Cinderlode, Remove Blood Files & Scaffold TypeScript Project

**Files:**
- Delete: `.blood-version`, `package.blood`, `package.lock`, `src/**/*.blood`
- Modify: `context.md` (rebrand Coppervein -> Cinderlode; update runtime spec to Node.js 22+ TypeScript + Go edge-proxy)
- Modify: `edge-proxy/Caddyfile` (update header comment & `CINDERLODE_DOMAIN` env var)
- Modify: `edge-proxy/ed25519_verifier/main.go` (update startup log banner to `cinderlode ed25519_verifier`)
- Modify: `.gitignore` (Node/TS `node_modules/`, `dist/`, `*.db`, `*.db-wal`, `*.db-shm`)
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`

**Interfaces:**
- Produces: Working npm workspace (`npm run typecheck`, `npm test`, `npm run build`) and green Go edge verifier (`go test -race ./...`).

- [ ] **Step 1: Create branch `feat/cinderlode-ts-core`, remove Blood files, and update branding in `context.md` & `edge-proxy/`**

  Remove `.blood-version`, `package.blood`, `package.lock`, `src/**/*.blood` (preserved in `main` git history). Update `context.md`, `edge-proxy/Caddyfile`, `edge-proxy/ed25519_verifier/main.go`, and `.gitignore`.

- [ ] **Step 2: Initialize `package.json`, `tsconfig.json`, `vitest.config.ts` and install dependencies**

  Dependencies: `better-sqlite3`, `discord-api-types`, `@discordjs/rest`.
  DevDependencies: `typescript`, `@types/node`, `@types/better-sqlite3`, `tsx`, `vitest`, `fast-check`.
  Scripts: `typecheck` (`tsc --noEmit`), `build` (`tsc`), `test` (`vitest run`), `start` (`node dist/index.js`), `register-commands` (`tsx scripts/register-commands.ts`).

- [ ] **Step 3: Verify Go verifier tests and `npm run typecheck` pass, then commit**

  Run: `(cd edge-proxy/ed25519_verifier && go test -race ./...) && npm run typecheck`
  Expected: Go `14/14` pass; `tsc --noEmit` exits `0`.
  Commit: `git add -A && git commit -m "chore: pivot repo to Cinderlode TypeScript core (Node 22+) keeping Go edge-proxy"`

---

### Task 2: Pure `bigint` Domain Math, Double-Entry Rules, Economy & Mining

**Files:**
- Create: `src/domain/errors.ts`
- Create: `src/domain/currency.ts`
- Create: `src/domain/ledger.ts`
- Create: `src/domain/economy.ts`
- Create: `src/domain/mining.ts`
- Test: `tests/domain/currency.test.ts`
- Test: `tests/domain/economy.test.ts`
- Test: `tests/domain/mining.test.ts`

**Interfaces:**
- Produces:
  - `Currency = 'SHD' | 'BLN'`, `AccountKind = 'wallet' | 'bank' | 'escrow' | 'syndicate' | 'system_mint' | 'system_sink' | 'system_pool'`
  - `splitFee(amountMinor: bigint, feeBps: number): { netMinor: bigint; feeMinor: bigint }`
  - `formatMinor(currency: Currency, minor: bigint): string` and `parseAmountToMinor(raw: string, currency: Currency): bigint`
  - `validateLegs(legs: readonly LedgerLeg[]): void`
  - `utcDayYYYYMMDD(tsMs: number): number`, `computeDaily(prevDay: number | null, todayDay: number, prevStreak: number)`
  - `vaultCapacity(tier: number): bigint`, `vaultUpgradeCost(nextTier: number): bigint`
  - `hasManageServerPerm(permsDecimal: string | undefined): boolean`
  - `computeMine(input: MineInput): MineOutcome` (pure deterministic stamina regen, heat cooling, overheat lockout `>90%`, ore loot & Shard yield)

- [ ] **Step 1: Write failing unit tests in `tests/domain/currency.test.ts`, `tests/domain/economy.test.ts`, `tests/domain/mining.test.ts`**

  Cover exact `bigint` fee math up to `2n ** 63n - 1n`, `parseAmountToMinor` invalid/precision rejections, `validateLegs` balanced/unbalanced/empty/zero, UTC day rollovers & streak caps (`+5%`/day capped at `+50%`), `hasManageServerPerm` (`"32"` true, `"8"` false, invalid false), and mining stamina regen (`1`/`6m`), heat cooling, overheat lockout (`>90%`), and depths `1..=3`.

- [ ] **Step 2: Run `npm test` to verify RED**

  Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `src/domain/errors.ts`, `currency.ts`, `ledger.ts`, `economy.ts`, `mining.ts`**

  Strict `bigint` integer math only, zero floats, zero Discord or I/O imports.

- [ ] **Step 4: Run `npm run typecheck && npm test` to verify GREEN and commit**

  Expected: All domain unit tests pass, `tsc --noEmit` exits `0`.
  Commit: `git add src/domain/ tests/domain/ && git commit -m "feat(domain): add bigint currency math, double-entry validation, daily/vault rules, and mining engine"`

---

### Task 3: SQLite WAL Store (`better-sqlite3` `bigint`), Migrations & 10,000-Trial Property Tests

**Files:**
- Create: `src/storage/migrations.ts`
- Create: `src/storage/sqlite-store.ts`
- Test: `tests/storage/sqlite-store.test.ts`
- Test: `tests/domain/prop-ledger.test.ts`

**Interfaces:**
- Consumes: `Currency`, `AccountKind`, `LedgerLeg`, `validateLegs`, `splitFee`, `computeDaily`, `computeMine`, `vaultCapacity`, `EconError`, `StoreError` from Task 2.
- Produces:
  - `migrateSqlite(db: Database.Database): void` — enables `WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, creates all 10 tables from `context.md` §4 + `schema_migrations` idempotently.
  - `SqliteLedgerStore` class with `safeIntegers(true)`:
    - `ensureAccount(...)`, `ensureUserAccounts(guildId, userId, nowMs)`
    - `balance(accountId): bigint`, `isFrozen(accountId): boolean`, `setFrozen(accountId, frozen, nowMs)`
    - `getInventory(guildId, userId): InventoryItem[]`
    - `transferAtomic(...)`, `mintAtomic(...)`, `burnAtomic(...)`, `depositAtomic(...)`, `withdrawAtomic(...)`, `claimDailyAtomic(...)`, `mineAtomic(...)` — all executed inside `BEGIN IMMEDIATE` transactions with currency match, guild match, frozen checks, non-negative non-mint invariant, and balanced double-entry legs!
    - `auditSupply(guildId, currency): bigint` — exact `bigint` sum across `ledger_entries` (never float-promoted!).
    - `getCachedResponse(idemKey): string | null` and `saveCachedResponse(idemKey, guildId, commandName, responseJson, nowMs): void`.

- [ ] **Step 1: Write failing integration & 10,000-trial `fast-check` tests in `tests/storage/sqlite-store.test.ts` and `tests/domain/prop-ledger.test.ts`**

  Cover:
  - Idempotent migrations + `PRAGMA journal_mode === 'wal'` + all 10 tables created.
  - Double-entry persistence across DB reopen, currency mismatch (`CurrencyMismatch`), cross-guild (`GuildMismatch`), frozen account rejection (`AccountFrozen`), rollback on error (zero partial rows), `depositAtomic` / `withdrawAtomic` vault cap & `all` edge cases, `claimDailyAtomic` UTC rollover & replay, `mineAtomic` stamina/heat/inventory persistence, and `auditSupply === 0n`.
  - **10,000-trial `fast-check` property tests** (`numRuns: 10_000`) on `splitFee` (up to `2n ** 63n - 1n`) AND randomized multi-account ledger sequences (mint, transfer, self-transfer, deposit, withdraw, burn, freeze/unfreeze, replay) asserting `auditSupply === 0n` and zero negative non-mint balances on every single trial!

- [ ] **Step 2: Run `npm test` to verify RED**

  Expected: FAIL (storage modules not found).

- [ ] **Step 3: Implement `src/storage/migrations.ts` and `src/storage/sqlite-store.ts`**

  Use `db.defaultSafeIntegers(true)` and `db.transaction(...).immediate()` for atomic double-entry mutations.

- [ ] **Step 4: Run `npm run typecheck && npm test` to verify GREEN and commit**

  Expected: All unit, SQLite integration, and 10,000-trial `fast-check` property tests pass.
  Commit: `git add src/storage/ tests/storage/ tests/domain/prop-ledger.test.ts && git commit -m "feat(storage): add better-sqlite3 WAL store, migrations, and 10,000-trial fast-check conservation suite"`

---

### Task 4: Cinderlode Embeds, Playable-Loop Commands, Loopback HTTP Server & Command Registration

**Files:**
- Create: `src/discord/embeds.ts`
- Create: `src/discord/commands.ts`
- Create: `src/discord/interactions.ts`
- Create: `src/server.ts`
- Create: `src/index.ts`
- Create: `scripts/register-commands.ts`
- Test: `tests/discord/commands.test.ts`
- Test: `tests/discord/interactions.test.ts`

**Interfaces:**
- Consumes: `SqliteLedgerStore` (Task 3) and pure domain functions (Task 2).
- Produces:
  - `embedReply({ ephemeral, color, title, description, fields? })` returning `APIInteractionResponse`.
  - `COMMAND_DEFINITIONS` (Discord v10 slash command JSON for `/balance`, `/daily`, `/mine`, `/deposit`, `/withdraw`, `/transfer`, `/audit-supply`).
  - `handleInteraction(payload: unknown, store: SqliteLedgerStore, nowMs: () => number, rngInt?: (max: number) => number): { status: number; body: string }` — handles `PING` (`type: 1`) and `ApplicationCommand` (`type: 2`) with cached `idempotency_keys` replay!
  - `createCoreServer(store: SqliteLedgerStore, opts?)` serving `POST /interactions` and `GET /healthz` on loopback (`INTERNAL_BIND`, default `127.0.0.1:8080`).
  - `scripts/register-commands.ts` using `@discordjs/rest` to sync `COMMAND_DEFINITIONS` to Discord.

- [ ] **Step 1: Write failing tests in `tests/discord/commands.test.ts` and `tests/discord/interactions.test.ts`**

  Cover:
  - Discord `PING` (`{"type":1}`) -> `200 {"type":1}`.
  - Full playable loop via `handleInteraction` + live HTTP server over loopback against real SQLite WAL DB:
    - `/daily` + duplicate webhook replay with same `interaction.id` -> identical cached response, zero double-mint.
    - `/mine` (depth 1–3, overheat lockout, duplicate replay -> identical cached response).
    - `/deposit` (`amount` & `all`, vault cap rejection) and `/withdraw` (`amount` & `all`, empty bank rejection).
    - `/transfer` (`SHD` & `BLN`, self-transfer, invalid amount, duplicate replay).
    - `/balance` (self ephemeral `flags: 64`, other user public `flags: 0`, shows wallet/bank/bullion/escrow/ores).
    - `/audit-supply` (rejected without `Manage Server` `0x20`, passes with `"32"` reporting `SHD drift: 0` & `BLN drift: 0`).
  - `GET /healthz` -> `200 {"status":"ok"}`.

- [ ] **Step 2: Run `npm test` to verify RED**

  Expected: FAIL (discord/server modules not found).

- [ ] **Step 3: Implement `embeds.ts`, `commands.ts`, `interactions.ts`, `server.ts`, `index.ts`, and `scripts/register-commands.ts`**

  Keep command handlers thin; enforce cached-response idempotency for every mutating command using `interaction.id`.

- [ ] **Step 4: Run `npm run typecheck && npm test && npm run build` to verify GREEN and commit**

  Expected: All tests pass, `dist/` compiles cleanly.
  Commit: `git add src/discord/ src/server.ts src/index.ts scripts/register-commands.ts tests/discord/ && git commit -m "feat(discord): add Cinderlode embeds, playable-loop commands, loopback HTTP server, and registration script"`

---

### Task 5: End-to-End Smoke Test (Go Edge Verifier → TypeScript Core) & CI Workflow

**Files:**
- Modify: `scripts/phase0_smoke.sh` -> rename/update to `scripts/smoke.sh` (or keep `scripts/smoke.sh` and remove `scripts/phase0_smoke.sh`)
- Modify: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `dist/index.js` (Task 4) and `edge-proxy/ed25519_verifier/ed25519_verifier` (Task 1).
- Produces: Repeatable end-to-end smoke script verifying `GET /healthz`, `401` on bad/stale Ed25519 signatures, valid signed `PING` `< 100ms`, valid signed `/daily` + duplicate webhook replay with zero double-mint, and clean `SIGTERM` shutdown; plus updated GitHub Actions CI (`ci.yml`) running Node 22 + Go 1.24 + smoke test.

- [ ] **Step 1: Update `scripts/smoke.sh` and `.github/workflows/ci.yml`**

  Replace Blood install/build steps in `.github/workflows/ci.yml` with `actions/setup-node@v4` (Node 22), `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, Go 1.24 `go test -race ./...` + `CGO_ENABLED=0 go build`, and `bash scripts/smoke.sh`.

- [ ] **Step 2: Run full end-to-end verification locally**

  Run:
  ```bash
  npm run typecheck
  npm test
  npm run build
  (cd edge-proxy/ed25519_verifier && go test -race ./... && CGO_ENABLED=0 go build -o ./ed25519_verifier .)
  bash scripts/smoke.sh
  ```
  Expected: All checks pass, `PING` ACK `< 100ms`, `/daily` + duplicate replay idempotent, clean `SIGTERM` exit `0`.

- [ ] **Step 3: Commit Task 5**

  ```bash
  git add -A
  git commit -m "ci: update smoke test and GitHub Actions workflow for Cinderlode TypeScript core"
  ```
