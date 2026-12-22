import { test } from "node:test";
import assert from "node:assert/strict";
import { Registry } from "../src/registry.mjs";
import { validateTask, pickAgent, IdempotencyStore } from "../src/contract.mjs";
import { dispatchOrder, readyTasks, backoffMs, retrySchedule, DeadLetterQueue } from "../src/dag.mjs";

const task = (id, extra = {}) => ({ id, capability: "infer", idempotencyKey: `k-${id}`, ...extra });

test("registry: cloud+offline register, heartbeat extends lease", () => {
  const r = new Registry({ leaseMs: 1000, staleMs: 400 });
  r.register({ id: "c1", kind: "cloud", capabilities: ["infer"] }, 0);
  r.register({ id: "o1", kind: "offline", capabilities: ["infer", "embed"] }, 0);
  assert.equal(r.size, 2);
  assert.equal(r.get("o1", 0).kind, "offline");
  r.heartbeat("c1", 900);
  assert.equal(r.get("c1", 900).leaseExpiresAt, 1900);
  assert.throws(() => r.register({ id: "x", kind: "edge", capabilities: [] }, 0), /cloud.*offline/);
  assert.throws(() => r.heartbeat("nope", 0), /unknown agent/);
});

test("registry: health online -> stale -> offline and sweep expiry", () => {
  const r = new Registry({ leaseMs: 1000, staleMs: 400 });
  r.register({ id: "a", kind: "cloud", capabilities: ["infer"] }, 0);
  assert.equal(r.health("a", 400), "online");
  assert.equal(r.health("a", 401), "stale");
  assert.equal(r.health("a", 1000), "stale");
  assert.equal(r.health("a", 1001), "offline");
  assert.equal(r.health("missing", 0), "offline");
  assert.deepEqual(r.findByCapability("infer", 401), []); // stale excluded by default
  assert.equal(r.findByCapability("infer", 401, { includeStale: true }).length, 1);
  assert.deepEqual(r.sweep(1001), ["a"]);
  assert.equal(r.size, 0);
  assert.deepEqual(r.sweep(2000), []);
});

test("contract: validation accepts good, rejects bad with reasons", () => {
  assert.equal(validateTask(task("t1")).ok, true);
  const bad = validateTask({ id: "", capability: 3, dependsOn: ["x"], maxAttempts: 0, prefer: "edge" });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 4);
  assert.equal(validateTask(task("t2", { dependsOn: ["t2"] })).ok, false);
  assert.equal(validateTask(null).ok, false);
});

test("routing: online > stale, prefer kind, lowest load, offline excluded", () => {
  const r = new Registry({ leaseMs: 1000, staleMs: 400 });
  r.register({ id: "cloud-busy", kind: "cloud", capabilities: ["infer"], load: 5 }, 0);
  r.register({ id: "cloud-idle", kind: "cloud", capabilities: ["infer"], load: 1 }, 0);
  r.register({ id: "off-idle", kind: "offline", capabilities: ["infer"], load: 0 }, 0);
  r.register({ id: "other", kind: "cloud", capabilities: ["embed"] }, 0);
  assert.equal(pickAgent(r, task("t"), 0).id, "off-idle"); // lowest load
  assert.equal(pickAgent(r, task("t", { prefer: "cloud" }), 0).id, "cloud-idle");
  r.heartbeat("cloud-idle", 900); // only this one stays online
  assert.equal(pickAgent(r, task("t"), 950).id, "cloud-idle"); // online beats stale
  assert.equal(pickAgent(r, task("t", { capability: "nope" }), 0), null);
  assert.equal(pickAgent([{ id: "z", kind: "cloud", capabilities: ["infer"], health: "offline" }], task("t")), null);
});

test("dedupe: first claim wins, duplicate returns prior result, TTL expiry", () => {
  const s = new IdempotencyStore({ ttlMs: 1000 });
  assert.deepEqual(s.claim("k1", 0), { duplicate: false, result: null });
  s.remember("k1", { ok: 1 }, 10);
  assert.deepEqual(s.claim("k1", 20), { duplicate: true, result: { ok: 1 } });
  assert.equal(s.has("k1", 20), true);
  assert.equal(s.claim("k1", 2000).duplicate, false); // expired, reclaimable
  assert.equal(s.prune(5000), 1);
  assert.equal(s.size, 0);
});

test("dag: dispatch order respects deps and priority; readyTasks", () => {
  const tasks = [
    task("c", { dependsOn: ["a", "b"] }),
    task("b", { dependsOn: ["a"], priority: 1 }),
    task("a"),
    task("d", { priority: 9 }),
  ];
  const order = dispatchOrder(tasks).map((t) => t.id);
  assert.ok(order.indexOf("a") < order.indexOf("b"));
  assert.ok(order.indexOf("b") < order.indexOf("c"));
  assert.equal(order[0], "d"); // highest priority among initially-ready
  assert.deepEqual(readyTasks(tasks, new Set(["a", "d"])).map((t) => t.id), ["b"]);
});

test("dag: cycle, unknown dep, duplicate id rejected", () => {
  assert.throws(() => dispatchOrder([task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] })]), /cycle/);
  assert.throws(() => dispatchOrder([task("a", { dependsOn: ["ghost"] })]), /unknown/);
  assert.throws(() => dispatchOrder([task("a"), task("a")]), /duplicate/);
});

test("backoff: pure exponential schedule with cap", () => {
  assert.deepEqual(retrySchedule(4, { baseMs: 100, factor: 2, maxMs: 1000 }), [100, 200, 400]);
  assert.deepEqual(retrySchedule(1), []);
  assert.equal(backoffMs(10, { baseMs: 100, maxMs: 1000 }), 1000);
  assert.equal(backoffMs(2, { jitterMs: 50, seed: 7 }), backoffMs(2, { jitterMs: 50, seed: 7 })); // deterministic
  assert.throws(() => backoffMs(0), /attempt/);
});

test("dead-letter: only after attempts exhausted, list/remove", () => {
  const dlq = new DeadLetterQueue();
  const t = task("t1", { maxAttempts: 3 });
  assert.equal(dlq.fail(t, new Error("boom"), 1, 0), null);
  assert.equal(dlq.fail(t, new Error("boom"), 2, 0), null);
  const entry = dlq.fail(t, new Error("boom"), 3, 100);
  assert.equal(entry.error, "boom");
  assert.equal(entry.attempts, 3);
  assert.equal(dlq.size, 1);
  assert.equal(dlq.get("t1").deadAt, 100);
  assert.equal(dlq.remove("t1"), true);
  assert.equal(dlq.size, 0);
});
