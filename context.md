# Cinderlode — Technical & Architectural Specification (`context.md`)

**Status:** Active Implementation — Frozen 7-Command Minimal Loop (Pre-Launch Verification)
**Brand Name:** **Cinderlode** (*"Smelt deep. Trade sharp. Hold the vein."*)
**Runtime Stack:** TypeScript on Node.js 22+ (`better-sqlite3` WAL + `bigint`, `discord-api-types/v10`, `@discordjs/rest`) behind the audited Go 1.24 `ed25519_verifier` + Caddy TLS 1.3 edge sidecar.
**Monetization Model:** Zero Pay-to-Win (pure skill, time, strategy, and guild coordination; cosmetic-only vault themes)
**Discord Permission Posture:** Least-Privilege, **NO `Administrator` permission**

---

## 1. Identity & Branding

| Attribute | Specification |
| --- | --- |
| **Bot Name** | **Cinderlode** |
| **Tagline** | *"Smelt deep. Trade sharp. Hold the vein."* |
| **Core Theme** | Underground minting, subterranean bullion smelting, live shifting market veins, and cooperative guild syndicates. Industrial, restrained, high-contrast — zero cartoon bloat. |
| **Visual Style Direction** | Clean architectural metalcraft. Avoid noisy gradients, author/contributor tags, or cluttered badge strips on embeds and banners. |

### 1.1 Official Color Palette

| Token | Name | Hex | Discord Decimal | Usage |
| --- | --- | --- | --- | --- |
| `--cl-obsidian` | **Matte Obsidian** | `#111315` | `1118997` | Default embed accent, dark canvas, neutral cards |
| `--cl-copper` | **Brushed Copper** | `#C87D4B` | `13139275` | Primary brand accent, mining/smelting/bullion embeds, active state |
| `--cl-oxblood` | **Deep Oxblood** | `#5E141D` | `6165533` | Alerts, errors, destructive confirmations, future heist/collapse events |
| `--cl-offwhite` | **Warm Off-White** | `#EAE5DC` | `15394268` | High-contrast text, typography highlights, stamped iconography |

---

## 2. Production Architecture

Cinderlode separates **untrusted internet ingress** from **economic state mutation**:

```text
Discord Interactions Webhook (HTTPS TLS 1.3)
        │
        ▼
┌──────────────────────────────────────────────────────┐
│ Caddy 2 (TLS 1.3 termination, path allowlist)        │
│   Allows ONLY /interactions and /healthz             │
└──────────────────────────┬───────────────────────────┘
                           │
                           ▼
┌──────────────────────────────────────────────────────┐
│ Go 1.24 ed25519_verifier (zero external deps)        │
│   • Verifies X-Signature-Ed25519 (stdlib ed25519)    │
│   • Enforces ±5s X-Signature-Timestamp replay window │
│   • Caps body size (1 MiB) & concurrency (32)        │
│   • 2.5s upstream timeout (Discord 3s ACK budget)    │
└──────────────────────────┬───────────────────────────┘
                           │ plain HTTP (internal/loopback only)
                           ▼
┌──────────────────────────────────────────────────────┐
│ Cinderlode Core (Node.js 22+ TypeScript)             │
│   • Pure bigint domain math (zero floats)            │
│   • Atomic idempotency_keys + double-entry ledger    │
│   • better-sqlite3 (WAL, safeIntegers, BEGIN IMMED.) │
└──────────────────────────────────────────────────────┘
```

### 2.1 Repository Layout

