import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApprovalStore, hashPayload } from '../src/approval.mjs';
import { createLeaseManager } from '../src/lease.mjs';
import { createLedger, verifyLedger, GENESIS_HASH } from '../src/ledger.mjs';

const clock = (start = 1_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
};

// --- approval ---
test('approval: valid consume succeeds exactly once, replay denied', () => {
  const c = clock();
  const store = createApprovalStore({ now: c.now });
  const payload = { action: 'deploy', n: 1 };
  const a = store.issue({ task_id: 't1', payload, ttlMs: 5_000 });
  assert.equal(a.payload_hash, hashPayload(payload));
  assert.equal(store.consume({ task_id: 't1', payload, nonce: a.nonce }).ok, true);
  assert.deepEqual(store.consume({ task_id: 't1', payload, nonce: a.nonce }),
    { ok: false, reason: 'replay' });
});

test('approval: expired denied (at and after expiry)', () => {
  const c = clock();
  const store = createApprovalStore({ now: c.now });
  const a = store.issue({ task_id: 't1', payload: 'x', ttlMs: 1_000 });
  c.advance(1_000);
  assert.deepEqual(store.consume({ task_id: 't1', payload: 'x', nonce: a.nonce }),
    { ok: false, reason: 'expired' });
});

test('approval: hash mismatch denied and does not burn nonce', () => {
  const store = createApprovalStore({ now: clock().now });
  const a = store.issue({ task_id: 't1', payload: { v: 1 }, ttlMs: 5_000 });
  assert.deepEqual(store.consume({ task_id: 't1', payload: { v: 2 }, nonce: a.nonce }),
    { ok: false, reason: 'hash_mismatch' });
  assert.equal(store.consume({ task_id: 't1', payload: { v: 1 }, nonce: a.nonce }).ok, true);
});

test('approval: task mismatch and unknown nonce denied', () => {
  const store = createApprovalStore({ now: clock().now });
  const a = store.issue({ task_id: 't1', payload: 'x', ttlMs: 5_000 });
  assert.equal(store.consume({ task_id: 't2', payload: 'x', nonce: a.nonce }).reason, 'task_mismatch');
  assert.equal(store.consume({ task_id: 't1', payload: 'x', nonce: 'f'.repeat(64) }).reason, 'not_found');
});

test('approval: payload hash is key-order independent; nonces unique', () => {
  assert.equal(hashPayload({ a: 1, b: { c: 2, d: 3 } }), hashPayload({ b: { d: 3, c: 2 }, a: 1 }));
  const store = createApprovalStore({ now: clock().now });
  const a = store.issue({ task_id: 't', payload: 'x', ttlMs: 1_000 });
  const b = store.issue({ task_id: 't', payload: 'x', ttlMs: 1_000 });
  assert.notEqual(a.nonce, b.nonce);
});

// --- lease ---
test('lease: create, conflict on held resource, release frees it', () => {
  const lm = createLeaseManager({ now: clock().now });
  const a = lm.create({ holder: 'w1', resource: 'gpu', ttlMs: 1_000 });
  assert.equal(a.ok, true);
  assert.equal(lm.create({ holder: 'w2', resource: 'gpu', ttlMs: 1_000 }).reason, 'held');
  assert.equal(lm.release({ id: a.lease.id, holder: 'w2' }).reason, 'not_holder');
  assert.equal(lm.release({ id: a.lease.id, holder: 'w1' }).ok, true);
  assert.equal(lm.create({ holder: 'w2', resource: 'gpu', ttlMs: 1_000 }).ok, true);
});

test('lease: renew extends expiry, only for holder', () => {
  const c = clock();
  const lm = createLeaseManager({ now: c.now });
  const { lease } = lm.create({ holder: 'w1', resource: 'r', ttlMs: 1_000 });
  c.advance(900);
  assert.equal(lm.renew({ id: lease.id, holder: 'w2', ttlMs: 1_000 }).reason, 'not_holder');
  const renewed = lm.renew({ id: lease.id, holder: 'w1', ttlMs: 1_000 });
  assert.equal(renewed.lease.expires_at, 1_000 + 900 + 1_000);
  c.advance(500); // past original expiry, inside renewed window
  assert.equal(lm.isActive(lease.id), true);
});

test('lease: expired lease cannot renew; reaper removes only expired', () => {
  const c = clock();
  const lm = createLeaseManager({ now: c.now });
  const short = lm.create({ holder: 'w1', resource: 'a', ttlMs: 500 }).lease;
  const long = lm.create({ holder: 'w1', resource: 'b', ttlMs: 5_000 }).lease;
  c.advance(500);
  assert.equal(lm.renew({ id: short.id, holder: 'w1', ttlMs: 500 }).reason, 'expired');
  const removed = lm.reap();
  assert.deepEqual(removed.map((l) => l.id), [short.id]);
  assert.deepEqual(lm.list().map((l) => l.id), [long.id]);
  assert.deepEqual(lm.reap(), []); // idempotent
  // reaped resource is immediately re-acquirable
  assert.equal(lm.create({ holder: 'w2', resource: 'a', ttlMs: 500 }).ok, true);
});

// --- ledger ---
function seededLedger() {
  const c = clock();
  const ledger = createLedger({ now: c.now });
  ledger.append({ type: 'approval.issued', data: { task_id: 't1' } });
  c.advance(10);
  ledger.append({ type: 'approval.consumed', data: { task_id: 't1' } });
  c.advance(10);
  ledger.append({ type: 'lease.created', data: { resource: 'gpu' } });
  return ledger;
}

test('ledger: append chains to genesis and verifies', () => {
  const ledger = seededLedger();
  const entries = ledger.entries();
  assert.equal(entries[0].prev_hash, GENESIS_HASH);
  assert.equal(entries[1].prev_hash, entries[0].hash);
  assert.deepEqual(ledger.verify(), { ok: true, count: 3, head: entries[2].hash });
  assert.deepEqual(verifyLedger([]), { ok: true, count: 0, head: GENESIS_HASH });
});

test('ledger: tampering with data is detected', () => {
  const entries = seededLedger().entries();
  entries[1].data.task_id = 'evil';
  assert.deepEqual(verifyLedger(entries), { ok: false, reason: 'hash', at: 1 });
});

test('ledger: tampering with hash, linkage, order, or deletion is detected', () => {
  const base = seededLedger().entries();
  const forged = structuredClone(base); forged[0].hash = 'a'.repeat(64);
  assert.equal(verifyLedger(forged).ok, false);
  const relinked = structuredClone(base); relinked[2].prev_hash = GENESIS_HASH;
  assert.deepEqual(verifyLedger(relinked), { ok: false, reason: 'prev_hash', at: 2 });
  assert.equal(verifyLedger([base[1], base[0], base[2]]).ok, false);
  assert.equal(verifyLedger([base[0], base[2]]).ok, false);
});

test('ledger: returned entries are copies, internal history unaffected', () => {
  const ledger = seededLedger();
  ledger.entries()[0].data.task_id = 'evil';
  assert.equal(ledger.verify().ok, true);
});
