// Crash-recovery proof: drop the instance, reopen the same directory,
// and the state must be exactly what the last successful call reported.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDurableState } from "../src/durable.mjs";

const freshDir = () => mkdtempSync(path.join(tmpdir(), "legion-durable-"));

test("ledger survives restart, verifies, and continues the chain", () => {
  const dir = freshDir();
  let s = openDurableState(dir);
  s.ledger.append({ type: "task.done", data: { id: "t1" } });
  s.ledger.append({ type: "task.done", data: { id: "t2" } });
  const headBefore = s.ledger.head();
  s = openDurableState(dir); // simulated crash + restart
  assert.equal(s.ledger.entries().length, 2);
  assert.equal(s.ledger.head(), headBefore);
  assert.equal(s.ledger.verify().ok, true);
  const third = s.ledger.append({ type: "task.done", data: { id: "t3" } });
  assert.equal(third.seq, 2);
  assert.equal(third.prev_hash, headBefore);
});

test("tampered ledger on disk refuses to open", () => {
  const dir = freshDir();
  const s = openDurableState(dir);
  s.ledger.append({ type: "task.done", data: { id: "t1", amount: 1 } });
  const file = s.files.ledgerFile;
  writeFileSync(file, readFileSync(file, "utf8").replace('"amount":1', '"amount":999'));
  assert.throws(() => openDurableState(dir), /fails verify/);
});

test("burned approval nonce stays burned across restart (no replay after crash)", () => {
  const dir = freshDir();
  let s = openDurableState(dir);
  const issued = s.approvals.issue({ task_id: "pay-1", payload: { amount: 299 }, ttlMs: 60_000 });
  const ok = s.approvals.consume({ task_id: "pay-1", payload: { amount: 299 }, nonce: issued.nonce });
  assert.equal(ok.ok, true);
  s = openDurableState(dir); // crash + restart
  const replay = s.approvals.consume({ task_id: "pay-1", payload: { amount: 299 }, nonce: issued.nonce });
  assert.deepEqual(replay, { ok: false, reason: "replay" });
});

test("unconsumed approval issued before crash is still consumable once after", () => {
  const dir = freshDir();
  let s = openDurableState(dir);
  const issued = s.approvals.issue({ task_id: "t9", payload: "x", ttlMs: 60_000 });
  s = openDurableState(dir);
  assert.equal(s.approvals.consume({ task_id: "t9", payload: "x", nonce: issued.nonce }).ok, true);
  assert.equal(s.approvals.consume({ task_id: "t9", payload: "x", nonce: issued.nonce }).ok, false);
});

test("queued outbox work survives restart and delivers exactly once", async () => {
  const dir = freshDir();
  let s = openDurableState(dir);
  s.outbox.enqueue({ id: "a", payload: { n: 1 } });
  s.outbox.enqueue({ id: "b", payload: { n: 2 } });
  s = openDurableState(dir); // crash while ZDH link down
  assert.equal(s.outbox.size, 2);
  const delivered = [];
  const report = await s.outbox.flush((item) => delivered.push(item.id));
  assert.deepEqual(delivered, ["a", "b"]);
  assert.equal(report.delivered, 2);
  s = openDurableState(dir); // crash again after delivery
  assert.equal(s.outbox.size, 0);
  assert.equal(s.outbox.hasApplied("a"), true);
  assert.equal(s.outbox.enqueue({ id: "a", payload: { n: 1 } }).status, "duplicate");
  assert.equal(s.outbox.enqueue({ id: "a", payload: { n: 999 } }).status, "conflict");
});

test("torn final append is repaired before the next append", () => {
  const dir = freshDir();
  let s = openDurableState(dir);
  s.ledger.append({ type: "ok", data: 1 });
  appendFileSync(s.files.ledgerFile, '{"seq":1,"type":"tor'); // torn write, no newline
  s = openDurableState(dir);
  assert.equal(s.ledger.entries().length, 1);
  s.ledger.append({ type: "ok", data: 2 });
  s = openDurableState(dir);
  assert.equal(s.ledger.entries().length, 2);
  assert.equal(s.ledger.verify().ok, true);
});

test("complete malformed JSONL record refuses to open", () => {
  const dir = freshDir();
  const s = openDurableState(dir);
  s.ledger.append({ type: "ok", data: 1 });
  appendFileSync(s.files.ledgerFile, '{"broken":true}\n');
  assert.throws(() => openDurableState(dir), /corrupt JSONL/);
});

