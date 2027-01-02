# MeshForge runtime and idle policy

## What this branch implements

`src/meshforge-runtime.mjs` composes the existing `swarm.mjs` weighted consensus function with a receipt-first task runtime:

- Accounts are distinct local principals with explicit capability sets. The runtime calculates capability union, intersection, and provenance.
- Tools are registered with a required capability, declared RAM estimate, and SHA-256 implementation hash (derived from handler source unless supplied).
- Branch leases bind one principal to a branch and normalized file paths. Overlapping leases are denied, including leases held by the same principal. `main`, absolute paths, and parent traversal are denied.
- A tool call is admitted only when its principal has the capability, its lease is valid, the one shared project budget permits the cost, and the capacity provider explicitly reports sufficient RAM, a free worker slot, and `otherSessionActive: false`.
- Instances are ephemeral and task-scoped. Swarm engines run serially through the same gate; no worker pool is kept warm.
- Account registration, tool registration, lease claim/release, denied requests, instance start/stop, tool outcomes, swarm decisions/aborts, and resource samples each emit chained receipts.

## Receipt contract

Every event contains a client request ID, event ID, sequence, previous receipt hash, timestamps, duration, outcome, and SHA-256 hashes of canonical input/output (or an error hash). Tool-call receipts also bind the registered implementation hash. The receipt is double-SHA-256 over canonical event content, and the JSONL sink fsyncs each append before acknowledgement.

This is tamper-evident only relative to a separately retained anchor. It is **not** a digital signature or proof of who authored the event. Raw tool outputs are not embedded; a verifier needs the corresponding output artifact to recompute `outputHash`. The default sink is in-memory. Use `createJsonlSink(path)` for a single-process append-only local file.

## Explicit limits — not production proof

- Principal IDs are labels, not authentication of real ChatGPT/GitHub accounts. No OAuth, account-token exchange, or external account connector is implemented.
- Leases are held in process memory. They prevent overlap inside one runtime only; they do not coordinate multiple processes, machines, or separate GPT sessions. Production requires a shared transactional lease store or GitHub-backed compare-and-swap lock.
- The JSONL sink is a single-writer prototype. Restart recovery, durable idempotency reconstruction, cross-process locking, signed receipts, key rotation, and an externally anchored receipt head remain unimplemented.
- No live external MCP server or local ZDH tool has been connected by this branch. Registering a handler is an adapter seam, not evidence of provider connectivity.
- No local resource sample has been collected by this code. Performance deltas must be computed from measured idle and active samples, not illustrative numbers.

## Idle means stopped

The runtime creates no timers, daemons, polling loops, persistent worker pool, or model process. When no `runTask`/ `runSwarm` call is in progress, its active instance and reserved-memory counters return to zero. A caller must not schedule background work or start a model outside an admitted task. The capacity provider must fail closed if resource values or parallel-session ownership are unknown.

## Local ZDH safety status at implementation time

The most recent workstation measurement before this branch work reported 85.1 MB free RAM and zero available orchestrator worker slots. No local workers or models were started. Some previously identified Node/inference processes received stop requests, but a subsequent process-state verification was not obtained. Therefore this branch does not claim ZDH is idle or that RAM has recovered.

## Verification

Run on a machine with Node.js 20+:

```sh
node --test test/meshforge-runtime.test.mjs
node --test test/*.test.mjs
```

Tests on this branch must be reported with exact command, exit status, counts, and commit SHA. Do not treat the 100-trial deterministic swarm gate as a substitute for real MCP transport/provider tests.
