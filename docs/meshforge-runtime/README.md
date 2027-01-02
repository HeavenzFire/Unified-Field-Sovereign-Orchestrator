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
- `createJsonlLeaseStore(path)` provides a locked, fsynced, hash-chained lease ledger shared by independent runtime/store objects on the same local filesystem, with active-lease reconstruction after reopening. It is not a network/distributed lock; multi-process stress, crash-stale-lock recovery, and cross-machine coordination remain unproven.
- The JSONL sink is a single-writer prototype. Restart recovery, durable idempotency reconstruction, cross-process locking, signed receipts, key rotation, and an externally anchored receipt head remain unimplemented.
- The branch has a real local stdio MCP integration test and a loopback Streamable HTTP adapter tested against a local mock MCP server. The HTTP adapter supports JSON/SSE responses and optional bearer authorization sourced from an environment variable. No production ZDH MCP endpoint, real account OAuth identity, or external provider has been connected; the mock HTTP test is transport conformance, not proof of the live workstation bridge.
- No local resource sample has been collected by this code. Performance deltas must be computed from measured idle and active samples, not illustrative numbers.

## Idle means stopped

The runtime creates no background timers, daemons, polling loops, persistent worker pool, or model process. Per-call HTTP timeouts exist only during an admitted request. When no `runTask`/`runSwarm` call is in progress, its active instance and reserved-memory counters return to zero. A caller must not schedule background work or start a model outside an admitted task. The capacity provider must fail closed if resource values or parallel-session ownership are unknown.

## Local ZDH safety status

The later measured host snapshot is in `zdh-operations.jsonl`: the Ollama server was stopped after confirming zero loaded models; its process and listener were subsequently absent. `HeavenzFire-SeatPipeline-Autopilot` is Disabled, its task XML backup exists, and a separate verification found zero remaining owned SeatPipeline processes. The shared MCP/PeerLink/Routes stack was deliberately left running because the other GPT session may depend on it. At the orchestrator sample, available memory was 373,080,064 bytes against a 536,870,912-byte reserve, so worker slots remained zero. No new worker or model was launched.

## Verification

Run on a machine with Node.js 20+:

```sh
node --test test/meshforge-runtime.test.mjs
node --test test/*.test.mjs
```

Tests on this branch must be reported with exact command, exit status, counts, and commit SHA. Do not treat the 100-trial deterministic swarm gate as a substitute for real MCP transport/provider tests.


## Recorded evidence

- `verification.jsonl`: one hash-chained test-run receipt (11/11 pass). It explicitly records that the isolated harness was a mirror and was **not byte-identical** to the GitHub blobs; it is not a claim that the branch files were executed verbatim.
- `zdh-operations.jsonl`: seven hash-chained host observations/control receipts, reconstructed from the local Desktop Commander tool history. The chain verifies locally; its last receipt hash is `5ff2f059b081f3a45ade9ce38ba6d204eed33618c6353709ad3def59ddbfc856`.
- The SeatPipeline task-disable command terminated its own control shell (exit `4294967295`); a separate follow-up verified the task is Disabled, the backup exists, and no owned SeatPipeline processes remain. The action record is marked `partial` and the verification is separate.
- The host samples are before/after cleanup, not a controlled idle-versus-active benchmark. They show fewer processes, but free RAM fell from 595.5 MB to 419.1 MB across the sample window. Do not claim a RAM improvement from this change.
- At the orchestrator sample, available memory was 373,080,064 bytes against a 536,870,912-byte reserve; estimated worker slots = 0, effective workers = 0, active workers = 0, active runs = 0. The capacity gate correctly remains closed.
- The MCP, PeerLink, Routes, and Canopy shared stack was left running because the other GPT session may depend on it. No extra worker was started.


## Hardening added after the first green CI run

