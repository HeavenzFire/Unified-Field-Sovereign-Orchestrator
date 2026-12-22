# HeavenzFire Legion

Agent swarm legion: cloud agents + offline ZDH agents under one registry,
task contract, approval gate, and evidence ledger.

**Status: cloud staging prototype. NOT deployed to ZDH.** ZDH was offline
(Desktop Commander last seen ~20:52 CST 2026-12-20) when this was built
2026-12-21. Everything below marked proven is proven by the test suite /
demo in this folder, with simulated agents. Nothing here has run on ZDH yet.

## Architecture

```
                 ┌──────────────────────── CLOUD ────────────────────────┐
                 │  Legion orchestrator (src/legion.mjs)                  │
                 │   Registry ── heartbeat/lease/health (cloud+offline)   │
                 │   DAG dispatch ── capability routing, retry, DLQ       │
                 │   Approval gate ── task+payload-hash+expiry+nonce      │
                 │   Lease manager ── create/renew/expire/reaper          │
                 │   Evidence ledger ── hash-chained, tamper-evident      │
                 │   RAM governor ── concurrency by free-RAM tier         │
                 │   Outbox/Relay ── queue while link down, sync on up    │
                 └──────────────┬─────────────────────────────────────────┘
                                │  Tailscale Serve (tailnet-only HTTPS)
                                │  ACL: muse -> ZDH tcp/443 only
                                │  NO port-forward, NO Funnel, ever
                 ┌──────────────▼──────────── ZDH (offline) ──────────────┐
                 │  HF MCP 127.0.0.1:18803 (loopback, DPAPI bearer,       │
                 │  unauth 401) -> HFAgent 18799 / SovereignWorker 18800  │
                 │  / routes 18798 / Mesh 18991 / Ollama 11434            │
                 │  Swarm10 18802 = offline cohort (10 logical workers)   │
                 └────────────────────────────────────────────────────────┘
```

Access rules (owner-set, non-negotiable): owned, authenticated,
owner-controlled, observable, revocable. No invisible access, no backdoor.
Revoke = `tailscale serve reset` + remove ACL/key + rotate HF MCP token
(see `deploy/DEPLOY-NOTES.md`).

## Run it

```
npm test     # 91 tests, node:test, zero dependencies
npm run demo # 25 simulated agents, DAG + offline period + reconnect proof
npm run bench
```

## Proven by tests/demo (2026-12-21, this folder)

- Registry: cloud+offline agents, heartbeat extends lease, health
  online→stale→offline, lease-expiry sweep.
- Task contract + capability routing (online > stale, preferred kind,
  lowest load), idempotency dedupe with TTL.
- DAG topological dispatch, cycle/unknown-dep rejection, exponential
  backoff schedule, dead-letter after attempts exhausted, blocked
  dependents reported not run.
- Approval: bound to task_id + SHA-256 payload hash + expiry + single-use
  nonce; atomic consume; replay/expired/hash-mismatch denied (replay
  tested end-to-end in demo).
- Leases: create/renew/release, holder-only, expired cannot renew, reaper.
- Offline outbox: FIFO queue while down, reconnect flush in order,
  idempotent replay (applied ids skipped), same-id/different-payload
  conflict recorded, first payload wins. Demo: 2 queued → delivered=2 →
  resumed done=2/2, cloud task completed during the outage.
- Ledger: hash-chained append + verify; tamper/reorder/delete detected.
- RAM governor (matches Swarm10 tiers): free >1.5GiB concurrency 2;
  700MiB–1.5GiB concurrency 1; 350–700MiB concurrency 1 + heavy deferred;
  <350MiB paused.
- HTTP API auth (13 tests): 401 without/with wrong token and for
  query-string tokens, health reveals only `{ok:true}`, malformed JSON
  400 / wrong content-type 415 / oversized body 413, gated task denied
  without nonce and on nonce replay, no approval-minting route, token
  and nonce absent from responses and log lines.
- Classical bench only (no quantum claim): n=1000 simulated sequential
  makespan 50318ms vs capability-routed 12599ms. Simulated costs, not
  wall-clock proof of real workload speedup.

## NOT done / honest gaps

