import test from 'node:test';
import assert from 'node:assert/strict';
import { SILOS, PIPELINE, getSilo, createBridge, nextAbilities, drift, minimizeDrift, chiOutliers, aggregate, consensus, canonical, hash, makeReceipt, verifyReceipt } from '../src/mcp-bridge-silos.mjs';

test('01 exactly 10 silos', () => assert.equal(SILOS.length, 10));
test('02 nine domain silos', () => assert.equal(SILOS.filter((s) => s.kind === 'domain').length, 9));
test('03 one bridge silo', () => assert.equal(SILOS.filter((s) => s.kind === 'bridge').length, 1));
test('04 bridge is the outlier', () => assert.deepEqual(SILOS.filter((s) => s.outlier).map((s) => s.id), ['mcp-bridge']));
test('05 silo ids unique', () => assert.equal(new Set(PIPELINE).size, 10));
test('06 every silo has abilities', () => assert.ok(SILOS.every((s) => s.abilities.length >= 2)));
test('07 pipeline ends at bridge', () => assert.equal(PIPELINE.at(-1), 'mcp-bridge'));
test('08 getSilo rejects unknown', () => assert.throws(() => getSilo('nope'), /unknown silo/));
test('09 route via bridge succeeds', () => {
  const b = createBridge();
  const e = b.route({ from: 'reasoning', to: 'planning', ability: 'plan', payload: { goal: 'x' } });
  assert.equal(e.via, 'mcp-bridge'); assert.equal(e.seq, 1);
});
test('10 direct silo-to-silo route rejected', () => assert.throws(() => createBridge().route({ from: 'reasoning', to: 'planning', ability: 'plan', via: 'direct' }), /only via/));
test('11 route rejects unknown ability', () => assert.throws(() => createBridge().route({ from: 'reasoning', to: 'planning', ability: 'fly' }), /lacks ability/));
test('12 audit log records in order', () => {
  const b = createBridge();
  b.route({ from: 'identity', to: 'memory', ability: 'recall' });
  b.route({ from: 'memory', to: 'reasoning', ability: 'infer' });
  assert.deepEqual(b.audit.map((e) => e.seq), [1, 2]);
});
test('13 abilities -> next silo', () => assert.deepEqual(nextAbilities('identity'), ['recall', 'store']));
test('14 abilities -> next at end is empty', () => assert.deepEqual(nextAbilities('mcp-bridge'), []));
test('15 drift zero when identical', () => assert.equal(drift([1, 2], [1, 2]), 0));
test('16 drift is RMS distance', () => assert.equal(drift([3, 4], [0, 0]), Math.sqrt(12.5)));
test('17 drift rejects length mismatch', () => assert.throws(() => drift([1], [1, 2]), /mismatch/));
test('18 minimizeDrift halves drift at alpha 0.5', () => assert.equal(drift(minimizeDrift([2, 4], [0, 0], 0.5), [0, 0]), drift([2, 4], [0, 0]) / 2));
test('19 minimizeDrift alpha 1 reaches baseline', () => assert.deepEqual(minimizeDrift([2, 4], [1, 1], 1), [1, 1]));
test('20 minimizeDrift rejects alpha out of range', () => assert.throws(() => minimizeDrift([1], [0], 2), /alpha/));
test('21 chi flags extreme outlier', () => {
  const r = chiOutliers([0, 0, 0, 0, 0, 0, 0, 0, 0, 100]);
  assert.equal(r.at(-1).outlier, true); assert.ok(r.at(-1).chi > 2);
});
test('22 chi flags nothing when uniform', () => assert.ok(chiOutliers([5, 5, 5]).every((r) => !r.outlier && r.chi === 0)));
test('23 Sigma sums all AI contributors', () => assert.deepEqual(aggregate([{ a: 1, b: 2 }, { a: 3 }, { b: 1, c: 5 }]), { a: 4, b: 3, c: 5 }));
test('24 consensus takes max total', () => assert.equal(consensus([{ a: 1 }, { b: 9 }, { a: 2 }]).option, 'b'));
test('25 consensus tie is deterministic', () => assert.equal(consensus([{ b: 1 }, { a: 1 }]).option, 'a'));
test('26 canonical JSON ignores key order', () => assert.equal(canonical({ b: 1, a: { d: 4, c: 3 } }), canonical({ a: { c: 3, d: 4 }, b: 1 })));
test('27 receipt = h(hash(R without receipt)) and verifies', () => {
  const r = makeReceipt({ branch: 'feat/mcp-bridge-silos', silos: 10, tests: '28/28' });
  assert.match(r.receipt, /^[0-9a-f]{64}$/);
  assert.equal(r.receipt, hash(hash(canonical({ branch: 'feat/mcp-bridge-silos', silos: 10, tests: '28/28' }))));
  assert.equal(verifyReceipt(r), true);
  assert.equal(makeReceipt({ ...r, receipt: 'ignored' }).receipt, r.receipt);
});
test('28 tampered receipt fails verification', () => {
  const r = makeReceipt({ silos: 10 });
  assert.equal(verifyReceipt({ ...r, silos: 9 }), false);
});
