# Cinderlode (formerly Coppervein) — Technical & Architectural Specification (`context.md`)

**Status:** Active Implementation (TypeScript Core + Audited Go Edge Proxy)
**Brand Name:** **Cinderlode** (*"Smelt deep. Trade sharp. Hold the vein."*)
**Target Runtime Language:** TypeScript on Node.js 22+ (`better-sqlite3` WAL + `bigint`, `discord-api-types/v10`, `@discordjs/rest`) behind the audited Go 1.24 Ed25519 verifier + Caddy TLS 1.3 edge sidecar.
**Monetization Model:** Zero Pay-to-Win (pure skill, time, strategy, and guild coordination; cosmetic-only vault themes)
**Discord Permission Posture:** Least-Privilege, **NO `Administrator` permission**

> **Runtime Pivot Note (Dec 2026):** The initial Phase 0–1 prototype validated the double-entry ledger invariants in `anomalyco/blood` v0.0.25 (preserved in git history). For long-term stability, Discord ecosystem velocity, and zero pre-alpha toolchain rewrite risk, Cinderlode Core is implemented in TypeScript (Node.js 22+) while preserving the exact integer-only (`bigint`) ledger invariants and the audited Go + Caddy edge security sidecar.

---

## 0. Historical Reference (`anomalyco/blood` v0.0.25 Prototype Notes)

