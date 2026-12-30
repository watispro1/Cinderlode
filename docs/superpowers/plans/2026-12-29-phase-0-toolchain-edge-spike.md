# Phase 0: Toolchain & Edge Spike Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Commit the Coppervein `context.md` specification baseline, scaffold the `anomalyco/blood` v0.0.25 project with `/interactions` (`PING`) and `/healthz`, build the audited `edge-proxy` (Caddyfile + Ed25519 verifier sidecar), and verify all Phase 0 exit criteria locally and in CI.

**Architecture:** Coppervein Core is a native `anomalyco/blood` v0.0.25 binary listening only on plain loopback HTTP (`127.0.0.1:8080`) with zero unaudited Blood crypto/TLS in the request path. An audited Edge Security Sidecar (`edge-proxy/Caddyfile` for TLS 1.3 + `edge-proxy/ed25519_verifier/` using Go's audited stdlib `crypto/ed25519` and `net/http/httputil.ReverseProxy`) terminates external traffic, enforces `X-Signature-Ed25519` and `±5s` `X-Signature-Timestamp` replay protection, and forwards only verified requests to Core.

**Tech Stack:** `anomalyco/blood` v0.0.25 (`package.blood`, `http` package, `BLOOD_CPU=generic`), Go 1.24 stdlib (`crypto/ed25519`, `net/http`, zero third-party deps), Caddyfile (TLS 1.3 edge config), GitHub Actions CI.

**Spec:** [`context.md`](../../../context.md) (synced from Google Drive specification baseline)

## Global Constraints

- Target runtime language is **`anomalyco/blood` pinned at `v0.0.25`** (`.blood-version` = `0.0.25`, `package.blood` `toolchain: "0.0.25"`). Never use `jkindrix/blood` syntax.
- **Zero unaudited Blood crypto/TLS** (`std.crypto`, `pkg/tls`, `pkg/jwt`, `pkg/secp256k1`) in the production request path.
- Core binds only to loopback (`INTERNAL_BIND`, default `127.0.0.1:8080`) over plain HTTP.
- Release builds use `BLOOD_CPU=generic` for broad x86_64/VPS CPU compatibility.
- **NO-TOUCH-INDEX Rule:** Once `src/main.blood` and `edge-proxy/Caddyfile` are working, keep them minimal and extensible so future phases hook in cleanly without rewriting them.
- **Least-Privilege Discord Posture:** Zero `Administrator` permission anywhere in docs, config, or invite URLs.

## Review Focus

1. **Timestamp replay & clock-skew attacks (`X-Signature-Timestamp`):** Non-numeric, negative, stale (`> 5s` old), or future (`> 5s` ahead) timestamps must be rejected with `401` before forwarding to Core.
2. **Oversized request bodies on `/interactions`:** Payloads exceeding `1 MiB` must be rejected with `413 Request Entity Too Large` without unbounded memory buffering.
3. **Malformed hex or wrong-length `X-Signature-Ed25519` / `DISCORD_PUBLIC_KEY`:** Non-hex or != 64-byte signatures return `401` without panicking; invalid or missing `DISCORD_PUBLIC_KEY` at startup fails fast with a non-zero exit code.
4. **Core upstream unavailable or stalled:** If Core is down or exceeds the upstream timeout (`2.5s`), the verifier returns `502`/`504` cleanly without leaking connections.
5. **Disallowed HTTP methods on `/interactions`:** `GET`/`PUT`/`DELETE` to `/interactions` must return `405 Method Not Allowed` and never reach Core.

---

### Task 1: Specification Baseline & Blood v0.0.25 Core Scaffold

**Files:**
- Create: `context.md`
- Create: `.blood-version`
- Create: `.gitignore`
- Create: `package.blood`
- Create: `src/main.blood`
- Create: `src/discord/interactions.blood`
- Create: `src/observability/health.blood`
- Test: `src/discord/interactions_tests.blood`

**Interfaces:**
- Produces:
  - `coppervein.discord.interactions.handle_interaction_body(body: str) -> (u16, str)` — parses Discord interaction JSON; returns `(200, "{\"type\":1}")` for `type == 1` (`PING`), `(400, ...)` for malformed/unsupported payloads.
  - `coppervein.observability.health.healthz_response() -> (u16, str)` — returns `(200, "{\"status\":\"ok\"}")`.
  - HTTP server in `src/main.blood` binding `INTERNAL_BIND` (default `127.0.0.1:8080`) serving `POST /interactions` and `GET /healthz`.

- [ ] **Step 1: Add `context.md`, `.blood-version`, and `.gitignore`**

  Copy the exported Google Drive specification into `context.md` at repo root (removing any `[smart-chip]` export artifacts). Create `.blood-version` containing `0.0.25\n` and `.gitignore` excluding build outputs (`target/`, `*.exe`, `coppervein`, `ed25519_verifier`, `.blood-cache/`).

- [ ] **Step 2: Initialize `package.blood` pinned to `0.0.25` with `http` dependency**

  Create `package.blood` with:
  - `name: "coppervein"`
  - `entry: "coppervein.main"`
  - `toolchain: "0.0.25"`
  - `deps: [Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }]`
  Run `blood pkg lock` and verify `package.lock` is generated cleanly.

- [ ] **Step 3: Write failing Blood unit tests in `src/discord/interactions_tests.blood`**

  ```blood
  namespace coppervein.discord

  test "ping interaction returns pong type 1" {
      let (status, body) = handle_interaction_body("{\"type\":1}")
      assert status == 200u16
      assert body == "{\"type\":1}"
  }

  test "invalid json returns 400" {
      let (status, _body) = handle_interaction_body("{not-json")
      assert status == 400u16
  }

  test "unknown interaction type returns 400" {
      let (status, _body) = handle_interaction_body("{\"type\":99}")
      assert status == 400u16
  }
  ```

- [ ] **Step 4: Run `blood test` to verify tests fail before implementation**

  Run: `blood test`
  Expected: FAIL (unbound `handle_interaction_body`).

- [ ] **Step 5: Implement `src/discord/interactions.blood`, `src/observability/health.blood`, and `src/main.blood`**

  - `src/discord/interactions.blood`: implement `pub fn handle_interaction_body(body: str) -> (u16, str)` using `std.json` to inspect `"type"`. Return `(200u16, "{\"type\":1}")` when `type == 1`, otherwise `(400u16, "{\"error\":\"unsupported interaction\"}")`.
  - `src/observability/health.blood`: implement `pub fn healthz_response() -> (u16, str)` returning `(200u16, "{\"status\":\"ok\"}")`.
  - `src/main.blood`: read `INTERNAL_BIND` from `std.sys.Env` (default `"127.0.0.1:8080"`), start plain HTTP listener using Blood's `http` package routing `POST /interactions` -> `handle_interaction_body` and `GET /healthz` -> `healthz_response`, with zero `std.crypto`/`tls` usage.

- [ ] **Step 6: Verify `blood check`, `blood test`, and `BLOOD_CPU=generic blood build --release`**

  Run:
  ```bash
  blood check
  blood test
  BLOOD_CPU=generic blood build --release -o ./coppervein
  ```
  Expected: `blood check` exits 0, all tests pass, `./coppervein` binary produced.

- [ ] **Step 7: Commit Task 1**

  ```bash
  git add context.md .blood-version .gitignore package.blood package.lock src/
  git commit -m "feat(phase-0): add spec baseline and Blood v0.0.25 core scaffold"
  ```

---

### Task 2: Audited Edge Security Sidecar (`edge-proxy/`)

**Files:**
- Create: `edge-proxy/Caddyfile`
- Create: `edge-proxy/ed25519_verifier/go.mod`
- Create: `edge-proxy/ed25519_verifier/main.go`
- Test: `edge-proxy/ed25519_verifier/main_test.go`

**Interfaces:**
- Consumes: Core HTTP upstream at `CORE_UPSTREAM` (default `http://127.0.0.1:8080`), serving `POST /interactions` and `GET /healthz`.
- Produces:
  - `NewHandler(pubKey ed25519.PublicKey, upstream *url.URL, now func() time.Time) http.Handler` in `edge-proxy/ed25519_verifier/main.go`.
  - Static binary `ed25519_verifier` configured via env: `DISCORD_PUBLIC_KEY` (64-char hex, required), `EDGE_BIND` (default `127.0.0.1:8081`), `CORE_UPSTREAM` (default `http://127.0.0.1:8080`).
  - `edge-proxy/Caddyfile` terminating TLS 1.3 and reverse-proxying `/interactions` and `/healthz` to `127.0.0.1:8081`.

- [ ] **Step 1: Initialize `edge-proxy/ed25519_verifier/go.mod` (zero external dependencies)**

  Module `coppervein/edge-proxy/ed25519_verifier`, Go `1.24`, zero `require` directives.

- [ ] **Step 2: Write failing unit & Review Focus tests in `edge-proxy/ed25519_verifier/main_test.go`**

  Tests covering all spec + Review Focus cases using a real ephemeral `ed25519.GenerateKey` keypair and `httptest.NewServer` mock Core:
  - `TestValidPingForwarded`: valid Ed25519 signature (`timestamp + body`) and fresh timestamp -> `200` with `{"type":1}` from upstream.
  - `TestInvalidSignatureRejected`: tampered body or bad hex signature -> `401` and upstream NOT called.
  - `TestMissingHeadersRejected`: missing `X-Signature-Ed25519` or `X-Signature-Timestamp` -> `401` and upstream NOT called.
  - `TestMalformedSignatureRejected`: odd-length hex, non-hex, or 32-byte sig -> `401` without panic.
  - `TestTimestampReplayRejected`: stale (`now - 6s`), future (`now + 6s`), non-numeric, and negative timestamps -> `401` and upstream NOT called.
  - `TestOversizedBodyRejected`: body `> 1 MiB` -> `413` and upstream NOT called.
  - `TestDisallowedMethodRejected`: `GET /interactions` -> `405` and upstream NOT called.
  - `TestUpstreamUnavailableReturns502`: closed upstream server -> `502`.
  - `TestHealthzPassthrough`: `GET /healthz` -> `200` without requiring Discord signature headers.

- [ ] **Step 3: Run `go test ./...` to verify tests fail**

  Run: `go test -v ./...` in `edge-proxy/ed25519_verifier`
  Expected: FAIL (`NewHandler` undefined).

- [ ] **Step 4: Implement `edge-proxy/ed25519_verifier/main.go` and `edge-proxy/Caddyfile`**

  - `main.go`:
    - Parse `DISCORD_PUBLIC_KEY` (must decode to exactly `ed25519.PublicKeySize` = 32 bytes; exit non-zero on error).
    - Enforce `maxBodyBytes = 1 << 20` (1 MiB) via `http.MaxBytesReader`.
    - On `POST /interactions`: validate `X-Signature-Timestamp` (`|now - ts| <= 5s`), hex-decode `X-Signature-Ed25519` (must be 64 bytes), verify `ed25519.Verify(pubKey, append([]byte(tsHeader), body...), sig)`. On failure return `401`. On success forward verified body via `httputil.ReverseProxy` with `2.5s` response header timeout.
    - Reject non-`POST` on `/interactions` with `405`.
    - Forward `GET /healthz` to Core.
  - `edge-proxy/Caddyfile`: minimal TLS 1.3 reverse proxy config forwarding `/interactions` and `/healthz` to `{$EDGE_VERIFIER_ADDR:127.0.0.1:8081}`.

- [ ] **Step 5: Run `go test -race -v ./...` and build static binary**

  Run:
  ```bash
  go test -race -v ./...
  CGO_ENABLED=0 go build -o ./ed25519_verifier .
  ```
  Expected: All 9 tests pass with `-race` and static binary builds cleanly.

- [ ] **Step 6: Commit Task 2**

  ```bash
  git add edge-proxy/
  git commit -m "feat(phase-0): add audited Ed25519 edge verifier and Caddyfile"
  ```

---

### Task 3: End-to-End Phase 0 Smoke Test & CI Workflow

**Files:**
- Create: `scripts/phase0_smoke.sh`
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: `./coppervein` (Task 1) and `edge-proxy/ed25519_verifier/ed25519_verifier` (Task 2).
- Produces: Repeatable Phase 0 acceptance script verifying `401` on bad sig, `200 {"type":1}` in `< 100ms` on valid Ed25519-signed Discord `PING`, and GitHub Actions CI running `blood check`, `blood test`, `BLOOD_CPU=generic blood build --release`, `go test -race ./...`, and the smoke script.

- [ ] **Step 1: Create `scripts/phase0_smoke.sh`**

  Starts `./coppervein` on `127.0.0.1:18080` and `ed25519_verifier` on `127.0.0.1:18081` with a freshly generated test Ed25519 keypair, traps `EXIT` to clean up both processes, and asserts:
  1. `GET /healthz` returns `200`.
  2. `POST /interactions` with invalid signature returns `401`.
  3. `POST /interactions` with valid Ed25519 signature and `{"type":1}` returns `200`, body `{"type":1}`, and elapsed latency `< 100ms`.

- [ ] **Step 2: Run `scripts/phase0_smoke.sh` and verify all assertions pass**

  Run: `bash scripts/phase0_smoke.sh`
  Expected: PASS with measured latency `< 100ms`.

- [ ] **Step 3: Create `.github/workflows/ci.yml`**

  Workflow on `push` / `pull_request` (`ubuntu-latest`):
  - Installs Clang 18 and downloads `anomalyco/blood` `v0.0.25` with `SHA256SUMS.txt` verification.
  - Runs `blood check`, `blood test`, `BLOOD_CPU=generic blood build --release -o ./coppervein`.
  - Runs `go test -race ./...` and `CGO_ENABLED=0 go build` in `edge-proxy/ed25519_verifier`.
  - Runs `bash scripts/phase0_smoke.sh`.

- [ ] **Step 4: Commit Task 3**

  ```bash
  git add scripts/phase0_smoke.sh .github/workflows/ci.yml
  git commit -m "ci(phase-0): add Phase 0 smoke test and GitHub Actions workflow"
  ```
