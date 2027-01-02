import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import {
  createMeshForge, createJsonlSink, verifyReceipt, verifyReceiptChain, compareResourceSamples, createStdioMcpTool, createHttpMcpTool, sha256, createJsonlLeaseStore,
} from '../src/meshforge-runtime.mjs';

const capacity = () => ({ freeRamMb: 4096, workerSlots: 1, reserveRamMb: 256, otherSessionActive: false });
async function setup({ projectBudget = 100, capacityProvider = capacity } = {}) {
  const mesh = createMeshForge({ capacityProvider, projectBudget });
  const a = await mesh.registerAccount({ id: 'gpt-A', capabilities: ['infer', 'read'] }, 'account-A');
  const b = await mesh.registerAccount({ id: 'gpt-B', capabilities: ['infer'] }, 'account-B');
  const tool = await mesh.registerTool({ name: 'infer', capability: 'infer', requiredMemoryMb: 128, handler: async (input) => ({ choice: input.choice, score: input.score }) }, 'tool-infer');
  const leaseA = await mesh.claimLease({ leaseId: 'lease-A', accountId: 'gpt-A', branch: 'feat/meshforge-swarm-receipts-idle-gating', paths: ['src/a.mjs'] }, 'lease-A-claim');
  const leaseB = await mesh.claimLease({ leaseId: 'lease-B', accountId: 'gpt-B', branch: 'feat/meshforge-swarm-receipts-idle-gating', paths: ['src/b.mjs'] }, 'lease-B-claim');
  assert.ok(a.receipt && b.receipt && tool.receipt && leaseA.receipt && leaseB.receipt);
  assert.equal(leaseA.allowed, true);
  assert.equal(leaseB.allowed, true);
  return { mesh, a, b };
}

test('account capability union/intersection/provenance and shared budget are explicit', async () => {
  const { mesh } = await setup({ projectBudget: 7 });
  const t = mesh.accountTopology();
  assert.deepEqual(t.principals, ['gpt-A', 'gpt-B']);
  assert.deepEqual(t.capabilityUnion, ['infer', 'read']);
  assert.deepEqual(t.capabilityIntersection, ['infer']);
  assert.deepEqual(t.provenance.infer, ['gpt-A', 'gpt-B']);
  assert.deepEqual(t.budget, { limit: 7, used: 0, remaining: 7 });
  const snap = await mesh.snapshotAccounts('topology-snapshot');
  assert.equal(snap.receipt.kind, 'account.topology');
  assert.equal(verifyReceipt(snap.receipt), true);
});

