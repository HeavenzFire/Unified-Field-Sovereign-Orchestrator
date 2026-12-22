import { test } from "node:test";
import assert from "node:assert/strict";
import { Outbox, payloadHash } from "../src/outbox.mjs";
import { Relay } from "../src/relay.mjs";

const task = (id, n) => ({ id, kind: "task", payload: { n } });
const result = (id, n) => ({ id, kind: "result", payload: { n } });

test("offline: send queues tasks/results in order, nothing delivered", async () => {
  const relay = new Relay({ online: false });
  assert.deepEqual(await relay.send(task("t1", 1)), { status: "queued", id: "t1", queued: true, position: 1 });
  assert.equal((await relay.send(result("r1", 2))).status, "queued");
  assert.equal((await relay.send(task("t2", 3))).position, 3);
  assert.equal(relay.queued, 3);
  assert.deepEqual(relay.inbox, []);
  assert.deepEqual(relay.outbox.pending().map((i) => i.id), ["t1", "r1", "t2"]);
  // Re-sending an already-queued id+payload is a duplicate, not a second copy.
  assert.equal((await relay.send(task("t1", 1))).status, "duplicate");
  assert.equal(relay.queued, 3);
});

test("reconnect: flushes queued items in order with sync report counts", async () => {
  const relay = new Relay({ online: false });
  await relay.send(task("t1", 1));
  await relay.send(result("r1", 2));
  await relay.send(task("t2", 3));
  const report = await relay.reconnect();
  assert.deepEqual(report, { online: true, delivered: 3, skipped: 0, conflicts: 0, remaining: 0, error: null });
  assert.deepEqual(relay.inbox.map((i) => i.id), ["t1", "r1", "t2"]);
  assert.equal(relay.queued, 0);
  // Second reconnect is a clean no-op.
  assert.equal((await relay.reconnect()).delivered, 0);
});

test("online: send delivers immediately; toggle drops to queueing", async () => {
  const relay = new Relay();
  assert.equal((await relay.send(task("t1", 1))).status, "delivered");
  assert.equal((await relay.send(task("t1", 1))).status, "duplicate");
  assert.equal(relay.inbox.length, 1);
  assert.equal(relay.toggle(), false);
  assert.equal((await relay.send(task("t2", 2))).status, "queued");
  assert.equal(relay.toggle(), true);
  assert.equal((await relay.sync()).delivered, 1);
  assert.deepEqual(relay.inbox.map((i) => i.id), ["t1", "t2"]);
});

test("replay idempotence: already-applied ids are skipped, handler runs once", async () => {
  const outbox = new Outbox();
  const batch = [task("t1", 1), result("r1", 2)];
  const applied = [];
  const apply = (item) => applied.push(item.id);
  assert.deepEqual(await outbox.replay(batch, apply),
    { applied: 2, skipped: 0, conflicts: 0, conflictIds: [] });
  assert.deepEqual(await outbox.replay(batch, apply),
    { applied: 0, skipped: 2, conflicts: 0, conflictIds: [] });
  assert.deepEqual(applied, ["t1", "r1"]);
  // Payload key order does not change the hash, so this is a skip, not a conflict.
  assert.equal(payloadHash({ a: 1, b: 2 }), payloadHash({ b: 2, a: 1 }));
  const reordered = [{ id: "t1", kind: "task", payload: { n: 1 } }];
  assert.equal((await outbox.replay(reordered, apply)).skipped, 1);
});

test("conflict: same id, different payload hash -> conflict list, first wins", async () => {
  const relay = new Relay({ online: false });
  await relay.send(task("t1", 1));
  assert.equal((await relay.send(task("t1", 99))).status, "conflict");
  assert.equal(relay.queued, 1); // conflicting copy was not queued
  const conflicts = relay.outbox.conflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].id, "t1");
  assert.equal(conflicts[0].existingHash, payloadHash({ n: 1 }));
  assert.equal(conflicts[0].incomingHash, payloadHash({ n: 99 }));
  await relay.reconnect();
  assert.deepEqual(relay.inbox, [task("t1", 1)]); // original delivered
  // Conflict also detected against an already-applied id, online and on replay.
  assert.equal((await relay.send(task("t1", 7))).status, "conflict");
  const applied = [];
  const report = await relay.outbox.replay([task("t1", 7), task("t2", 2)], (i) => applied.push(i.id));
  assert.deepEqual(report, { applied: 1, skipped: 0, conflicts: 1, conflictIds: ["t1"] });
  assert.deepEqual(applied, ["t2"]);
  // The replayed t1/{n:7} conflict is the same one already recorded: deduped.
  assert.equal(relay.outbox.conflicts().length, 2);
});

test("flush stops on delivery error, preserves order, retry succeeds", async () => {
  let failOn = "r1";
  const delivered = [];
  const relay = new Relay({
    online: false,
    onDeliver: (item) => {
      if (item.id === failOn) throw new Error("link dropped");
      delivered.push(item.id);
    },
  });
  await relay.send(task("t1", 1));
  await relay.send(result("r1", 2));
  await relay.send(task("t2", 3));
  const report = await relay.reconnect();
  assert.deepEqual(report, { online: true, delivered: 1, skipped: 0, conflicts: 0, remaining: 2, error: "link dropped" });
  assert.deepEqual(relay.outbox.pending().map((i) => i.id), ["r1", "t2"]);
  failOn = null;
  assert.equal((await relay.reconnect()).delivered, 2);
  assert.deepEqual(delivered, ["t1", "r1", "t2"]);
});

test("sync while down is a no-op; failed online send falls back to queue", async () => {
  const relay = new Relay({ online: false });
  await relay.send(task("t1", 1));
  assert.deepEqual(await relay.sync(),
    { online: false, delivered: 0, skipped: 0, conflicts: 0, remaining: 1, error: null });
  assert.deepEqual(relay.inbox, []);

  const flaky = new Relay({ onDeliver: () => { throw new Error("peer down"); } });
  const sent = await flaky.send(task("t9", 9));
  assert.equal(sent.status, "queued");
  assert.equal(sent.queuedAfterError, true);
  assert.equal(flaky.queued, 1);
});

test("flush skips ids applied via replay while queued (no double delivery)", async () => {
  const relay = new Relay({ online: false });
  await relay.send(task("t1", 1));
  await relay.send(task("t2", 2));
  // Peer already applied t1 through another path before we reconnect.
  await relay.outbox.replay([task("t1", 1)], () => {});
  const report = await relay.reconnect();
  assert.deepEqual(report, { online: true, delivered: 1, skipped: 1, conflicts: 0, remaining: 0, error: null });
  assert.deepEqual(relay.inbox.map((i) => i.id), ["t2"]);
});
