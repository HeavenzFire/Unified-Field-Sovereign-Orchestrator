import { test } from "node:test";
import assert from "node:assert/strict";
import { createLegion } from "../src/legion.mjs";

const T = (id, capability, dependsOn = [], extra = {}) =>
  ({ id, capability, idempotencyKey: `k-${id}`, payload: {}, dependsOn, ...extra });
const exec = async (task, agent) => ({ by: agent.id, echo: task.id });

function seeded() {
  const legion = createLegion();
  legion.registerAgent({ id: "cloud-1", kind: "cloud", capabilities: ["code", "qa"] });
  legion.registerAgent({ id: "zdh-1", kind: "offline", capabilities: ["local-exec"] });
  return legion;
}

test("DAG runs in dependency order, ledger verifies", async () => {
  const legion = seeded();
  const { outcomes } = await legion.runDag(
    [T("b", "code", ["a"]), T("a", "code")], exec, { freeMB: 2048 });
  assert.deepEqual(outcomes.map((o) => o.status), ["done", "done"]);
  assert.equal(legion.verifyLedger().ok, true);
});

test("approval gate: no nonce denied, valid nonce once, replay denied", async () => {
  const legion = seeded();
  const gated = T("g", "qa", [], { requiresApproval: true });
  let r = await legion.runDag([gated], exec, {});
  assert.equal(r.outcomes[0].status, "approval_denied");
  const a = legion.approve(gated);
  r = await legion.runDag([{ ...gated, idempotencyKey: "k-g2" }], exec,
    { approvalNonces: { g: a.nonce } });
  assert.equal(r.outcomes[0].status, "done");
  const replay = legion.approvals.consume({ task_id: "g", payload: {}, nonce: a.nonce });
  assert.deepEqual([replay.ok, replay.reason], [false, "replay"]);
});

test("offline queue then reconnect resume; cloud work continues", async () => {
  const legion = seeded();
  legion.disconnect();
  const r = await legion.runDag(
    [T("l1", "local-exec", [], { prefer: "offline" }), T("c1", "code")], exec, {});
  assert.deepEqual(r.outcomes.map((o) => o.status), ["queued_offline", "done"]);
  const { sync, resumed } = await legion.reconnectAndResume(exec);
  assert.equal(sync.delivered, 1);
  assert.equal(resumed[0].status, "done");
  assert.equal(legion.pendingOfflineCount, 0);
});

test("retry then dead-letter; blocked dependents reported", async () => {
  const legion = seeded();
  const fail = async () => { throw new Error("boom"); };
  const r = await legion.runDag(
    [T("x", "code", [], { maxAttempts: 2 }), T("y", "code", ["x"])], fail, {});
  assert.equal(r.outcomes[0].status, "dead_letter");
  assert.equal(r.outcomes[1].status, "blocked_dep");
  assert.equal(legion.deadLetter.size, 1);
});

test("governor: pause under 350MB, heavy deferred under 700MB", async () => {
  const legion = seeded();
  let r = await legion.runDag([T("p", "code")], exec, { freeMB: 200 });
  assert.equal(r.outcomes[0].status, "paused_governor");
  r = await legion.runDag([T("h", "code", [], { payload: { heavy: true } })], exec, { freeMB: 500 });
  assert.equal(r.outcomes[0].status, "deferred_heavy");
});

test("idempotent re-run dedupes by key", async () => {
  const legion = seeded();
  await legion.runDag([T("d", "code")], exec, {});
  const r = await legion.runDag([T("d", "code")], exec, {});
  assert.equal(r.outcomes[0].status, "deduped");
});