test('branch leases deny overlapping file scopes across distinct principals', async () => {
  const { mesh } = await setup();
  const conflict = await mesh.claimLease({ leaseId: 'lease-conflict', accountId: 'gpt-B',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', paths: ['src/a.mjs/nested'] }, 'lease-conflict-request');
  assert.equal(conflict.allowed, false);
  const main = await mesh.claimLease({ leaseId: 'lease-main', accountId: 'gpt-B', branch: 'main', paths: ['docs/a.md'] }, 'lease-main-request');
  assert.equal(main.allowed, false);
  const traversal = await mesh.claimLease({ leaseId: 'lease-traversal', accountId: 'gpt-B',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', paths: ['../outside'] }, 'lease-traversal-request');
  assert.equal(traversal.allowed, false);
});

test('one tool invocation creates instance-start, tool-call and instance-stop receipts', async () => {
  const { mesh } = await setup();
  const result = await mesh.runTask({ requestId: 'tool-request-1', accountId: 'gpt-A',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'lease-A', toolName: 'infer',
    input: { choice: 'ship', score: 0.9 } });
  assert.equal(result.ok, true);
  assert.deepEqual(result.output, { choice: 'ship', score: 0.9 });
  assert.deepEqual(result.receipts.map((r) => r.kind), ['instance.start', 'tool.call', 'instance.stop']);
  for (const r of result.receipts) {
    assert.equal(r.requestId, 'tool-request-1');
    assert.match(r.inputHash, /^[a-f0-9]{64}$/);
    assert.ok(r.startedAt && r.finishedAt && Number.isFinite(r.durationMs));
    assert.equal(verifyReceipt(r), true);
  }
  assert.match(result.receipts[1].outputHash, /^[a-f0-9]{64}$/);
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.activeMemoryMb, 0);
  assert.deepEqual(mesh.idleState(), { idle: true, activeInstances: 0, activeMemoryMb: 0, persistentWorkers: 0 });
  assert.equal(mesh.verify().ok, true);
});

test('request replay is not executed twice and still emits a denial receipt', async () => {
  const { mesh } = await setup();
  let calls = 0;
  await mesh.registerTool({ name: 'counted', capability: 'infer', handler: async () => ({ calls: ++calls }) }, 'tool-counted');
  const args = { requestId: 'same-request', accountId: 'gpt-A', branch: 'feat/meshforge-swarm-receipts-idle-gating',
    leaseId: 'lease-A', toolName: 'counted', input: { x: 1 } };
  assert.equal((await mesh.runTask(args)).ok, true);
  const duplicate = await mesh.runTask(args);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.reason, /duplicate/);
  assert.equal(verifyReceipt(duplicate.receipt), true);
  assert.equal(calls, 1);
});

test('capacity gate fails closed at zero slots, low RAM, unknown state and parallel ownership', async () => {
  for (const sample of [
    { freeRamMb: 4096, workerSlots: 0, reserveRamMb: 256, otherSessionActive: false },
    { freeRamMb: 200, workerSlots: 1, reserveRamMb: 256, otherSessionActive: false },
    { freeRamMb: 4096, workerSlots: 1, reserveRamMb: 256 },
    { freeRamMb: 4096, workerSlots: 1, reserveRamMb: 256, otherSessionActive: true },
  ]) {
    const { mesh } = await setup({ capacityProvider: async () => sample });
    let calls = 0;
    await mesh.registerTool({ name: 'guarded', capability: 'infer', handler: async () => { calls++; return 'ran'; } }, 'tool-guarded');
    const result = await mesh.runTask({ requestId: 'capacity-' + String(sample.workerSlots) + '-' + String(sample.otherSessionActive),
      accountId: 'gpt-A', branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'lease-A',
      toolName: 'guarded', input: { task: 'must-not-run' } });
    assert.equal(result.ok, false);
    assert.match(result.reason, /capacity gate/);
    assert.equal(calls, 0);
  }
});

test('swarm wires two principals and tools serially into one deterministic decision', async () => {
  const { mesh } = await setup();
  await mesh.registerTool({ name: 'engine-A', capability: 'infer', handler: async () => ({ choice: 'alpha', score: 0.8 }) }, 'engine-A-register');
  await mesh.registerTool({ name: 'engine-B', capability: 'infer', handler: async () => ({ choice: 'alpha', score: 0.9 }) }, 'engine-B-register');
  const result = await mesh.runSwarm({ requestId: 'swarm-root', branch: 'feat/meshforge-swarm-receipts-idle-gating',
    input: { prompt: 'select' }, engines: [
      { accountId: 'gpt-A', leaseId: 'lease-A', toolName: 'engine-A', weight: 1 },
      { accountId: 'gpt-B', leaseId: 'lease-B', toolName: 'engine-B', weight: 2 },
    ] });
  assert.equal(result.ok, true);
  assert.equal(result.decision, 'alpha');
  assert.equal(result.engines, 2);
  assert.equal(result.receipt.kind, 'swarm.decision');
  assert.equal(result.receipt.engineReceipts.length, 6);
  assert.equal(verifyReceipt(result.receipt), true);
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.verify().ok, true);
});

test('failed tool is receipted and instance always stops', async () => {
  const { mesh } = await setup();
  await mesh.registerTool({ name: 'fails', capability: 'infer', handler: async () => { throw new Error('expected failure'); } }, 'tool-fails');
  const result = await mesh.runTask({ requestId: 'failure-request', accountId: 'gpt-A',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'lease-A', toolName: 'fails', input: { a: 1 } });
  assert.equal(result.ok, false);
  assert.deepEqual(result.receipts.map((r) => r.kind), ['instance.start', 'tool.call', 'instance.stop']);
  assert.equal(result.receipts[1].outcome, 'error');
  assert.equal(result.receipts[2].outcome, 'stopped_after_error');
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.verify().ok, true);
});