- Request IDs now bind the principal, branch, lease, tool, input, cost, and memory request; changed parameters under an existing ID are treated as collisions.
- An in-flight request map is set before awaiting the capacity provider, preventing concurrent duplicate execution within one runtime.
- Branch admission rejects `main` and its `refs/heads/main` alias, unsafe ref syntax, and traversal-like names. Lease paths reject non-string values, dot segments, parent segments, absolute paths, drive paths, and control characters.
- The JSONL sink serializes writers with an exclusive lock file, verifies the persisted head before each append, and refuses to restart a new sequence on a non-empty log. A stale lock after a process crash intentionally fails closed and requires operator recovery.
- Hardening and live MCP/lease-store integration were subsequently exercised by GitHub Actions on code head `424f43b6baffe083b18a666b31c8de401029ecf3`: branch-push run 152 passed 173/173; PR merge-ref run 153 passed 208/208. The compound receipt step also passed 100/100 swarm trials and 100/100 ecosystem trials.
- A real local MCP stdio test launches `sovereign-search-mcp.mjs`, checks `initialize` and `tools/list`, calls ingest/search/verify with the MeshForge request ID carried in JSON-RPC, then verifies the child process is gone. A zero-slot test proves the MCP child is not spawned when admission is denied.
- `createJsonlLeaseStore` provides a locked, fsynced, hash-chained lease ledger shared by independent runtime instances using the same local filesystem. It records claim/check/release receipts and reconstructs active leases after reopening. The current test proves separate runtime/store objects share and recover lease state; a multi-process stress test and network/distributed store are not yet proven. Stale lock files fail closed and require operator recovery.
- Remaining: authenticated account identity/OAuth is not implemented; principal IDs are still locally registered labels. Request idempotency and project-budget accounting are process-local (shared among principals only inside one runtime), and the runtime receipt sink still lacks safe restart recovery. The durable lease ledger is local-filesystem scoped; network/distributed locking and a multi-process stress test remain unproven. The loopback HTTP adapter is tested against a mock, not the live ZDH MCP server.


## Latest CI receipt chain

`ci-receipts.jsonl` now contains 39 hash-chained CI run records, including failures and their fixes; sequences 34–36 extend the previously verified 33-record chain. The new records' input/output hashes and double-SHA256 receipt hashes were recomputed before append. Current recorded head: `f3bdd985026675d7ca1a2f5862cfb4b55c8933e4d60f027a500bfba22c39dc80`. Latest branch-head run 194 passed 174/174; PR merge-ref run 195 passed 225/225, 0 failed/cancelled/skipped, and explicitly captured source head `cf9c88672a2f9b30e9dac1b23264e2e93675b466` plus tested merge commit `d916cc88ea567cd8ab9e15be5a4a5da84f7ed2bf`. Compound gates passed 100/100 swarm and 100/100 ecosystem trials. The end-to-end test uses two distinct locally registered principals, each with a separate durable file lease, ingests through the MCP stdio server, runs two MCP-backed engines through Psi swarm consensus, verifies the selected document ID, checks both receipt chains, and confirms zero child processes/active instances after completion. The subsequent commit `edc94cc06ab19774f2c139177ba3d6df4f2277cd` only appends CI receipt records; no source code changed after the tested code head.


## Streamable HTTP MCP adapter and current branch CI

- `createHttpMcpTool` is a one-shot loopback-only Streamable HTTP adapter. It rejects non-loopback URLs, requires a source SHA-256, supports JSON and SSE response bodies, carries a MeshForge request ID into MCP JSON-RPC metadata, reads optional bearer authorization from a named environment variable, and attempts session DELETE teardown. It creates no connection while idle.
- The test `one-shot Streamable HTTP MCP tool is called through MeshForge and leaves no active request` exercises initialize, tools/list, initialized notification, tools/call, session teardown, MeshForge input/output receipts, and zero active requests/instances using a local mock MCP server.
- Push run **53301935597**, job **165069505052**: **176/176 tests passed**, 0 failed; compound gate step passed.
- PR run **53301940326**, job **165069519750**: **227/227 tests passed**, 0 failed/cancelled/skipped; test duration **1348.771096 ms**. Captured source head `bfa45be5112cb26ba1de5c709c6d41e2dcfdc168`; tested PR merge SHA `46a6d8d03c3efaab90c2cacec2cbe95058ef6ae3`. Compound receipt `5b947023c2c4ceea618b9fd042c007fedb719c3c1e40a7f28fd191e723904030` verifies 100/100 swarm trials, 100/100 ecosystem trials, valid manifest, dataset, and JSONL chain.
- `ci-receipts.jsonl` sequence 34 records the PR run with input hash `774c699ae84ef02041c0de629b46581632bd04e3468b69c35923ebda28d7e9fe`, output hash `57bba75df1bfd983da972bff095253356d424ac17c341a117f65fb995813286c`, and receipt `e66c7b2007bcab88549e2b03635d87fbe46560df33f877f4a4e7b1d43261c014`.
- This does **not** prove a live call to the production ZDH MCP endpoint. That remains NOT RUN: the local orchestrator last measured zero worker slots and the other GPT session retains ownership of the shared workstation/bridge. No additional worker or model was started.