```text
.
├── src/
│   ├── domain/
│   │   ├── errors.ts          # Typed EconError & StoreError classes
│   │   ├── currency.ts        # SHD/BLN bigint minor units, splitFee, checked math, formatting
│   │   ├── ledger.ts          # AccountKind, LedgerLeg, validateLegs (zero-sum invariant)
│   │   ├── economy.ts         # Daily streak stipend & transfer fee helpers
│   │   └── mining.ts          # Stamina regen, heat/overheat, deterministic ore roll
│   ├── storage/
│   │   ├── migrations.ts      # Idempotent SQLite WAL schema (10 tables + schema_migrations)
│   │   └── sqlite-store.ts    # Atomic BEGIN IMMEDIATE ledger + guild-scoped idempotency
│   ├── discord/
│   │   ├── embeds.ts          # Cinderlode palette embed builders
│   │   ├── commands.ts        # 7 live commands + COMMAND_DEFINITIONS
│   │   └── interactions.ts    # PING + slash dispatcher with replay-cached responses
│   ├── server.ts              # Loopback HTTP server (/healthz, /interactions)
│   └── index.ts               # Entrypoint with graceful SIGTERM/SIGINT drain
├── edge-proxy/
│   ├── Caddyfile              # TLS 1.3 reverse proxy (/interactions, /healthz only)
│   ├── Dockerfile             # Static Go 1.24 ed25519_verifier image
│   └── ed25519_verifier/      # Audited Go stdlib Ed25519 verifier + -race tests
├── scripts/
│   ├── register-commands.ts   # Registers COMMAND_DEFINITIONS via @discordjs/rest
│   └── smoke.sh               # End-to-end Core + Verifier + replay smoke harness
├── tests/                     # Vitest unit, integration, and 10k-trial fast-check suites
├── Dockerfile                 # Multi-stage Node 22 slim image for Cinderlode Core
├── docker-compose.yml         # Single-VPS production stack (caddy + verifier + core)
└── .env.example               # Required runtime environment variables
```

---

## 3. Core Economy & Double-Entry Ledger Invariants

### 3.1 Dual-Tier Integer Currency Model

**Hard Invariant:** Floating-point arithmetic (`number` floats) is **strictly banned** for all currency, fee, tax, reward, and capacity math. Every monetary value uses exact `bigint` minor units in TypeScript and signed 64-bit `INTEGER` columns read with `defaultSafeIntegers(true)` in SQLite.

| Currency | Code | Precision | Role |
| --- | --- | --- | --- |
| **Shards** | `SHD` | `1 SHD = 100 flecks` (`1250n` → `12.50 SHD`) | Circulating wallet & vault currency for daily stipends, transfers, and fees. |
| **Bullion** | `BLN` | `1 BLN = 1,000,000 micro-bars` (`1_000_000n` → `1.0000 BLN`) | Scarce reserve asset reserved for refining and market trading (deferred vertical). |

### 3.2 Conservation & Safety Rules

1. **Zero-Sum Double-Entry:** Every mutation writes at least 2 `ledger_entries` rows under a single `tx_id` where `SUM(amount_minor) == 0n` per `currency_code`.
2. **System Treasury Accounts:** Minting debits `system:faucet_mint`; burning credits `system:sink_burn`. Only `system_mint` accounts are permitted to hold a negative balance.
3. **Pre-Balance Validation:** Every write verifies `guild_id`, `currency_code`, and `is_frozen === 0` before checking balances or vault capacities.
4. **Atomic Idempotency:** Mutating interactions execute ledger writes and `idempotency_keys` inserts inside the same SQLite `BEGIN IMMEDIATE` transaction. Duplicate Discord webhook retries for the same `(guild_id, interaction_id)` return the cached response without double-spending.
5. **Exact Fee Conservation:** `splitFee(amount, feeBps, minFeeMinor)` computes `rawFee = (amount * BigInt(feeBps)) / 10000n`, enforces `minFeeMinor` when `feeBps > 0`, requires `amount > fee`, and sets `net = amount - fee`, guaranteeing `net + fee === amount` across all inputs.

---

## 4. Live Minimal Loop (Currently Implemented & Frozen)

**Global Permission Rule:** Zero `Administrator` permissions anywhere. Only `/audit-supply` restricts access via Discord's `Manage Server` permission (`0x20` / `"32"`).

