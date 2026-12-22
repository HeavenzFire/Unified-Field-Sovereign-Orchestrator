// HeavenzFire Legion — integrated orchestrator (cloud staging prototype).
// Sole-integrator composition of lanes 1-4. In-memory, single-process,
// zero dependencies. NOT deployed to ZDH; see README + deploy/.
import { Registry } from "./registry.mjs";
import { assertTask, pickAgent, IdempotencyStore } from "./contract.mjs";
import { dispatchOrder, backoffMs, DeadLetterQueue } from "./dag.mjs";
import { Relay } from "./relay.mjs";
import { createApprovalStore } from "./approval.mjs";
import { createLeaseManager } from "./lease.mjs";
import { createLedger } from "./ledger.mjs";
import { governorForFreeMB } from "./governor.mjs";

export function createLegion({ now = () => Date.now(), leaseMs = 30_000 } = {}) {
  const registry = new Registry({ leaseMs, now });
  const approvals = createApprovalStore({ now });
  const leases = createLeaseManager({ now });
  const ledger = createLedger({ now });
  const relay = new Relay({ online: true });
  const dedupe = new IdempotencyStore({ now });
  const deadLetter = new DeadLetterQueue();
  const pendingOffline = new Map(); // taskId -> task (queued while link down)
  const results = new Map();

  const log = (type, data) => ledger.append({ type, data });

  function registerAgent(agent) {
    const rec = registry.register(agent);
    log("agent.register", { id: rec.id, kind: rec.kind, capabilities: rec.capabilities });
    return rec;
  }

  /** Issue a single-use approval bound to this exact task + payload. */
  function approve(task, ttlMs = 60_000) {
    const a = approvals.issue({ task_id: task.id, payload: task.payload ?? null, ttlMs });
    log("approval.issue", { task_id: task.id, expires_at: a.expires_at });
    return a; // caller presents a.nonce at dispatch; nonce never logged
  }

  async function executeOne(task, executor, approvalNonces) {
    const claim = dedupe.claim(task.idempotencyKey ?? task.id);
    if (claim.duplicate && claim.result !== null && claim.result !== undefined) {
      log("task.dedupe_skip", { id: task.id });
      return { id: task.id, status: "deduped", result: claim.result };
    }
    if (task.requiresApproval) {
      const verdict = approvals.consume({
        task_id: task.id, payload: task.payload ?? null,
        nonce: approvalNonces?.[task.id],
      });
      if (!verdict.ok) {
        deadLetter.add(task, `approval_denied:${verdict.reason}`, 0);
        log("task.approval_denied", { id: task.id, reason: verdict.reason });
        return { id: task.id, status: "approval_denied", reason: verdict.reason };
      }
      log("approval.consume", { task_id: task.id });
    }
    const agent = pickAgent(registry, task);
    if (!agent) {
      deadLetter.add(task, "no_agent_for_capability", 0);
      log("task.no_agent", { id: task.id, capability: task.capability });
      return { id: task.id, status: "no_agent" };
    }
    if (agent.kind === "offline" && !relay.online) {
      const sent = await relay.send({ id: task.id, kind: "task", payload: task });
      pendingOffline.set(task.id, task);
      log("task.queued_offline", { id: task.id, agent: agent.id, relay: sent.status });
      return { id: task.id, status: "queued_offline", agent: agent.id };
    }
    const maxAttempts = task.maxAttempts ?? 3;
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await executor(task, agent);
        dedupe.remember(task.idempotencyKey ?? task.id, result);
        results.set(task.id, result);
        log("task.done", { id: task.id, agent: agent.id, attempt });
        return { id: task.id, status: "done", agent: agent.id, attempt, result };
      } catch (err) {
        lastErr = err;
        log("task.attempt_failed", { id: task.id, attempt, error: String(err?.message ?? err), backoffMs: backoffMs(attempt) });
      }
    }
    deadLetter.add(task, `exhausted:${String(lastErr?.message ?? lastErr)}`, maxAttempts);
    log("task.dead_letter", { id: task.id, attempts: maxAttempts });
    return { id: task.id, status: "dead_letter", attempts: maxAttempts };
  }

  /**
   * Run a DAG. freeMB drives the RAM governor (concurrency + heavy deferral).
   * Tasks whose deps did not complete are skipped (reported, not run).
   */
  async function runDag(tasks, executor, { freeMB = 2048, approvalNonces = {} } = {}) {
    for (const t of tasks) assertTask(t);
    const gov = governorForFreeMB(freeMB);
    log("dag.start", { tasks: tasks.length, tier: gov.tier, concurrency: gov.concurrency });
    const order = dispatchOrder(tasks).map((t) => t.id);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const outcomes = new Map();
    if (gov.paused) {
      for (const id of order) outcomes.set(id, { id, status: "paused_governor" });
      log("dag.paused", { freeMB });
      return { outcomes: [...outcomes.values()], governor: gov };
    }
    // Level-by-level so concurrency cap is real, deps always settle first.
    const done = new Set();
    let remaining = [...order];
    while (remaining.length) {
      const ready = remaining.filter((id) =>
        (byId.get(id).dependsOn ?? []).every((d) => done.has(d)));
      if (!ready.length) { // deps failed/queued: report rest as blocked
        for (const id of remaining) outcomes.set(id, { id, status: "blocked_dep" });
        break;
      }
      for (let i = 0; i < ready.length; i += gov.concurrency) {
        const batch = ready.slice(i, i + gov.concurrency)
          .filter((id) => {
            const t = byId.get(id);
            if (t.payload?.heavy && gov.heavyDeferred) {
              outcomes.set(id, { id, status: "deferred_heavy" });
              log("task.deferred_heavy", { id, freeMB });
              return false;
            }
            return true;
          });
        const settled = await Promise.all(batch.map((id) => executeOne(byId.get(id), executor, approvalNonces)));
        for (const o of settled) {
          outcomes.set(o.id, o);
          if (o.status === "done" || o.status === "deduped") done.add(o.id);
        }
      }
      remaining = remaining.filter((id) => !outcomes.has(id));
    }
    log("dag.end", { done: done.size, total: tasks.length });
    return { outcomes: order.map((id) => outcomes.get(id)), governor: gov };
  }

  /** Reconnect cloud<->offline link, flush outbox, execute queued tasks. */
  async function reconnectAndResume(executor, { approvalNonces = {} } = {}) {
    const sync = await relay.reconnect();
    log("relay.reconnect", sync);
    const resumed = [];
    for (const [id, task] of [...pendingOffline]) {
      pendingOffline.delete(id);
      resumed.push(await executeOne(task, executor, approvalNonces));
    }
    return { sync, resumed };
  }

  return {
    registry, approvals, leases, ledger, relay, dedupe, deadLetter, results,
    registerAgent, approve, runDag, reconnectAndResume,
    disconnect: () => { relay.disconnect(); log("relay.disconnect", {}); },
    heartbeat: (id, patch) => registry.heartbeat(id, now(), patch),
    sweep: () => { const expired = registry.sweep(); const reaped = leases.reap(); log("sweep", { expired, reaped: reaped.length }); return { expired, reaped }; },
    verifyLedger: () => ledger.verify(),
    get pendingOfflineCount() { return pendingOffline.size; },
  };
}