Before writing a single line of implementation code, every contributor and coding agent MUST adhere strictly to the verified realities of **`anomalyco/blood` v0.0.25** ([release notes](https://newreleases.io/project/github/anomalyco/blood/release/v0.0.25), [Blood deep dive](https://flaviocopes.com/blood/)).

### 0.1 Pre-Alpha Caveats & Architectural Mitigations

| **Pre-Alpha Caveat (`anomalyco/blood` v0.0.25)** | **Impact on Coppervein** | **Mandatory Architectural Mitigation** |
| --- | --- | --- |
| **Unaudited Cryptography & TLS** (`std.crypto`, `pkg/crypto`, `pkg/bls`, `pkg/jwt`, `pkg/kzg`, `pkg/merkle`, `pkg/secp256k1`, `pkg/tls`) | Cannot safely terminate Discord Gateway WSS, REST HTTPS, or verify Ed25519 interaction signatures directly inside Blood in production. | Place **Coppervein Core** behind an audited **Edge Security Sidecar** (Caddy or nginx terminating TLS 1.3 + a tiny audited Ed25519 verifier using `libsodium`/OpenSSL via C proxy or `ffi`). Core speaks plain HTTP/WS over loopback/Unix socket only. |
| **No Backward Compatibility Before 1.0** | Upcoming releases (e.g. `v0.0.26+` — [GitHub Releases](https://github.com/anomalyco/blood/releases)) can break syntax, stdlib, and `@derive` APIs. | Pin toolchain version in repo config (`.blood-version` / CI container). Run `blood rewrite` only in isolated upgrade branches gated by full `blood test` + `verify` suites. |
| **Known Ownership Checker Gaps** | Edge cases in complex borrow/view graphs can trigger false rejections or unsound holes (v0.0.25 patched loop-body `view_escapes` \#8147). | Keep domain structs flat and value-oriented; avoid deep self-referential graphs or nested mutable view chains; rely on explicit `move` transfers and double-entry SQL invariants as a second safety net. |
| **External Dependencies Cannot Use `std.Unsafe`** | Third-party packages are sandboxed by capability grants (`test_caps` in v0.0.25 \#8143). | Keep all optional C FFI (if ever used) isolated in a single local `ffi` package with explicit audit comments. Never pull unaudited crypto crates. |

### 0.2 Syntax & Feature Disambiguation (`anomalyco/blood` vs `jkindrix/blood`)

| **Feature** | **`anomalyco/blood` v0.0.25 (USE THIS)** | **`jkindrix/blood` (DO NOT USE)** |
| --- | --- | --- |
| Effect / Service Declaration | `needs { std.sys.Fs, std.sys.Clock }` | `/ {Logger}` |
| Effect Handling / Wiring | `provide { std.sys.MemFs } { ... }` (compile-time resolved) | `deep handler ... with H handle { ... }` |
| Effect Invocation | Direct service calls (`std.sys.Clock.now()`) | `perform Logger.log(x)` / `resume(v)` |
| Ownership Passing | `f(x)` (borrow), `f(mut x)` (exclusive mut), `f(move x)` (move) | Region/generational runtime checks |
| Error Propagation | `fails { MyErr }` and `?` | Effect-based `setjmp`/`longjmp` |
| Enum Variant Syntax | Leading dot `.Failed(code)` inside `match` | `Shape.Circle(r)` |
| Concurrency | Structured: `scope`, `fork`, `all`, `race`, `with_timeout` | Raw thread spawn/join only |
| Toolchain | `blood new`, `blood check`, `blood test`, `verify`, `blood guide`, `BLOOD_CPU=generic` | Separate LLVM 18 research CLI |

### 0.3 Core `anomalyco/blood` v0.0.25 Features Leveraged by Coppervein

- **Zero-GC Ownership Without Lifetimes:** `f(x)` read-only borrow, `f(mut x)` exclusive mutable borrow, `f(move x)` ownership transfer.
- **Linear Types:** Resources such as `std.os.Fd`, database transaction guards (`TxGuard`), and spawned `Task` handles MUST be consumed exactly once. Dropping a lock, connection, or gateway task on an error path is a compile-time error. Pair with `defer` and `errdefer`.
- **Compile-Time Capability Injection:** `needs { ... }` declares external dependencies; `provide { ... }` swaps them cleanly between production (`std.sys.Fs`, `std.sys.Clock`, `http.Call`) and deterministic test suites (`std.sys.MemFs`, `std.sys.Clock.Fixed`, `Env.Test`, `std.tasks.Tasks.Deterministic`, `http.Call.Loopback`).
- **Errors & Pattern Matching:** Typed `fails { ... }` with `?` propagation and exhaustive `match` using `.Variant` syntax.
- **String Interpolation & Derives:** `$var` and `${expr}` interpolation; `@derive` for JSON, CLI, and unified client/server routing via `@derive(http.Api)`.
- **Built-in Batteries:** `http`, `sql`, `bsqlite` (SQLite), `pg` (Postgres), `redis`, `kv`, `toml`, `yaml`, `csv`, `regex`, `otel`, `metrics`, `std.compress`.
- **Verification Toolchain:** Sub-second incremental `blood check`, `blood test` with `std.Tape` property-based shrinking and `--replay` tokens, and `verify` finite model checking.


---

## 1. Identity & Branding

| **Attribute** | **Specification** |
| --- | --- |
| **Bot Name** | **Coppervein** |
| **Tagline** | *"Smelt deep. Trade sharp. Hold the vein."* |
| **Core Theme** | Underground minting, subterranean bullion smelting, live shifting market veins, and cooperative guild syndicates. Industrial, tactile, high-contrast — zero cartoon bloat. |
| **Visual Style Direction** | Clean, restrained, architectural metalcraft. Avoid noisy "AI-glow" gradients, author/contributor tags, or cluttered badge strips on embeds and banners. |

### 1.1 Official Color Palette

| **Token** | **Name** | **Hex** | **Discord Decimal** | **Usage** |
| --- | --- | --- | --- | --- |
| `--cv-obsidian` | **Matte Obsidian** | `#111315` | `1118997` | Default embed accent, dark canvas, neutral cards |
| `--cv-copper` | **Brushed Copper** | `#C87D4B` | `13139275` | Primary brand accent, mining/smelting/bullion embeds, active state |
| `--cv-oxblood` | **Deep Oxblood** | `#5E141D` | `6165533` | Alerts, heist outcomes, vein collapses, destructive confirmations |
| `--cv-offwhite` | **Warm Off-White** | `#EAE5DC` | `15394268` | High-contrast text, typography highlights, stamped iconography |

### 1.2 Logo & Banner Specifications (Already Generated)

- **Logo (Avatar):** Minimal geometric brushed-copper hexagonal ingot / split vein mark set against a matte obsidian background (`#111315`) with crisp warm off-white (`#EAE5DC`) edge speculars. High legibility down to 32x32 px Discord avatar scale.
- **Banner (Profile / Docs Header):** Wide dark matte-obsidian strata texture cut horizontally by a single refined copper ore seam with subtle oxblood shadow depth — zero text clutter, zero marketing badges.


---

## 2. Core Economy Design & Anti-Inflation Math

Coppervein runs a **zero pay-to-win**, closed-loop dual-tier economy designed to stay balanced over multi-year server lifespans without wiping casual players.

### 2.1 Dual-Tier Currency Model (Integer Minor Units Only)

**Invariant:** Floating-point arithmetic (`f32`/`f64`) is **strictly banned** for all currency, tax, fee, reward, and price calculations. All balances are stored as signed 64-bit integers (`i64`) representing minor units, with intermediate multiplication/division performed in `u128` / `i128` using explicit checked casts.


| **Currency** | **Symbol / Code** | **Precision** | **Backing & Role** |
| --- | --- | --- | --- |
| **Shards** | `SHD` | Integer minor units (`1 SHD = 100 flecks`, displayed as `12.50 SHD` or integer-formatted `1,250 flecks`) | Primary circulating wallet & bank currency for jobs, daily rewards, fees, repairs, and market bids. |
| **Bullion** | `BLN` | Integer whole ingots (`1 BLN = 1,000,000 micro-bars` internal precision, displayed as `1.0000 BLN`) | Scarce, refined prestige & reserve asset minted by smelting raw ore + paying dynamic refining fees; tradable on the live order book. |

### 2.2 Sources (Faucets)

| **Source Command** | **Mechanic** | **Anti-Inflation / Rate Control** |
| --- | --- | --- |
| `/mine` | Spend **Vein Stamina** (`100` max, regens `1` per `6m`) to extract raw ore (`Copper Ore`, `Iron Slag`, `Deep Quartz`, `Oxblood Core`). Generates **Pickaxe Heat** (`0–100%`). | Overheating (`>90%`) forces a cool-down or risks ore loss. Higher tiers require tool repairs. |
| `/daily` | Guaranteed base stipend + **streak multiplier** (`+5%` per day, capped at **`+50%` at day 10**). | **Soft cap:** streak bonus decays gently after day 30 unless the player holds active smelting/contract activity. |
| `/work` | Role-based jobs (`Assayer`, `Cart Runner`, `Furnace Tech`, `Vault Guard`) with **XP & skill tiering** (Levels 1–20). | Cooldown per shift (`1h`); wage scales logarithmically (`base + floor(sqrt(level) * k)`) rather than exponentially. |
| `/contract` | Rotating daily & weekly **guild/server bounties** (e.g., *"Deliver 40 Copper Ore to the Foundry"*). | Fixed global reward pool per server cycle; rewards shrink proportionally if over-farmed. |
| `/smelt` | Converts raw ore + Shard fuel cost into refined **Shards** or **Bullion**. | Dynamic **Refining Fee** scales with current server Bullion velocity to deter runaway minting. |

### 2.3 Sinks (Deflationary Controls)

1. **Progressive Bank Vault Upgrades:** Each tier expands deposit capacity with quadratic Shard cost (`cost(t) = 250_00 * t * t` flecks).
1. **Dynamic Refining Fees:** Base `4%` fee on `/smelt`, climbing up to `15%` when 7-day Bullion minting exceeds the guild's target band.
1. **Live Market Listing & Taker Taxes:** Maker fee `0.5%` (non-refundable on cancel after grace window), taker fee `2.5%`, burned directly to the **Sink Account** (`treasury:sink`).
1. **Pickaxe Durability & Heat Repair:** Tools degrade per `/mine` swing; repair costs scale with tool tier.
1. **Heist Bail & Fines:** Failed `/rob` or `/heist` attempts levy a `10%–25%` fine (minimum floor) transferred to `treasury:sink` + victim restitution.
1. **Cosmetic Server Vault Themes:** Purely visual embed accent/icon unlocks purchased with burned Shards/Bullion (zero stat advantage).
1. **Weekly Vein-Collapse Deflationary Reset:**
    - Every Sunday at `00:00 UTC`, an automated **Vein Collapse** checks *only* accounts exceeding the **Top 5% Wealth Threshold** (minimum floor: `500,000 SHD` equivalent).
    - Excess above the threshold incurs a marginal **Over-Pressure Levy** (`3%` on band 1, `7%` on band 2, `12%` on band 3) burned to `treasury:sink` — partially recycled (`25%`) into the next week's `/contract` bounty pool.
    - **Casual players below the threshold are NEVER wiped or taxed.**

### 2.4 Double-Entry Ledger & Exact Integer Math Rules

- **Rule 1 — Conservation of Supply:** Every mutation writes **at least two balanced `ledger_entries` rows** (one negative debit, one positive credit) under a single `tx_id` where `SUM(amount_minor) == 0` for each `currency_code`.
- **Rule 2 — System Treasury Accounts:** Minting debits `system:faucet_mint`; burning credits `system:sink_burn`; escrow locks move funds from `user:<id>:wallet` to `user:<id>:escrow`. Nothing appears or vanishes out of thin air.
- **Rule 3 — Overflow-Safe Percentage Math:**


```
fee = floor((amount_u128 * fee_bps_u128) / 10_000_u128)
assert fee <= amount
net = amount - fee
```


- **Rule 4 — Idempotency:** Every mutating command derives or receives an `idempotency_key` (e.g. `discord_interaction_id`). Replayed webhooks return the cached outcome with zero double-spend.


---

## 3. Complete Slash Command Surface

**Global Permission Rule:** Coppervein requires **zero `Administrator` permissions**. Required Discord bot permissions: `Send Messages`, `Embed Links`, `Read Message History`, `Use External Emojis` (optional), `View Channel`.

### 3.1 Core & Banking

| **Command** | **Purpose** | **Cooldown** | **Response Mode** | **User Permission** |
| --- | --- | --- | --- | --- |
| `/balance [user]` | View Shard wallet, bank vault, Bullion, and escrow lock balances | `5s` | Ephemeral (self) / Public (other) | Everyone |
| `/deposit <amount\|all>` | Move Shards from wallet into protected bank vault | `3s` | Ephemeral | Everyone |
| `/withdraw <amount\|all>` | Move Shards from bank vault to wallet | `3s` | Ephemeral | Everyone |
| `/transfer <user> <currency> <amount>` | Atomic peer-to-peer transfer with confirmation button for large sums | `10s` | Public (receipt) | Everyone |
| `/vault upgrade\|theme` | Upgrade bank vault tier or apply cosmetic vault theme | `10s` | Ephemeral | Everyone |
| `/ledger [limit]` | Inspect personal immutable journal entries | `15s` | Ephemeral | Everyone |

### 3.2 Mining & Smelting

| **Command** | **Purpose** | **Cooldown** | **Response Mode** | **User Permission** |
| --- | --- | --- | --- | --- |
| `/mine [depth]` | Mine raw ore; consumes stamina, builds heat, wears pickaxe | `12s` | Public (compact) | Everyone |
| `/smelt <recipe> <qty>` | Refine raw ore into Shards or Bullion minus dynamic fee | `8s` | Ephemeral | Everyone |
| `/daily` | Claim daily Shard stipend with streak bonus | `24h` (UTC reset) | Ephemeral | Everyone |
| `/work [shift]` | Execute role-based job shift for wages + XP | `1h` | Ephemeral | Everyone |
| `/gear repair\|inspect` | View or repair pickaxe durability and furnace heat | `10s` | Ephemeral | Everyone |
| `/inventory` | View ores, tools, shields, and contract tokens | `5s` | Ephemeral | Everyone |
| `/contract list\|claim` | View rotating bounties and turn in completed deliveries | `10s` | Public (claim) / Ephemeral (list) | Everyone |

### 3.3 Live Market & Trading

| **Command** | **Purpose** | **Cooldown** | **Response Mode** | **User Permission** |
| --- | --- | --- | --- | --- |
| `/market book [pair]` | Display top-5 aggregated bids/asks (e.g. `BLN/SHD`, `ORE/SHD`) | `5s` | Public | Everyone |
| `/market buy <pair> <price> <qty>` | Place limit buy order (locks Shards in escrow) | `5s` | Ephemeral | Everyone |
| `/market sell <pair> <price> <qty>` | Place limit sell order (locks Bullion/ore in escrow) | `5s` | Ephemeral | Everyone |
| `/market cancel <order_id>` | Cancel open order and release escrowed funds atomically | `5s` | Ephemeral | Everyone |
| `/market history [pair]` | Recent fills, VWAP, and 24h volume sparkline summary | `10s` | Public | Everyone |

### 3.4 Social & Risk (Opt-Out Shields Included)

| **Command** | **Purpose** | **Cooldown** | **Response Mode** | **User Permission** |
| --- | --- | --- | --- | --- |
| `/rob <user>` | Attempt wallet-only steal (respects victim opt-out shield!) | `45m` | Public | Everyone |
| `/heist start\|join` | Cooperative multi-member vault run against NPC target vault | `4h` | Public | Everyone |
| `/duel <user> <stake>` | Opt-in wagered duel; both parties confirm before escrow lock | `2m` | Public | Everyone |
| `/shield on\|off\|status` | **Permanent opt-out toggle** from `/rob` (disables outgoing `/rob` too) | `24h` | Ephemeral | Everyone |

### 3.5 Guild Syndicates

| **Command** | **Purpose** | **Cooldown** | **Response Mode** | **User Permission** |
| --- | --- | --- | --- | --- |
| `/syndicate create <name>` | Found a player syndicate with shared treasury vault | `1h` | Public | Everyone |
| `/syndicate info [name]` | View syndicate tier, members, vault balance, active contract | `10s` | Public | Everyone |
| `/syndicate deposit <amount>` | Donate Shards to syndicate treasury | `15s` | Public | Member |
| `/syndicate invite <user>` | Invite a member to the syndicate | `30s` | Ephemeral | Officer+ |
| `/syndicate leave` | Leave current syndicate | `1h` | Ephemeral | Member |

### 3.6 Admin & Server Economy Config

| **Command** | **Purpose** | **Cooldown** | **Response Mode** | **User Permission** |
| --- | --- | --- | --- | --- |
| `/config show` | View active guild tax rates, caps, channels, collapse schedule | `10s` | Ephemeral | `Manage Server` |
| `/config tax <key> <bps>` | Adjust maker/taker/refining tax bps within safe bounds | `10s` | Ephemeral | `Manage Server` |
| `/config channel <type> <channel>` | Pin market log, heist feed, or weekly collapse digest channel | `10s` | Ephemeral | `Manage Server` |
| `/config freeze <user> <reason>` | Freeze suspicious account for alt/exploit review (logged) | `5s` | Ephemeral | `Manage Server` |
| `/config unfreeze <user>` | Restore frozen account (logged) | `5s` | Ephemeral | `Manage Server` |

### 3.7 Diagnostics

| **Command** | **Purpose** | **Cooldown** | **Response Mode** | **User Permission** |
| --- | --- | --- | --- | --- |
| `/status` | Bot uptime, gateway shard latency, DB mode, queue depth | `15s` | Ephemeral | Everyone |
| `/audit-supply` | Live conservation check: `SUM(ledger_entries) == 0` per currency | `60s` | Ephemeral | `Manage Server` |


---

## 4. Data Model & Ledger Schema (`pg` & `bsqlite` Compatible)

The schema uses portable ANSI SQL conventions supported cleanly by both Blood's built-in `pg` (PostgreSQL, recommended for multi-guild production) and `bsqlite` (SQLite WAL mode, ideal for single-VPS / low-RAM deployments and tests).


```
-- 1. ACCOUNTS (materialized balance cache; ledger_entries is source of truth)
CREATE TABLE accounts (
    account_id      TEXT PRIMARY KEY,          -- e.g. 'g:123:u:456:wallet', 'g:123:system:sink_burn'
    guild_id        TEXT NOT NULL,
    owner_user_id   TEXT,                      -- NULL for system / guild treasury accounts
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
CREATE INDEX idx_accounts_guild_user ON accounts (guild_id, owner_user_id);
-- 2. LEDGER_ENTRIES (append-only double-entry journal; NEVER UPDATE OR DELETE)
CREATE TABLE ledger_entries (
    entry_id        TEXT PRIMARY KEY,          -- ULID / monotonic ID
    tx_id           TEXT NOT NULL,             -- Groups balanced debit/credit legs
    guild_id        TEXT NOT NULL,
    account_id      TEXT NOT NULL REFERENCES accounts(account_id),
    currency_code   TEXT NOT NULL CHECK (currency_code IN ('SHD', 'BLN')),
    amount_minor    BIGINT NOT NULL CHECK (amount_minor <> 0),
    reason_code     TEXT NOT NULL,             -- 'mine', 'smelt', 'transfer', 'tax', 'collapse', ...
    actor_user_id   TEXT,
    idempotency_key TEXT NOT NULL,
    created_at_ms   BIGINT NOT NULL
);
CREATE INDEX idx_ledger_tx ON ledger_entries (tx_id);
CREATE INDEX idx_ledger_account_time ON ledger_entries (account_id, created_at_ms DESC);
CREATE UNIQUE INDEX idx_ledger_idem_account ON ledger_entries (idempotency_key, account_id, reason_code);
-- 3. INVENTORIES (ores, tools, durability, consumables)
CREATE TABLE inventories (
    guild_id        TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    item_code       TEXT NOT NULL,             -- 'ore_copper', 'ore_quartz', 'pickaxe_t2', ...
    quantity        BIGINT NOT NULL CHECK (quantity >= 0),
    durability      INTEGER,                   -- NULL for stackable commodities
    meta_json       TEXT NOT NULL DEFAULT '{}',
    updated_at_ms   BIGINT NOT NULL,
    PRIMARY KEY (guild_id, user_id, item_code)
);
-- 4. MARKET_ORDERS (price-time priority order book with escrow linkage)
CREATE TABLE market_orders (
    order_id        TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    pair            TEXT NOT NULL,             -- 'BLN/SHD', 'ORE_COPPER/SHD'
    side            TEXT NOT NULL CHECK (side IN ('bid', 'ask')),
    price_minor     BIGINT NOT NULL CHECK (price_minor > 0),
    qty_initial     BIGINT NOT NULL CHECK (qty_initial > 0),
    qty_remaining   BIGINT NOT NULL CHECK (qty_remaining >= 0 AND qty_remaining <= qty_initial),
    escrow_locked   BIGINT NOT NULL CHECK (escrow_locked >= 0),
    status          TEXT NOT NULL CHECK (status IN ('open', 'partial', 'filled', 'cancelled')),
    created_at_ms   BIGINT NOT NULL,
    updated_at_ms   BIGINT NOT NULL
);
CREATE INDEX idx_orders_book ON market_orders (guild_id, pair, side, status, price_minor, created_at_ms);
-- 5. JOBS_AND_STREAKS (per-user progression, stamina, heat, shield opt-out)
CREATE TABLE jobs_and_streaks (
    guild_id            TEXT NOT NULL,
    user_id             TEXT NOT NULL,
    job_role            TEXT NOT NULL DEFAULT 'assayer',
    job_level           INTEGER NOT NULL DEFAULT 1,
    job_xp              BIGINT NOT NULL DEFAULT 0,
    daily_streak        INTEGER NOT NULL DEFAULT 0,
    last_daily_day_utc  INTEGER,               -- YYYYMMDD integer
    vein_stamina        INTEGER NOT NULL DEFAULT 100 CHECK (vein_stamina BETWEEN 0 AND 100),
    pickaxe_heat        INTEGER NOT NULL DEFAULT 0 CHECK (pickaxe_heat BETWEEN 0 AND 100),
    stamina_updated_ms  BIGINT NOT NULL,
    rob_shield_enabled  INTEGER NOT NULL DEFAULT 0,
    shield_changed_ms   BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
);
-- 6. GUILDS (player syndicates)
CREATE TABLE guilds (
    syndicate_id    TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,             -- Discord server ID
    name            TEXT NOT NULL,
    leader_user_id  TEXT NOT NULL,
    tier            INTEGER NOT NULL DEFAULT 1,
    treasury_acct   TEXT NOT NULL REFERENCES accounts(account_id),
    created_at_ms   BIGINT NOT NULL,
    UNIQUE (guild_id, name)
);
CREATE TABLE syndicate_members (
    syndicate_id    TEXT NOT NULL REFERENCES guilds(syndicate_id),
    user_id         TEXT NOT NULL,
    role            TEXT NOT NULL CHECK (role IN ('leader', 'officer', 'member')),
    joined_at_ms    BIGINT NOT NULL,
    PRIMARY KEY (syndicate_id, user_id)
);
-- 7. GUILD_CONFIG (per-Discord-server economy policy & channels)
CREATE TABLE guild_config (
    guild_id                TEXT PRIMARY KEY,
    maker_fee_bps           INTEGER NOT NULL DEFAULT 50 CHECK (maker_fee_bps BETWEEN 0 AND 500),
    taker_fee_bps           INTEGER NOT NULL DEFAULT 250 CHECK (taker_fee_bps BETWEEN 0 AND 1000),
    refining_base_fee_bps   INTEGER NOT NULL DEFAULT 400 CHECK (refining_base_fee_bps BETWEEN 100 AND 1500),
    collapse_threshold_shd  BIGINT NOT NULL DEFAULT 50000000, -- 500,000.00 SHD in flecks
    vault_theme             TEXT NOT NULL DEFAULT 'obsidian_copper',
    market_channel_id       TEXT,
    audit_channel_id        TEXT,
    updated_at_ms           BIGINT NOT NULL
);
-- 8. AUDIT_LOG (immutable admin/security event trail)
CREATE TABLE audit_log (
    audit_id        TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    actor_user_id   TEXT NOT NULL,
    action          TEXT NOT NULL,             -- 'config_tax', 'freeze', 'vein_collapse', ...
    target_id       TEXT,
    detail_json     TEXT NOT NULL,
    created_at_ms   BIGINT NOT NULL
);
CREATE INDEX idx_audit_guild_time ON audit_log (guild_id, created_at_ms DESC);
-- 9. IDEMPOTENCY_KEYS (webhook/interaction replay protection)
CREATE TABLE idempotency_keys (
    idempotency_key TEXT PRIMARY KEY,
    guild_id        TEXT NOT NULL,
    command_name    TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('in_flight', 'completed', 'failed')),
    response_json   TEXT,
    created_at_ms   BIGINT NOT NULL,
    expires_at_ms   BIGINT NOT NULL
);
CREATE INDEX idx_idem_expires ON idempotency_keys (expires_at_ms);
```


---

## 5. Blood Project Architecture & Folder Layout

```
coppervein/
├── .blood-version                 # Pinned to 0.0.25
├── Blood.toml                     # Package manifest & pinned deps
├── edge-proxy/                    # Audited TLS 1.3 + Ed25519 sidecar (NOT Blood crypto)
│   ├── Caddyfile                  # Reverse proxy for Discord Interactions & health
│   └── ed25519_verifier/          # Tiny audited libsodium/OpenSSL webhook verifier
├── src/
│   ├── main.blood                 # Production entrypoint (provide { ... } wiring)
│   ├── domain/
│   │   ├── currency.blood         # Shard/Bullion newtypes, i128 overflow-safe math
│   │   ├── ledger.blood           # Double-entry JournalEntry, TxBatch, invariant checks
│   │   ├── mining.blood           # Stamina, heat, ore loot tables, tool durability
│   │   ├── market.blood           # Order, Pair, Fill, price-time matching rules
│   │   ├── syndicate.blood        # Syndicate roles, treasury permissions
│   │   └── errors.blood           # Exhaustive CopperveinErr enum (.InsufficientFunds etc.)
│   ├── effects/
│   │   ├── store.blood            # LedgerStore capability trait (pg / bsqlite / InMem)
│   │   ├── clock.blood            # Clock wrapper (std.sys.Clock / Clock.Fixed)
│   │   ├── rng.blood              # Deterministic RNG wrapper backed by std.Tape / OS seed
│   │   └── discord_api.blood      # http.Call wrapper for REST + Loopback test double
│   ├── discord/
│   │   ├── interactions.blood     # @derive(http.Api) HTTP interactions router
│   │   ├── gateway.blood          # Gateway shard runner (via audited local WS proxy)
│   │   ├── commands.blood         # Slash command schema & dispatcher
│   │   ├── ratelimit.blood        # Per-route Discord bucket limiter
│   │   └── embeds.blood           # Branded Coppervein embed builder (#111315/#C87D4B/#5E141D)
│   ├── storage/
│   │   ├── tx_guard.blood         # Linear TxGuard (commit or rollback consumed exactly once)
│   │   ├── bsqlite_store.blood    # SQLite WAL adapter (single-VPS / low-RAM)
│   │   └── pg_store.blood         # PostgreSQL adapter (multi-guild scale)
│   ├── engine/
│   │   ├── matcher.blood          # Atomic limit-order matching engine
│   │   ├── vein_collapse.blood    # Weekly deflationary levy job
│   │   └── contracts.blood        # Rotating server/guild bounty scheduler
│   └── observability/
│       ├── telemetry.blood        # otel traces & metrics counters/histograms
│       └── health.blood           # /healthz, /readyz, /metrics endpoints
└── tests/
    ├── prop_ledger.blood          # std.Tape property tests (supply conservation, >= 0)
    ├── prop_market.blood          # std.Tape order-book escrow invariants
    ├── det_concurrency.blood      # Tasks.Deterministic race tests (/transfer, /rob, fill)
    └── verify_escrow.blood        # verify finite model checking on order/escrow FSM
```
### 5.1 Blood v0.0.25 Reference Code Sketches

**Note:** Syntax below follows verified `anomalyco/blood` v0.0.25 conventions (`needs`/`provide`, `f(mut x)`, `f(move x)`, `fails`, `?`, `.Variant` matching, `$var` interpolation, `std.Tape`). Always validate against `blood check` and `blood guide` in your pinned v0.0.25 toolchain.

#### A. Domain Types & Overflow-Safe Fee Math (`src/domain/currency.blood`)

```
enum Currency {
    Shards,
    Bullion,
}
struct FeeSplit {
    net_minor: i64,
    fee_minor: i64,
}
enum EconErr {
    NegativeAmount,
    Overflow,
    FeeExceedsAmount,
    InsufficientFunds(i64),
}
fn split_fee(amount_minor: i64, fee_bps: u32) -> FeeSplit fails { EconErr } {
    if amount_minor < 0 {
        fail .NegativeAmount
    }
    if fee_bps > 10_000 {
        fail .FeeExceedsAmount
    }
    let amt_w: u128 = amount_minor as u128
    let bps_w: u128 = fee_bps as u128
    let fee_w: u128 = (amt_w * bps_w) / 10_000_u128
    let fee_i64: i64 = fee_w as i64
    FeeSplit {
        net_minor: amount_minor - fee_i64,
        fee_minor: fee_i64,
    }
}
```
#### B. Capability Boundaries (`src/effects/store.blood`)

```
struct LedgerLeg {
    account_id: str,
    currency: Currency,
    amount_minor: i64,   // debit < 0, credit > 0
    reason_code: str,
}
// Linear transaction guard: MUST be consumed exactly once via commit() or rollback()
linear struct TxGuard {
    tx_id: str,
    active: bool,
}
fn transfer_atomic(
    guild_id: str,
    from_acct: str,
    to_acct: str,
    sink_acct: str,
    currency: Currency,
    amount_minor: i64,
    fee_bps: u32,
    idem_key: str,
) -> FeeSplit
    needs { LedgerStore, std.sys.Clock }
    fails { EconErr, StoreErr }
{
    let split = split_fee(amount_minor, fee_bps)?
    let mut tx: TxGuard = LedgerStore.begin(idem_key)?
    errdefer LedgerStore.rollback(move tx)
    let available = LedgerStore.balance_for_update(tx, from_acct, currency)?
    if available < amount_minor {
        fail .InsufficientFunds(available)
    }
    let ts = std.sys.Clock.now_ms()
    LedgerStore.append_leg(mut tx, LedgerLeg {
        account_id: from_acct, currency: currency,
        amount_minor: -amount_minor, reason_code: "transfer_out",
    }, ts)?
    LedgerStore.append_leg(mut tx, LedgerLeg {
        account_id: to_acct, currency: currency,
        amount_minor: split.net_minor, reason_code: "transfer_in",
    }, ts)?
    if split.fee_minor > 0 {
        LedgerStore.append_leg(mut tx, LedgerLeg {
            account_id: sink_acct, currency: currency,
            amount_minor: split.fee_minor, reason_code: "transfer_fee",
        }, ts)?
    }
    LedgerStore.commit(move tx)?
    split
}
```
#### C. Unified Interactions API Derive (`src/discord/interactions.blood`)

```
@derive(http.Api)
trait InteractionsApi {
    @post("/interactions")
    fn handle(req: InteractionPayload) -> InteractionReply fails { ApiErr }
    @get("/healthz")
    fn health() -> HealthStatus
}
```
#### D. Property-Based Conservation Test with `std.Tape` (`tests/prop_ledger.blood`)

```
test "transfers conserve total supply and never go negative" (seed: u64, mut random: std.Tape) {
    provide {
        MemLedgerStore,
        std.sys.Clock.Fixed(1_767_000_000_000),
    } {
        let initial_alice: i64 = random.pick(10_000) as i64
        let amount: i64 = random.pick(12_000) as i64
        let fee_bps: u32 = random.pick(500) as u32
        MemLedgerStore.seed("g:1:u:a:wallet", .Shards, initial_alice)
        MemLedgerStore.seed("g:1:u:b:wallet", .Shards, 0)
        MemLedgerStore.seed("g:1:system:sink_burn", .Shards, 0)
        let res = transfer_atomic(
            "g:1", "g:1:u:a:wallet", "g:1:u:b:wallet", "g:1:system:sink_burn",
            .Shards, amount, fee_bps, "idem-$seed"
        )
        let a = MemLedgerStore.balance("g:1:u:a:wallet", .Shards)
        let b = MemLedgerStore.balance("g:1:u:b:wallet", .Shards)
        let s = MemLedgerStore.balance("g:1:system:sink_burn", .Shards)
        assert a >= 0
        assert b >= 0
        assert s >= 0
        assert a + b + s == initial_alice
    }
}
```


---

## 6. Discord Integration & Security Architecture

### 6.1 Audited Edge Sidecar Pattern (Mitigating Unaudited Blood Crypto/TLS)

```
Discord Servers
   │  HTTPS POST /interactions (Ed25519 signed)
   │  WSS Gateway Events (TLS 1.3)
   ▼
┌───────────────────────────────────────────┐
│  Edge Security Sidecar (Audited Binaries) │
│  • Caddy / nginx: TLS 1.3 termination     │
│  • Ed25519 verifier (libsodium/OpenSSL)   │
│  • Local WSS→WS bridge for Gateway shards │
│  • Rejects invalid sig / stale timestamp  │
└───────────────────┬───────────────────────┘
                    │  Plain HTTP / WS on 127.0.0.1 (Docker private net only)
                    ▼
┌───────────────────────────────────────────┐
│  Coppervein Core (Blood v0.0.25 native)   │
│  • Interactions router (@derive(http.Api))│
│  • Double-entry ledger + Order matcher    │
│  • Zero unaudited crypto/TLS in prod path │
└───────────────────┬───────────────────────┘
                    ▼
          bsqlite (WAL)  OR  pg (Postgres)
```
### 6.2 Security & Anti-Abuse Controls

1. **Ed25519 Signature & Timestamp Replay Window:** Edge verifier validates `X-Signature-Ed25519` and `X-Signature-Timestamp` (rejecting requests older than `5s` skew) before forwarding to Coppervein Core.
1. **Interactions-First + Optional Gateway Runner:** Slash commands execute via HTTP interactions for near-zero idle memory and clean horizontal restarts. A lightweight Gateway shard task runs only if presence/guild-member cache events are enabled.
1. **Discord Rate-Limit Buckets:** Token-bucket limiter keyed by `(major_route, guild_id)` honoring `X-RateLimit-Remaining` and `X-RateLimit-Reset-After` headers with jittered exponential backoff on `429`.
1. **Atomic Idempotent Execution:** Every mutating command inserts `idempotency_keys(status='in_flight')` inside the same DB transaction or before executing; duplicate webhook retries return cached `response_json` cleanly.
1. **Anti-Alt & Anti-Duplication Guards:**
    - New Discord accounts (`< 7 days` old) receive reduced `/daily` and cannot receive large `/transfer` bursts without cooldown.
    - Circular transfer velocity detector flags `A -> B -> A` wash trading to `audit_log`.
    - Zero `Administrator` permission requirement prevents guild-wide privilege escalation.


---

## 7. Verification, Testing & Model Checking Strategy

| **Layer** | **Blood Tool / Mechanism** | **What It Proves** |
| --- | --- | --- |
| **Incremental Type/Ownership Check** | `blood check` | Fast sub-second CI feedback; zero linear-resource leaks (`TxGuard`, `std.os.Fd`, `Task`). |
| **Property-Based Economy Tests** | `blood test` + `std.Tape` (`--replay`) | Across thousands of shrunk random sequences: total supply conservation (`SUM(entries) == 0`), no negative balances, fee split exactness (`net + fee == gross`), idempotency under replay. |
| **Deterministic Concurrency Tests** | `provide { std.tasks.Tasks.Deterministic }` + `race` / `all` | Simultaneous `/transfer`, `/rob`, and market-order fill races never double-spend or deadlock; reproducible failure seeds. |
| **Finite Model Checking** | `verify` library | Exhaustively explores reachable state space of the **Order-Book & Escrow FSM** (`open -> partial -> filled |
| **Edge Proxy Contract Tests** | `http.Call.Loopback` + external proxy test | Verifies invalid Ed25519 signatures return `401`, valid `PING` returns type `1`, and timeouts respond with deferred ACK under `2.5s`. |


---

## 8. Deployment, Hosting & Runbook

### 8.1 Low-RAM Single-VPS Container Layout

Designed to run comfortably on modest single-VPS or small container hosts (`256 MB – 512 MB` RAM baseline using `bsqlite` WAL mode; `1 GB+` RAM recommended when adding PostgreSQL):


- **Container 1 (`edge`):** Caddy (`~15–25 MB` RAM) + static `ed25519_verifier` (`~5 MB` RAM).
- **Container 2 (`coppervein`):** Native Blood binary compiled with `BLOOD_CPU=generic` for broad x86_64/VPS CPU compatibility (`~15–40 MB` RAM idle with `bsqlite`).
- **Storage Volume:** Persistent volume mounted for `/data/coppervein.db` (SQLite WAL + SHM files) or external managed PostgreSQL URL.

### 8.2 Build Command & Environment Variables

```
# Build portable native binary for older/shared VPS CPUs
BLOOD_CPU=generic blood build --release
# Required runtime env (injected via secrets manager — never committed)
DISCORD_APP_ID=...
DISCORD_PUBLIC_KEY=...           # Consumed by edge verifier only
DISCORD_BOT_TOKEN=...            # Used via audited outbound TLS proxy
DB_MODE=bsqlite                  # 'bsqlite' | 'pg'
DB_URL=/data/coppervein.db
INTERNAL_BIND=127.0.0.1:8080
METRICS_BIND=127.0.0.1:9090
```
### 8.3 Backup, WAL Recovery & Observability

- **SQLite WAL Backups:** Hourly online snapshot via `VACUUM INTO '/backups/coppervein-YYYYMMDD-HH.db'` compressed with `std.compress` and retained 14 days. Never copy live `.db` without accounting for `-wal`.
- **Health & Metrics:**
    - `GET /healthz` — liveness (`200 OK`).
    - `GET /readyz` — checks DB ping + last supply-conservation check.
    - `GET /metrics` — Prometheus-compatible counters/histograms from Blood `metrics` + `otel` exporter (`cv_commands_total`, `cv_ledger_tx_ms`, `cv_supply_drift_count`).
- **Graceful Shutdown:** On `SIGTERM`, structured `scope` stops accepting new HTTP interactions, waits with `with_timeout(15s)` for in-flight `TxGuard` commits to finish, **consumes every spawned linear `Task` handle cleanly**, checkpoints SQLite WAL, and exits `0`.


---

## 9. Phased Build Roadmap (Phases 0–6)

| **Phase** | **Scope** | **Exit Criteria / Measurable Acceptance Checks** |
| --- | --- | --- |
| **Phase 0: Toolchain & Edge Spike** | Pin `anomalyco/blood v0.0.25`, `blood new`, build `edge-proxy` (TLS + Ed25519 verifier), verify `BLOOD_CPU=generic` binary runs on Linux container. | `401` on bad Ed25519 sig; Discord `PING` ACK `< 100ms`; `blood check` green in CI. |
| **Phase 1: Core Ledger & Domain Math** | Implement `currency.blood`, `ledger.blood`, `tx_guard.blood`, `bsqlite_store.blood`, `MemLedgerStore`, schema migrations. | 10,000 `std.Tape` property iterations pass with `0` conservation violations and `0` negative balances. |
| **Phase 2: Core Economy & Commands** | Wire `/balance`, `/deposit`, `/withdraw`, `/transfer`, `/vault`, `/daily`, `/work`, `/ledger`, `/status`, `/audit-supply`. | All commands idempotent on duplicate webhook delivery; `/audit-supply` returns `drift = 0`. |
| **Phase 3: Mining, Smelting & Contracts** | Add `mining.blood`, `/mine`, `/smelt`, `/gear`, `/inventory`, `/contract`, dynamic refining fee curve. | Stamina regen & heat lockout verified under `Clock.Fixed`; fee bounds never exceed `15%`. |
| **Phase 4: Live Market & Model Checking** | Build `matcher.blood` order book, `/market *` commands, escrow locks, and `verify_escrow.blood`. | `verify` proves zero stuck escrow across bounded states; `Tasks.Deterministic` race tests pass. |
| **Phase 5: Social, Syndicates & Deflation** | Add `/rob`, `/heist`, `/duel`, permanent `/shield`, `/syndicate *`, `/config *`, and weekly `vein_collapse.blood`. | Opt-out shield blocks `/rob` 100%; casual players below wealth threshold untouched by collapse. |
| **Phase 6: Production Hardening & Launch** | Load test rate limits, wire `otel`/`metrics` dashboards, configure automated compressed WAL backups, run 7-day staging soak. | Zero linear-task leaks on `SIGTERM`; clean backup restore drill verified; zero `Administrator` perms in invite URL. |

### 9.1 Strict Anti-Bloat & Protected File Guardrails

1. **NO-TOUCH-INDEX Rule:** Once entrypoint, bootstrap, or primary routing files (`src/main.blood`, `edge-proxy/Caddyfile`, or any future `index.*` web dashboard file) exist and are working, **never overwrite, rename, delete, or restructure them** without explicit, per-change owner approval. Add features via dedicated domain/command modules hooked into existing extension points.
1. **One Feature = One Module:** Keep slash command handlers thin; business math belongs strictly in `src/domain/` with zero Discord imports.
1. **Zero Unaudited Crypto Creep:** Any PR attempting to import `std.crypto`, `pkg/tls`, `pkg/jwt`, or `pkg/secp256k1` directly into the production request path MUST be rejected in review until upstream Blood publishes an independent security audit.
1. **No Feature Bloat Before Phase 4 Exit:** No gacha boxes, pet systems, stock sims, or web dashboards until Phases 0–4 pass all `std.Tape` and `verify` gates.


---

## 10. Verified External References

- `anomalyco/blood` repository & official overview: [https://github.com/anomalyco/blood](https://github.com/anomalyco/blood)
- `anomalyco/blood` release notes (`v0.0.25` & `v0.0.26`): [https://github.com/anomalyco/blood/releases](https://github.com/anomalyco/blood/releases)
- `anomalyco/blood v0.0.25` release summary: [https://newreleases.io/project/github/anomalyco/blood/release/v0.0.25](https://newreleases.io/project/github/anomalyco/blood/release/v0.0.25)
- Technical deep dive into `anomalyco/blood` (`needs`/`provide`, linear types, `std.Tape`): [https://flaviocopes.com/blood/](https://flaviocopes.com/blood/)
- Separate language disambiguation (`jkindrix/blood` — do not mix syntax): [https://github.com/jkindrix/blood](https://github.com/jkindrix/blood)