| Command | Status | Behavior |
| --- | --- | --- |
| `/balance [user]` | **Live** | Shows Wallet `SHD`, Vault `SHD` (with capacity), `BLN`, escrow, and ore inventory. |
| `/daily` | **Live** | Rolling 24-hour Shard stipend (`100.00 SHD` base) with `+5%`/day streak bonus after day 1 (reaching the `+50%` cap on **day 11**; streak preserved within a 48-hour window). |
| `/mine [depth]` | **Live** | Spends Vein Stamina (max 100, regens 1 per 6m), tracks Pickaxe Heat (overheat `>90%`), extracts raw ore (`Copper Ore`, `Iron Slag`, `Deep Quartz`, `Oxblood Core`) into inventory. |
| `/deposit <amount>` | **Live** | Moves `SHD` from Wallet to Vault subject to Vault capacity (`all` supported). |
| `/withdraw <amount>` | **Live** | Moves `SHD` from Vault to Wallet (`all` supported). |
| `/transfer <user> <currency> <amount>` | **Live** | Transfers `SHD` or `BLN` between players with a `1%` fee (`TRANSFER_FEE_BPS = 100`, minimum `1` minor unit) burned to `system:sink_burn`. Self-transfers are rejected. |
| `/audit-supply` | **Live** | (`Manage Server` only; uses deferred Discord response) Independently verifies account balance zero-sum, ledger entry zero-sum, per-transaction zero-sum, account-to-ledger reconciliation, non-mint non-negativity, and ledger references for `SHD` and `BLN`. |

### 4.1 Hard Stability Gate

> **Feature Freeze Rule:** Do **not** expand scope beyond the 7 commands above until a private test instance has run live for at least **one week** with **zero conservation failures** (`/audit-supply` clean) and **zero double-spend** on replayed Discord interactions.

---

## 5. Deferred Roadmap (Post-Stability Verticals)

The SQLite schema (`src/storage/migrations.ts`) already provisions forward-compatible tables (`inventories`, `market_orders`, `syndicates`, `syndicate_members`, `guild_config`, `audit_log`), but these verticals are **intentionally unimplemented** until the 7-command loop clears the stability gate. Build strictly one vertical at a time, in order:

1. **Smelting & Refining (`/smelt`, `/inventory`):** Convert mined ores + Shard fuel into refined Shards/Bullion with a dynamic refining fee (`4%–15%` based on 7-day Bullion velocity).
2. **Vault Upgrades (`/vault upgrade`):** Progressive bank capacity tiers with quadratic Shard burn (`250_00 * t * t` flecks).
3. **Player Limit-Order Market (`/market`):** Escrowed limit orders (`0.5%` maker / `2.5%` taker burn). Highest-risk financial surface; requires dedicated property-based fuzzing before launch.
4. **Future Verticals:** Role-based `/work`, guild `/contract` bounties, cooperative Syndicates, cosmetic vault themes, and the weekly top-5% Vein Collapse deflationary levy.

---

## 6. Operational & Security Posture

- **SQLite Durability:** `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `PRAGMA synchronous = NORMAL`.
- **Online Backups:** Use SQLite `VACUUM INTO '/backups/cinderlode-YYYYMMDD-HH.db'` (never copy a live `.db` file without its `-wal`/`-shm` companion files).
- **Network Isolation:** In Docker Compose, only Caddy publishes ports `80`/`443`. Both `ed25519_verifier` and `cinderlode-core` live on an internal Docker network with no host port exposure.
- **Verification Suite:** Every PR must pass `npm run typecheck`, `npm test` (including 10,000-trial `fast-check` conservation tests), `npm run build`, `go test -race ./...`, and `bash scripts/smoke.sh`.

---

## Appendix: Historical Note (Archived Blood Prototype)

An early Phase 0–1 research prototype (preserved in git history through commit `2d6ffc3`) explored implementing the core ledger in `anomalyco/blood` v0.0.25. Because Blood is pre-alpha with no backward-compatibility guarantees before 1.0 and unaudited cryptography/TLS, the project pivoted to TypeScript on Node.js 22+ while keeping the audited Go 1.24 Ed25519 verifier, Caddy TLS 1.3 edge sidecar, and exact integer double-entry ledger architecture.