test('performance deltas are math-backed and reject missing metrics', () => {
  const r = compareResourceSamples(
    { cpuPercent: 0.5, workingSetMb: 900, privateBytesMb: 700, processCount: 12 },
    { cpuPercent: 4.5, workingSetMb: 1100, privateBytesMb: 850, processCount: 14 },
  );
  assert.deepEqual(r.delta, { cpuPercent: 4, workingSetMb: 200, privateBytesMb: 150, processCount: 2 });
  assert.throws(() => compareResourceSamples({ cpuPercent: NaN }, {}), /finite/);
});

test('durable JSONL sink persists independently verifiable chained receipts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'meshforge-receipts-'));
  try {
    const file = join(dir, 'receipts.jsonl');
    const { mesh } = await setup({ projectBudget: 5 });
    const durable = createMeshForge({ capacityProvider: capacity, projectBudget: 5, receiptSink: createJsonlSink(file) });
    await durable.registerAccount({ id: 'one', capabilities: ['infer'] }, 'durable-account');
    const rows = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(verifyReceiptChain(rows).ok, true);
    assert.equal(rows[0].requestId, 'durable-account');
    assert.equal(mesh.verify().ok, true);
    const restartedSink = createJsonlSink(file);
    await assert.rejects(restartedSink({ sequence: 1, previousHash: null, receipt: 'reset-attempt' }),
      /non-empty receipt log requires explicit recovery/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('one project budget is shared across both principals, never summed per account', async () => {
  const { mesh } = await setup({ projectBudget: 2 });
  const base = { branch: 'feat/meshforge-swarm-receipts-idle-gating', toolName: 'infer', input: { choice: 'x', score: 1 } };
  assert.equal((await mesh.runTask({ ...base, requestId: 'budget-A', accountId: 'gpt-A', leaseId: 'lease-A', cost: 1 })).ok, true);
  assert.equal((await mesh.runTask({ ...base, requestId: 'budget-B', accountId: 'gpt-B', leaseId: 'lease-B', cost: 1 })).ok, true);
  const denied = await mesh.runTask({ ...base, requestId: 'budget-over', accountId: 'gpt-A', leaseId: 'lease-A', cost: 1 });
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /budget/);
  assert.deepEqual(mesh.budget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(verifyReceipt(denied.receipt), true);
});

test('one available worker slot prevents overlapping instance execution', async () => {
  const { mesh } = await setup();
  let release;
  let signalStarted;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  const hold = new Promise((resolve) => { release = resolve; });
  await mesh.registerTool({ name: 'slow', capability: 'infer', handler: async () => { signalStarted(); await hold; return { done: true }; } }, 'tool-slow');
  const first = mesh.runTask({ requestId: 'serial-first', accountId: 'gpt-A', branch: 'feat/meshforge-swarm-receipts-idle-gating',
    leaseId: 'lease-A', toolName: 'slow', input: { n: 1 } });
  await started;
  assert.equal(mesh.activeInstances, 1);
  const second = await mesh.runTask({ requestId: 'serial-second', accountId: 'gpt-B', branch: 'feat/meshforge-swarm-receipts-idle-gating',
    leaseId: 'lease-B', toolName: 'infer', input: { choice: 'x', score: 1 } });
  assert.equal(second.ok, false);
  assert.match(second.reason, /capacity gate/);
  release();
  assert.equal((await first).ok, true);
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.verify().ok, true);
});


test('request IDs bind the complete invocation and reject altered replay parameters', async () => {
  const { mesh } = await setup();
  let calls = 0;
  await mesh.registerTool({ name: 'bound', capability: 'infer', handler: async () => ({ calls: ++calls }) }, 'bound-tool');
  const args = { requestId: 'bound-request', accountId: 'gpt-A', branch: 'feat/meshforge-swarm-receipts-idle-gating',
    leaseId: 'lease-A', toolName: 'bound', input: { x: 1 }, cost: 1 };
  assert.equal((await mesh.runTask(args)).ok, true);
  const collision = await mesh.runTask({ ...args, cost: 2 });
  assert.equal(collision.ok, false);
  assert.match(collision.reason, /collision/);
  assert.equal(calls, 1);
});

test('concurrent duplicate request cannot execute the handler twice', async () => {
  const { mesh } = await setup();
  let release;
  let startedResolve;
  let calls = 0;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  const hold = new Promise((resolve) => { release = resolve; });
  await mesh.registerTool({ name: 'slow-once', capability: 'infer', handler: async () => {
    calls++;
    startedResolve();
    await hold;
    return { calls };
  } }, 'slow-once-register');
  const args = { requestId: 'same-in-flight', accountId: 'gpt-A', branch: 'feat/meshforge-swarm-receipts-idle-gating',
    leaseId: 'lease-A', toolName: 'slow-once', input: { x: 1 } };
  const first = mesh.runTask(args);
  await started;
  const second = await mesh.runTask(args);
  assert.equal(second.ok, false);
  assert.match(second.reason, /in flight/);
  release();
  assert.equal((await first).ok, true);
  assert.equal(calls, 1);
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.verify().ok, true);
});

test('lease admission rejects ref aliases, dot segments and non-string paths', async () => {
  const { mesh } = await setup();
  let index = 0;
  for (const [branch, paths] of [
    ['refs/heads/main', ['docs/a.md']],
    ['feat/safe', ['docs/./private.md']],
    ['feat/safe', ['docs/../private.md']],
    ['feat/safe', [42]],
  ]) {
    const result = await mesh.claimLease({ leaseId: 'invalid-' + index++, accountId: 'gpt-A', branch, paths });
    assert.equal(result.allowed, false);
    assert.equal(verifyReceipt(result.receipt), true);
  }
});


test('MeshForge launches a real MCP stdio server only for admitted calls and tears it down', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'meshforge-mcp-stdio-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const serverPath = fileURLToPath(new URL('../src/sovereign-search-mcp.mjs', import.meta.url));
  const storePath = fileURLToPath(new URL('../src/sovereign-search-store.mjs', import.meta.url));
  const serverSource = await readFile(serverPath, 'utf8');
  const storeSource = await readFile(storePath, 'utf8');
  const adapter = createStdioMcpTool({
    command: process.execPath,
    args: [serverPath, '--data-dir', dir],
    cwd: process.cwd(),
    serverCodeHash: sha256({ serverSource, storeSource }),
    timeoutMs: 5000,
  });
  const { mesh } = await setup();
  await mesh.registerTool({
    name: 'mcp.ingest_text', capability: 'read', requiredMemoryMb: 64,
    implementationHash: adapter.implementationHash, handler: adapter.handler('ingest_text'),
  }, 'mcp-ingest-register');
  await mesh.registerTool({
    name: 'mcp.search_documents', capability: 'read', requiredMemoryMb: 64,
    implementationHash: adapter.implementationHash, handler: adapter.handler('search_documents'),
  }, 'mcp-search-register');
  await mesh.registerTool({
    name: 'mcp.verify_store', capability: 'read', requiredMemoryMb: 64,
    implementationHash: adapter.implementationHash, handler: adapter.handler('verify_store'),
  }, 'mcp-verify-register');
  const base = { accountId: 'gpt-A', branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'lease-A' };
  const ingest = await mesh.runTask({ ...base, requestId: 'mcp-live-ingest', toolName: 'mcp.ingest_text',
    input: { title: 'MeshForge receipt', text: 'A real MCP stdio invocation through MeshForge.' } });
  assert.equal(ingest.ok, true);
  const document = JSON.parse(ingest.output.content[0].text);
  assert.match(document.id, /^[a-f0-9]{64}$/);
  assert.equal(ingest.receipts[1].implementationHash, adapter.implementationHash);
  assert.equal(adapter.activeProcesses, 0);
  const search = await mesh.runTask({ ...base, requestId: 'mcp-live-search', toolName: 'mcp.search_documents',
    input: { query: 'MCP stdio invocation' } });
  assert.equal(search.ok, true);
  assert.equal(JSON.parse(search.output.content[0].text).results[0].id, document.id);
  assert.equal(adapter.activeProcesses, 0);
  const verify = await mesh.runTask({ ...base, requestId: 'mcp-live-verify', toolName: 'mcp.verify_store', input: {} });
  assert.equal(verify.ok, true);
  assert.equal(JSON.parse(verify.output.content[0].text).ok, true);
  assert.equal(adapter.activeProcesses, 0);
  assert.equal(mesh.idleState().idle, true);
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.verify().ok, true);
});