## Shared project budget across runtime instances

- `createJsonlBudgetStore(path, limit)` coordinates budget reservations under an exclusive local lock, validates the prior hash chain, fsyncs each reservation, and rejects a duplicate request ID or a request-ID collision before tool execution.
- The same ledger and fixed project limit can be passed to independent MeshForge runtimes. The test `durable shared project budget and request IDs coordinate independent runtimes` proves two distinct principals share a total budget of 2: two unique cost-1 calls are admitted, a cross-runtime replay is denied without invoking its handler, and a third unique call is denied after exhaustion.
- This is same-filesystem coordination only. It is not a distributed ledger, and stale lock files fail closed. Per-runtime `budget` getters are local snapshots; use async `budgetSnapshot()` to refresh from the shared ledger.
- Latest exact-source push run **53302427869**, job **165071061525**: **177/177 passed**, 0 failed; test duration **847.852856 ms**.
- Latest exact-source PR run **53302432191**, job **165071075334**: **228/228 passed**, 0 failed/cancelled/skipped; test duration **1308.842171 ms**. Source head `c394c27e4557ee1586da80dbd8a61cf9fb3b8635`; tested PR merge SHA `f64b0ca2c957b24418e739cc8e1e134b9aa185b7`. The new HTTP MCP and shared-budget replay tests both passed; compound receipt `8d926a0e321079cd1951d14bf235b86e299a33b283d65fd38675d9ea13668bd1` verifies both 100/100 gates.
- CI receipt sequence 35: `4884256b644dfd093614b22a235f9dd1969e29a83427704ba85a29b562b820a1`. Sequence 36: `cbe2258bde9545930005e3b82f9c6fd43e0ef5d96b25e3df8168b3b8c6bc8eee`.
- Final documentation-head PR run **53302598449**, job **165071582251**: **228/228 passed**, 0 failed; exact tested source head `bc1fb2da52fb8ede72a0ff6a933989fa99d62ae4`, tested merge SHA `576edd1bcf08cd7945f0b20a98b41cef95d0477d`. Sequence 37 receipt: `df63e53ccc6f84041e4d8891743edcf678d696b9730975a3e51c6f231413c9ee`.
- Final PR run on the documentation-complete head **53302704987**, job **165071918199**: **228/228 passed**, 0 failed; test duration **1563.487511 ms**. Captured source head `1cdd7385840d05fda6a63c02815c89221dbc21bd`, tested merge SHA `0a4b9563421bc78d03eaa32a6f014dd829be15e3`. Sequence 38 receipt: `2c106efbb2cb9cf99ec77a551957e01c263af0eb043100ebf16454fde7dcfef8`.
- Latest PR run **53302800447**, job **165072221910**: **228/228 passed**, 0 failed; duration **1356.186038 ms**. Tested source head `cc9ad2dae9e5a26e5ae57b0c2624d51c87d6530f`, merge SHA `1eccc85e5c2981acf6e173656657c4aed14791a1`. Sequence 39 receipt: `f3bdd985026675d7ca1a2f5862cfb4b55c8933e4d60f027a500bfba22c39dc80`.
