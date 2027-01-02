import test from 'node:test';
import assert from 'node:assert/strict';
import { assertBranch, unifyEngines, chiUnseen, swarmStep, attemptAbility, gate100 } from '../src/swarm.mjs';
import { verifyReceipt } from '../src/mcp-bridge-silos.mjs';

const engine = (id, weight, choice, score) => ({ id, weight, infer: () => ({ choice, score }) });

test('S01 Sigma engines -> 1 decision', () => assert.equal(unifyEngines([engine('a', 1, 'x', 1), engine('b', 1, 'y', 0.5)], {}).decision, 'x'));
test('S02 weights normalized to sum 1', () => {
  const { weights } = unifyEngines([engine('a', 2, 'x', 1), engine('b', 3, 'y', 1), engine('c', 5, 'x', 1)], {});
  assert.ok(Math.abs(Object.values(weights).reduce((a, b) => a + b, 0) - 1) < 1e-12);
});
test('S03 heavier engine wins', () => assert.equal(unifyEngines([engine('a', 1, 'x', 1), engine('b', 9, 'y', 1)], {}).decision, 'y'));
test('S04 tie break alphabetical', () => assert.equal(unifyEngines([engine('a', 1, 'beta', 1), engine('b', 1, 'alpha', 1)], {}).decision, 'alpha'));
test('S05 duplicate engine rejected', () => assert.throws(() => unifyEngines([engine('a', 1, 'x', 1), engine('a', 1, 'y', 1)], {}), /duplicate/));
test('S06 chi_unseen flags novelty', () => assert.equal(chiUnseen(100, [0, 1, 2, 1, 0]).unseen, true));
test('S07 chi_unseen accepts seen-like value', () => assert.equal(chiUnseen(1, [0, 1, 2, 1, 0]).unseen, false));
test('S08 chi_unseen zero-variance seen set', () => {
  assert.equal(chiUnseen(5, [5, 5]).unseen, false);
  assert.equal(chiUnseen(6, [5, 5]).unseen, true);
});
test('S09 swarmStep seals receipt and minimizes drift', () => {
  const r = swarmStep({
    engines: [engine('a', 1, 'ship', 1), engine('b', 2, 'ship', 1)],
    input: { value: 0.5 }, seen: [0, 0.5, 1], state: [2, 0], baseline: [0, 0], branch: 'feat/mcp-bridge-silos',
  });
  assert.equal(r.decision, 'ship');
  assert.ok(r.driftAfter < r.driftBefore);
  assert.equal(verifyReceipt(r), true);
});
test('S10 branch != main enforced', () => {
  assert.throws(() => assertBranch('main'), /refusing/);
  assert.equal(assertBranch('feat/mcp-bridge-silos'), 'feat/mcp-bridge-silos');
});
test('S11 abilities -> impossible is refused, not faked', () => {
  assert.deepEqual(attemptAbility('recall'), { possible: true, ability: 'recall', silo: 'memory' });
  const no = attemptAbility('teleport');
  assert.equal(no.possible, false);
  assert.equal(no.nearest.length, 3);
  assert.equal(no.escalation, 'human-or-new-silo');
});
test('S12 100gate passes 100/100 deterministically', () => {
  assert.deepEqual(gate100(42), { trials: 100, passed: 100, gate: true });
  assert.deepEqual(gate100(42), gate100(42));
});
