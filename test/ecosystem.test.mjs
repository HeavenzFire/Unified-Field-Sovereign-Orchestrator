import test from 'node:test';
import assert from 'node:assert/strict';
import { createField, fieldDrift, coherence, refineAllSilos, refineContinuously, createQuota, lawfulBackoffMs, ecosystemStep, ecosystemGate100 } from '../src/ecosystem.mjs';
import { verifyReceipt } from '../src/mcp-bridge-silos.mjs';
const baseline = () => createField(2, 0);
const perturbed = () => Object.fromEntries(Object.keys(createField()).map((id, i) => [id, [i - 5, 5 - i]]));
test('E01 one field holds all 10 silos', () => assert.equal(Object.keys(createField()).length, 10));
test('E02 field drift zero at baseline', () => assert.equal(fieldDrift(baseline(), baseline()), 0));
test('E03 coherence 1 at baseline, less perturbed', () => { assert.equal(coherence(baseline(), baseline()), 1); assert.ok(coherence(perturbed(), baseline()) < 1); });
test('E04 refine all silos halves drift', () => { const r = refineAllSilos(perturbed(), baseline(), 0.5); assert.ok(Math.abs(r.driftAfter - r.driftBefore / 2) < 1e-12); });
test('E05 continuous refine converges decreasing', () => { const r = refineContinuously(perturbed(), baseline()); assert.equal(r.converged, true); assert.ok(r.history.every((d, i) => i === 0 || d < r.history[i - 1])); });
test('E06 alpha outside (0,1) rejected', () => assert.throws(() => refineContinuously(perturbed(), baseline(), { alpha: 1 }), /alpha/));
test('E07 quota never exceeds, NaN-proof, epoch reset', () => {
  const q = createQuota(3);
  assert.equal(q.consume(NaN), false); assert.equal(q.consume(Infinity), false);
  assert.equal(q.consume(2), true); assert.equal(q.consume(2), false);
  assert.equal(q.reset(), false); assert.equal(q.reset(0), false); assert.equal(q.used, 2);
  assert.equal(q.reset(1), true); assert.equal(q.consume(3), true);
});
test('E08 backoff grows, caps, rejects NaN', () => {
  assert.equal(lawfulBackoffMs(0), 1000); assert.equal(lawfulBackoffMs(3), 8000); assert.equal(lawfulBackoffMs(99), 60000);
  assert.throws(() => lawfulBackoffMs(NaN)); assert.throws(() => lawfulBackoffMs(-1));
});
test('E09 receipts chain, seal fieldHash, verify', () => {
  const a = ecosystemStep({ field: perturbed(), baseline: baseline(), branch: 'feat/mcp-bridge-silos' });
  const b = ecosystemStep({ field: a.field, baseline: baseline(), branch: 'feat/mcp-bridge-silos', prevReceipt: a.record.receipt });
  assert.match(a.record.fieldHash, /^[0-9a-f]{64}$/);
  assert.equal(b.record.prevReceipt, a.record.receipt);
  assert.ok(verifyReceipt(a.record) && verifyReceipt(b.record));
  assert.equal(verifyReceipt({ ...a.record, fieldHash: '0'.repeat(64) }), false);
  assert.throws(() => ecosystemStep({ field: perturbed(), baseline: baseline(), branch: 'main' }), /refusing/);
});
test('E10 ecosystem 100gate 100/100', () => assert.deepEqual(ecosystemGate100(7), { trials: 100, passed: 100, gate: true }));
