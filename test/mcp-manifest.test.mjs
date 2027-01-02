import test from 'node:test';
import assert from 'node:assert/strict';
import { validateManifest, authorize, manifestHash, permissionsHash } from '../src/mcp-manifest.mjs';
import { sealJsonl, verifyJsonl, anchorOf, generatePairs, validatePairs, datasetHash } from '../src/receipt-jsonl.mjs';
import { swarmStep } from '../src/swarm.mjs';
test('M01 manifest valid, 21 tools exactly once', () => { const v = validateManifest(); assert.deepEqual(v.errors, []); assert.equal(v.tools, 21); });
test('M02 manifest/permissions hashes sealed format', () => { assert.match(manifestHash, /^[0-9a-f]{64}$/); assert.match(permissionsHash, /^[0-9a-f]{64}$/); });
test('M03 authorize allow via bridge', () => assert.equal(authorize('reader', 'memory.recall', { via: 'mcp-bridge' }).allow, true));
test('M04 default deny unknown role/tool', () => {
  assert.equal(authorize('nobody', 'memory.recall', { via: 'mcp-bridge' }).allow, false);
  assert.equal(authorize('reader', 'action.execute', { via: 'mcp-bridge' }).allow, false);
  assert.equal(authorize('reader', 'nope.nope', { via: 'mcp-bridge' }).allow, false);
});
test('M05 bridge-only + veto precedence', () => {
  assert.equal(authorize('reader', 'memory.recall', { via: 'direct' }).allow, false);
  assert.equal(authorize('reader', 'memory.recall', { via: 'mcp-bridge' }, { vetoed: true }).reason, 'safety.veto');
});
test('M06 math checks Sigma=1, chi escalate, NaN denied', () => {
  assert.equal(authorize('planner', 'reasoning.infer', { via: 'mcp-bridge', weights: [0.25, 0.75] }).allow, true);
  assert.equal(authorize('planner', 'reasoning.infer', { via: 'mcp-bridge', weights: [0.5, 0.4] }).allow, false);
  assert.equal(authorize('planner', 'reasoning.infer', { via: 'mcp-bridge', chi: 9 }).escalate, true);
  assert.equal(authorize('planner', 'reasoning.infer', { via: 'mcp-bridge', drift: NaN }).allow, false);
});
test('M07 unseen swarm ESCALATE no decision', () => {
  const r = swarmStep({ engines: [{ id: 'a', weight: 1, infer: () => ({ choice: 'x', score: 1 }) }], input: { value: 100 }, seen: [0, 1, 2], state: [2, 0], baseline: [0, 0], branch: 'feat/mcp-bridge-silos' });
  assert.equal(r.decision, null); assert.equal(r.escalate, true);
});
test('M08 receipt JSONL verifies with anchor', () => {
  const text = sealJsonl([{ a: 1 }, { b: 2 }, { c: 3 }]);
  assert.equal(verifyJsonl(text, anchorOf(text)).ok, true);
});
test('M09 JSONL tamper edit/reorder/drop/truncate/duplicate fail', () => {
  const text = sealJsonl([{ a: 1 }, { b: 2 }, { c: 3 }]);
  const anchor = anchorOf(text); const lines = text.trim().split('\n');
  assert.equal(verifyJsonl(text.replace('"a":1', '"a":9'), anchor).ok, false);
  assert.equal(verifyJsonl([lines[1], lines[0], lines[2]].join('\n'), anchor).ok, false);
  assert.equal(verifyJsonl([lines[0], lines[2]].join('\n'), anchor).ok, false);
  assert.equal(verifyJsonl(lines.slice(0, 2).join('\n'), anchor).ok, false);
  assert.equal(verifyJsonl([...lines, lines[2]].join('\n'), anchor).ok, false);
});
test('M10 paired dataset 100 real pairs validate', () => {
  const pairs = generatePairs(100); const v = validatePairs(pairs);
  assert.deepEqual(v.errors, []); assert.equal(v.count, 100);
  assert.match(datasetHash(pairs), /^[0-9a-f]{64}$/);
});