- Not on ZDH. No real cloud host, no real network transport — Relay is a
  simulated link; agents in demo are simulated executors.
- Durable single-host stores now exist (`src/durable.mjs`, added
  2026-12-21): ledger/approvals append-only JSONL with fsync before
  success returns, outbox atomic snapshot; crash-recovery tests prove a
  burned approval nonce stays burned, queued work delivers exactly once,
  and a tampered ledger refuses to open. Still single-process: true
  multi-process needs a shared store with compare-and-swap.
- Approval+lease lifecycle inspection of the live ZDH orchestrator (the
  cross-checked P1 step) still pending ZDH return; this prototype is the
  reference implementation to diff against, not a replacement yet.
- Orchestrator auth gap closed in staging (2026-12-21): `src/http-api.mjs`
  is a bearer-token HTTP API over the orchestrator — constant-time token
  compare, token from config/`LEGION_API_TOKEN` (never logged/echoed),
  fail-closed (no usable token = refuses to start), loopback bind by
  default, 64KiB body cap, JSON in/out. `GET /health` is unauthenticated
  and returns only `{ok:true}`; every state-revealing route is under
  `/v1/*` behind the token (401 otherwise). Approvals cannot be minted
  over the API: a gated task still needs an out-of-band single-use nonce
  from `legion.approve`, and API submissions run the same
  approval/routing/governor/ledger path as in-process calls. Still
  staging: not deployed, no port exposed anywhere, and provisioning the
  real token on ZDH (owner step, DPAPI/secret store — never in the repo
  or manifest) plus Tailscale Serve + ACL in front remain required.
  Bearer auth is a second layer, not a reason to expose the port.

## Owner steps to bring ZDH back, then deploy

1. On ZDH: close/free Chrome RAM, restart the Desktop Commander terminal
   until it shows Device ready.
2. Run ONLY `Fix-ZDH-ONE-RUN-Admin.ps1` elevated (the consolidated script;
   earlier recovery scripts are superseded). It asks before connecting
   Wi-Fi — default no is fine, Ethernet is primary.
3. Log into Tailscale on ZDH so it joins the tailnet as a peer.
4. Deploy sequence (detail in `deploy/DEPLOY-NOTES.md`):
   `npm run manifest` here → record `manifestSha256` out-of-band →
   transfer folder to ZDH staging → verify hashes on ZDH (no pass, no
   run; never regenerate manifest at destination) → `npm test` on ZDH →
   Tailscale Serve tailnet-only 443 → 127.0.0.1:18803 + ACL → health +
   unauth-401 check → off-tailnet negative check → register ZDH cohort
   (Swarm10/HFAgent/worker) as offline agents with heartbeats.

## Layout

- `src/` — integrated modules (lanes 1–4 + `legion.mjs` orchestrator)
- `src/http-api.mjs` — authenticated HTTP API (`createLegionHttpApi`):
  `GET /health` (minimal, unauthenticated), `GET /v1/status`,
  `GET|POST /v1/agents`, `POST /v1/agents/:id/heartbeat`,
  `POST /v1/tasks`, `POST /v1/dags`, `GET /v1/ledger/verify` — all
  `/v1/*` bearer-token only, loopback by default.
- `src/peacekeeper.mjs` + `PEACEKEEPER.md` — lawful de-escalation module:
  quorum-verified ceasefire monitoring, civilian alerts, evidence archive,
  consent-gated stand-down proposals; designed-in safety-interlock spec.
  No intrusion/interference with any military/weapon system, ever.
- `src/moneytrack.mjs` + `MONEYTRACK.md` — public money tracking:
  USAspending.gov client (DoD 097 vs USAID 072 / HHS 075 / Education 091 /
  CDC sub-agency), provenance-enforced records, concentration/HHI,
  war-vs-humanitarian ratios, illustrative redirect scenarios, dated
  snapshots in `data/` hash-chained into the evidence ledger.
- `test/` — lane tests + integration tests
- `demo.mjs` — simulated legion proof run
- `deploy/` — manifest builder, `manifest.json`, `DEPLOY-NOTES.md`
- `lanes/` — original parallel lane scratch (provenance; `src/` is canonical)
