// Legion demo: 25 simulated agents (cloud + offline ZDH roles), DAG run,
// offline period with queued tasks, reconnect + resume, approval replay
// denial, ledger verify, classical bench. Compact proof output only.
import { createLegion } from "./src/legion.mjs";
import { runBench } from "./src/bench.mjs";

const t0 = Date.now();
const legion = createLegion();
const caps = ["plan", "code", "qa", "research", "local-exec", "gpu", "memory", "relay"];
for (let i = 0; i < 15; i++)
  legion.registerAgent({ id: `cloud-${i + 1}`, kind: "cloud", capabilities: [caps[i % 5], "relay"] });
for (let i = 0; i < 10; i++)
  legion.registerAgent({ id: `zdh-${i + 1}`, kind: "offline", capabilities: [caps[4 + (i % 4)], "local-exec"] });

const executor = async (task, agent) => {
  if (task.payload?.failTimes && (task._tries = (task._tries ?? 0) + 1) <= task.payload.failTimes)
    throw new Error("simulated transient failure");
  return { by: agent.id, echo: task.id };
};
const T = (id, capability, dependsOn = [], extra = {}) =>
  ({ id, capability, idempotencyKey: `k-${id}`, payload: {}, dependsOn, ...extra });

// Phase 1: online DAG incl. approval-gated + flaky-retry task
const gated = T("deploy-check", "qa", ["build"], { requiresApproval: true });
const approval = legion.approve(gated);
const phase1 = await legion.runDag([
  T("plan", "plan"), T("research", "research", ["plan"]),
  T("build", "code", ["research"], { payload: { failTimes: 1 }, maxAttempts: 3 }),
  gated, T("remember", "memory", ["deploy-check"], { prefer: "offline" }),
], executor, { freeMB: 2048, approvalNonces: { "deploy-check": approval.nonce } });

// Replay of the same approval must be denied (single-use nonce)
const replay = legion.approvals.consume({ task_id: "deploy-check", payload: {}, nonce: approval.nonce });

// Phase 2: link drops (ZDH offline) — offline-capability tasks queue
legion.disconnect();
const phase2 = await legion.runDag([
  T("local-1", "local-exec", [], { prefer: "offline" }),
  T("local-2", "gpu", [], { prefer: "offline" }),
  T("cloud-while-offline", "code"),
], executor, { freeMB: 900 });

// Phase 3: reconnect, flush outbox, resume queued
const { sync, resumed } = await legion.reconnectAndResume(executor);

// Governor pause proof
const paused = await legion.runDag([T("never", "code")], executor, { freeMB: 200 });

const verify = legion.verifyLedger();
const bench = runBench({ n: 1000, seed: 1 });
const count = (list, s) => list.filter((o) => o.status === s).length;

console.log("HEAVENZFIRE LEGION DEMO (cloud staging prototype, simulated agents)");
console.log(`agents=25 cloud=15 offline=10`);
console.log(`phase1 done=${count(phase1.outcomes, "done")}/5 tier=${phase1.governor.tier} concurrency=${phase1.governor.concurrency}`);
console.log(`approval_replay=${replay.ok ? "ALLOWED(BAD)" : `denied:${replay.reason}`}`);
console.log(`phase2 queued_offline=${count(phase2.outcomes, "queued_offline")} cloud_done=${count(phase2.outcomes, "done")} tier=${phase2.governor.tier}`);
console.log(`reconnect delivered=${sync.delivered} skipped=${sync.skipped} conflicts=${sync.conflicts} remaining=${sync.remaining}`);
console.log(`resumed done=${count(resumed, "done")}/${resumed.length} pending=${legion.pendingOfflineCount}`);
console.log(`governor_pause freeMB=200 status=${paused.outcomes[0].status}`);
console.log(`dead_letter=${legion.deadLetter.size} ledger_entries=${verify.count} ledger_ok=${verify.ok} head=${verify.head.slice(0, 16)}…`);
console.log(`bench_classical n=1000 sequential_ms=${bench.sequential?.makespanMs ?? bench.sequentialMs} routed_ms=${bench.routed?.makespanMs ?? bench.routedMs} quantum_claim=none`);
console.log(`elapsed_ms=${Date.now() - t0}`);
if (!verify.ok || replay.ok || count(resumed, "done") !== 2) process.exit(1);