test('zero capacity denies before spawning any MCP subprocess', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'meshforge-mcp-denied-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const serverPath = fileURLToPath(new URL('../src/sovereign-search-mcp.mjs', import.meta.url));
  const storePath = fileURLToPath(new URL('../src/sovereign-search-store.mjs', import.meta.url));
  const serverSource = await readFile(serverPath, 'utf8');
  const storeSource = await readFile(storePath, 'utf8');
  const adapter = createStdioMcpTool({ command: process.execPath, args: [serverPath, '--data-dir', dir],
    cwd: process.cwd(), serverCodeHash: sha256({ serverSource, storeSource }), timeoutMs: 5000 });
  const mesh = createMeshForge({ capacityProvider: async () => ({
    freeRamMb: 4096, workerSlots: 0, reserveRamMb: 256, otherSessionActive: false,
  }) });
  await mesh.registerAccount({ id: 'local-principal', capabilities: ['read'] }, 'denied-mcp-account');
  await mesh.registerTool({ name: 'mcp.search', capability: 'read', requiredMemoryMb: 64,
    implementationHash: adapter.implementationHash, handler: adapter.handler('search_documents') }, 'denied-mcp-tool');
  await mesh.claimLease({ leaseId: 'denied-mcp-lease', accountId: 'local-principal',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', paths: ['src/sovereign-search-mcp.mjs'] }, 'denied-mcp-lease-claim');
  const result = await mesh.runTask({ requestId: 'denied-mcp-call', accountId: 'local-principal',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'denied-mcp-lease',
    toolName: 'mcp.search', input: { query: 'must not start' } });
  assert.equal(result.ok, false);
  assert.match(result.reason, /capacity gate/);
  assert.equal(adapter.activeProcesses, 0);
  assert.equal(mesh.idleState().idle, true);
});


test('JSONL lease store coordinates independent MeshForge runtimes and survives restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'meshforge-shared-leases-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const leasePath = join(dir, 'leases.jsonl');
  const branch = 'feat/meshforge-swarm-receipts-idle-gating';
  const meshA = createMeshForge({ capacityProvider: capacity, leaseStore: createJsonlLeaseStore(leasePath) });
  const meshB = createMeshForge({ capacityProvider: capacity, leaseStore: createJsonlLeaseStore(leasePath) });
  await meshA.registerAccount({ id: 'principal-A', capabilities: ['read'] }, 'lease-account-A');
  await meshB.registerAccount({ id: 'principal-B', capabilities: ['read'] }, 'lease-account-B');
  const first = await meshA.claimLease({ leaseId: 'shared-A', accountId: 'principal-A', branch,
    paths: ['src/shared.mjs'] }, 'shared-claim-A');
  assert.equal(first.allowed, true);
  assert.ok(first.storeReceipt?.receipt);
  const conflict = await meshB.claimLease({ leaseId: 'shared-B', accountId: 'principal-B', branch,
    paths: ['src/shared.mjs/nested'] }, 'shared-claim-B');
  assert.equal(conflict.allowed, false);
  assert.ok(conflict.storeReceipt?.receipt);
  const released = await meshA.releaseLease('shared-A', 'principal-A', 'shared-release-A');
  assert.equal(released.released, true);
  const second = await meshB.claimLease({ leaseId: 'shared-B', accountId: 'principal-B', branch,
    paths: ['src/shared.mjs/nested'] }, 'shared-claim-B-retry');
  assert.equal(second.allowed, true);
  const restartedStore = createJsonlLeaseStore(leasePath);
  const recovered = await restartedStore.get('shared-B', 'shared-recovery-check');
  assert.equal(recovered.lease.accountId, 'principal-B');
  const rows = (await readFile(leasePath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(verifyReceiptChain(rows).ok, true);
  assert.ok(rows.some((row) => row.kind === 'lease.check'));
});


test('account + durable lease + MCP tools + Psi swarm execute end-to-end with idle teardown', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'meshforge-e2e-swarm-mcp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'search-data');
  const leasePath = join(dir, 'leases.jsonl');
  const serverPath = fileURLToPath(new URL('../src/sovereign-search-mcp.mjs', import.meta.url));
  const storePath = fileURLToPath(new URL('../src/sovereign-search-store.mjs', import.meta.url));
  const serverSource = await readFile(serverPath, 'utf8');
  const storeSource = await readFile(storePath, 'utf8');
  const adapter = createStdioMcpTool({ command: process.execPath,
    args: [serverPath, '--data-dir', dataDir], cwd: process.cwd(),
    serverCodeHash: sha256({ serverSource, storeSource }), timeoutMs: 5000 });
  const mesh = createMeshForge({ capacityProvider: capacity, projectBudget: 10,
    leaseStore: createJsonlLeaseStore(leasePath) });
  await mesh.registerAccount({ id: 'gpt-A', capabilities: ['read', 'verify'] }, 'e2e-account-A-register');
  await mesh.registerAccount({ id: 'gpt-B', capabilities: ['read'] }, 'e2e-account-B-register');
  assert.deepEqual(mesh.accountTopology().capabilityIntersection, ['read']);
  await mesh.registerTool({ name: 'mcp.ingest', capability: 'read', requiredMemoryMb: 64,
    implementationHash: adapter.implementationHash, handler: adapter.handler('ingest_text') }, 'e2e-ingest-register');
  const makeSearch = (queryKey) => async (input, context) => {
    const raw = await adapter.handler('search_documents')({ query: input[queryKey] }, context);
    const payload = JSON.parse(raw.content[0].text);
    const best = payload.results[0];
    return { choice: best?.id ?? 'NO_MATCH', score: best?.score ?? 0, totalMatches: payload.totalMatches };
  };
  await mesh.registerTool({ name: 'mcp.search-alpha', capability: 'read', requiredMemoryMb: 64,
    implementationHash: adapter.implementationHash, handler: makeSearch('queryA') }, 'e2e-alpha-register');
  await mesh.registerTool({ name: 'mcp.search-beta', capability: 'read', requiredMemoryMb: 64,
    implementationHash: adapter.implementationHash, handler: makeSearch('queryB') }, 'e2e-beta-register');
  const branch = 'feat/meshforge-swarm-receipts-idle-gating';
  const leaseA = await mesh.claimLease({ leaseId: 'e2e-lease-A', accountId: 'gpt-A', branch,
    paths: ['src/sovereign-search-mcp.mjs'] }, 'e2e-lease-A-claim');
  const leaseB = await mesh.claimLease({ leaseId: 'e2e-lease-B', accountId: 'gpt-B', branch,
    paths: ['src/sovereign-search-store.mjs'] }, 'e2e-lease-B-claim');
  assert.equal(leaseA.allowed, true);
  assert.equal(leaseB.allowed, true);
  const ingest = await mesh.runTask({ requestId: 'e2e-ingest-call', accountId: 'gpt-A', branch,
    leaseId: 'e2e-lease-A', toolName: 'mcp.ingest',
    input: { title: 'MeshForge swarm evidence', text: 'MeshForge sovereign retrieval receipts through local MCP stdio.' } });
  assert.equal(ingest.ok, true);
  const document = JSON.parse(ingest.output.content[0].text);
  const swarm = await mesh.runSwarm({ requestId: 'e2e-swarm-call', branch,
    input: { queryA: 'sovereign retrieval', queryB: 'MeshForge receipts' },
    engines: [
      { accountId: 'gpt-A', leaseId: 'e2e-lease-A', toolName: 'mcp.search-alpha', weight: 1 },
      { accountId: 'gpt-B', leaseId: 'e2e-lease-B', toolName: 'mcp.search-beta', weight: 1 },
    ] });
  assert.equal(swarm.ok, true);
  assert.equal(swarm.decision, document.id);
  assert.equal(swarm.engineResults.length, 2);
  assert.equal(swarm.receipt.outcome, 'success');
  assert.equal(adapter.activeProcesses, 0);
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.idleState().idle, true);
  assert.equal(mesh.verify().ok, true);
  const leaseRows = (await readFile(leasePath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(verifyReceiptChain(leaseRows).ok, true);
  assert.ok(leaseRows.filter((row) => row.kind === 'lease.check').length >= 3);
});


test('one-shot Streamable HTTP MCP tool is called through MeshForge and leaves no active request', async (t) => {
  const calls = [];
  let closedSession = false;
  const server = createServer(async (req, res) => {
    if (req.method === 'DELETE') {
      closedSession = req.headers['mcp-session-id'] === 'meshforge-test-session';
      res.writeHead(200).end();
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const message = JSON.parse(raw);
    calls.push({ method: message.method, requestId: message.id ?? null, session: req.headers['mcp-session-id'] ?? null });
    if (message.method === 'notifications/initialized') {
      res.writeHead(202, { 'Mcp-Session-Id': 'meshforge-test-session' }).end();
      return;
    }
    let result;
    if (message.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} } };
    else if (message.method === 'tools/list') result = { tools: [{ name: 'search_documents', inputSchema: { type: 'object' } }] };
    else if (message.method === 'tools/call') result = { isError: false, content: [{ type: 'text', text: JSON.stringify({ query: message.params.arguments.query, requestId: message.params._meta.requestId }) }] };
    else { res.writeHead(400).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'meshforge-test-session' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/mcp';
  const adapter = createHttpMcpTool({ endpoint, serverCodeHash: sha256('mock-mcp-server-source-v1'), timeoutMs: 2000 });
  const { mesh } = await setup();
  await mesh.registerTool({ name: 'mcp.http.search', capability: 'infer', requiredMemoryMb: 32,
    implementationHash: adapter.implementationHash, handler: adapter.handler('search_documents') }, 'http-tool-register');
  const result = await mesh.runTask({ requestId: 'http-mcp-end-to-end', accountId: 'gpt-A',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'lease-A', toolName: 'mcp.http.search',
    input: { query: 'meshforge receipts' } });
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(result.output.content[0].text), { query: 'meshforge receipts', requestId: 'http-mcp-end-to-end' });
  assert.deepEqual(calls.map((x) => x.method), ['initialize', 'tools/list', 'notifications/initialized', 'tools/call']);
  assert.ok(calls.filter((x) => x.method !== 'initialize').every((x) => x.session === 'meshforge-test-session'));
  assert.equal(closedSession, true);
  assert.equal(adapter.activeRequests, 0);
  assert.equal(mesh.activeInstances, 0);
  assert.equal(mesh.idleState().idle, true);
  assert.equal(result.receipts.every((r) => verifyReceipt(r) && r.requestId === 'http-mcp-end-to-end'), true);
  assert.equal(mesh.verify().ok, true);
});

test('HTTP MCP adapter rejects non-loopback endpoints before any network activity', () => {
  assert.throws(() => createHttpMcpTool({ endpoint: 'https://example.com/mcp', serverCodeHash: sha256('x') }), /loopback/);
  assert.throws(() => createHttpMcpTool({ endpoint: 'http://127.0.0.1:18888/mcp?token=leak', serverCodeHash: sha256('x') }), /loopback/);
});


test('concurrent principals cannot overspend the shared project budget', async () => {
  const { mesh } = await setup({ projectBudget: 1 });
  const base = { branch: 'feat/meshforge-swarm-receipts-idle-gating', toolName: 'infer',
    input: { choice: 'single-budget', score: 1 }, cost: 1 };
  const results = await Promise.all([
    mesh.runTask({ ...base, requestId: 'budget-race-A', accountId: 'gpt-A', leaseId: 'lease-A' }),
    mesh.runTask({ ...base, requestId: 'budget-race-B', accountId: 'gpt-B', leaseId: 'lease-B' }),
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.filter((result) => !result.ok).length, 1);
  assert.match(results.find((result) => !result.ok).reason, /budget/);
  assert.deepEqual(mesh.budget, { limit: 1, used: 1, remaining: 0 });
});

test('same request ID is reserved before asynchronous lease validation', async () => {
  let releaseLeaseRead;
  let markLeaseReadStarted;
  const leaseReadStarted = new Promise((resolve) => { markLeaseReadStarted = resolve; });
  const leaseReadGate = new Promise((resolve) => { releaseLeaseRead = resolve; });
  let leaseReads = 0;
  let handlerCalls = 0;
  const branch = 'feat/meshforge-swarm-receipts-idle-gating';
  const leaseStore = {
    async claim() { return { allowed: true, receipt: null }; },
    async get(leaseId) {
      leaseReads++;
      if (leaseReads === 1) {
        markLeaseReadStarted();
        await leaseReadGate;
      }
      return { lease: { leaseId, accountId: 'gpt-A', branch, expiresAt: Date.now() + 60000 }, receipt: null };
    },
    async release() { return { released: true, lease: null, receipt: null }; },
  };
  const mesh = createMeshForge({ capacityProvider: capacity, projectBudget: 5, leaseStore });
  await mesh.registerAccount({ id: 'gpt-A', capabilities: ['infer'] }, 'race-account');
  await mesh.registerTool({ name: 'race-tool', capability: 'infer',
    handler: async () => ({ calls: ++handlerCalls }) }, 'race-tool-register');
  const args = { requestId: 'lease-await-duplicate', accountId: 'gpt-A', branch,
    leaseId: 'race-lease', toolName: 'race-tool', input: { once: true } };
  const first = mesh.runTask(args);
  await leaseReadStarted;
  const second = await mesh.runTask(args);
  releaseLeaseRead();
  const firstResult = await first;
  assert.equal(second.ok, false);
  assert.match(second.reason, /in flight/);
  assert.equal(leaseReads, 1);
  assert.equal(firstResult.ok, true);
  assert.equal(handlerCalls, 1);
});

test('budget reservation is rolled back when capacity admission fails', async () => {
  const deniedCapacity = async () => ({
    freeRamMb: 1024, workerSlots: 0, reserveRamMb: 256, otherSessionActive: false,
  });
  const { mesh } = await setup({ projectBudget: 3, capacityProvider: deniedCapacity });
  const result = await mesh.runTask({
    requestId: 'capacity-budget-rollback', accountId: 'gpt-A',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'lease-A',
    toolName: 'infer', input: { choice: 'denied', score: 1 }, cost: 2,
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /capacity gate/);
  assert.deepEqual(mesh.budget, { limit: 3, used: 0, remaining: 3 });
});

test('negative RAM reserve fails closed', async () => {
  const negativeReserve = async () => ({
    freeRamMb: 4096, workerSlots: 1, reserveRamMb: -1, otherSessionActive: false,
  });
  const { mesh } = await setup({ projectBudget: 3, capacityProvider: negativeReserve });
  const result = await mesh.runTask({
    requestId: 'negative-reserve', accountId: 'gpt-A',
    branch: 'feat/meshforge-swarm-receipts-idle-gating', leaseId: 'lease-A',
    toolName: 'infer', input: { choice: 'denied', score: 1 },
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /capacity gate/);
  assert.equal(mesh.budget.used, 0);
});
