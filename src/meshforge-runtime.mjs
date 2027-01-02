// MeshForge: event-driven, receipt-first task runtime.
// No timers, daemons, background workers, model launches, or account quota aggregation.
// A task runs only inside runTask(), after principal, lease, budget and capacity gates pass.
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';

export function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  throw new TypeError('unsupported canonical value');
}
export const sha256 = (value) => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex');

function seal(record) {
  const { receipt: _ignored, ...body } = record;
  return { ...body, receipt: sha256(sha256(canonical(body))) };
}
export function verifyReceipt(record) {
  return Boolean(record && typeof record.receipt === 'string' && seal(record).receipt === record.receipt);
}
export function verifyReceiptChain(records, anchor = null) {
  let previousHash = null;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.sequence !== i + 1) return { ok: false, at: i + 1, reason: 'sequence' };
    if (r.previousHash !== previousHash) return { ok: false, at: i + 1, reason: 'chain' };
    if (!verifyReceipt(r)) return { ok: false, at: i + 1, reason: 'receipt' };
    previousHash = r.receipt;
  }
  if (anchor && (anchor.length !== records.length || anchor.head !== previousHash)) return { ok: false, reason: 'anchor' };
  return { ok: true, length: records.length, head: previousHash };
}
export const anchorOf = (records) => {
  const v = verifyReceiptChain(records);
  return v.ok ? { length: v.length, head: v.head } : null;
};

// Optional durable JSONL sink. A single runtime instance serializes appends and fsyncs each record.
export function createJsonlSink(path) {
  let queue = Promise.resolve();
  return (record) => {
    const write = async () => {
      await mkdir(dirname(path), { recursive: true });
      const handle = await open(path, 'a');
      try { await handle.writeFile(JSON.stringify(record) + '\n', 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
    };
    queue = queue.then(write);
    return queue;
  };
}

const normalizePaths = (paths) => [...new Set((paths ?? []).map((p) => String(p).replaceAll('\\\\', '/').replace(/^\.\//, '')))].sort();
const overlaps = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

export function createMeshForge({ capacityProvider, projectBudget = Infinity, receiptSink = async () => {} } = {}) {
  if (typeof capacityProvider !== 'function') throw new TypeError('capacityProvider required');
  if (!(projectBudget > 0)) throw new TypeError('projectBudget must be positive');
  const accounts = new Map();
  const tools = new Map();
  const leases = new Map();
  const receipts = [];
  const requests = new Map();
  let budgetUsed = 0;
  let activeInstances = 0;

  async function emit(event) {
    const record = seal({
      sequence: receipts.length + 1,
      previousHash: receipts.at(-1)?.receipt ?? null,
      eventId: randomUUID(),
      timestamp: new Date().toISOString(),
      ...event,
    });
    receipts.push(record);
    await receiptSink(record);
    return record;
  }
  function accountView(id) {
    const a = accounts.get(id);
    if (!a) throw new Error('unknown principal');
    return a;
  }
  function capabilityUnion() {
    return [...new Set([...accounts.values()].flatMap((a) => [...a.capabilities]))].sort();
  }
  function capabilityIntersection() {
    const all = [...accounts.values()];
    return all.length ? [...all[0].capabilities].filter((c) => all.every((a) => a.capabilities.has(c))).sort() : [];
  }
  function provenance(capability) {
    return [...accounts.values()].filter((a) => a.capabilities.has(capability)).map((a) => a.id).sort();
  }
  function activeLease(accountId, branch, paths) {
    const now = Date.now();
    for (const lease of leases.values()) {
      if (lease.expiresAt <= now) continue;
      if (lease.branch !== branch || lease.accountId === accountId) continue;
      if (lease.paths.some((held) => paths.some((requested) => overlaps(held, requested)))) return false;
    }
    return true;
  }

  return {
    get receipts() { return receipts.map((r) => ({ ...r })); },
    get budget() { return { limit: projectBudget, used: budgetUsed, remaining: projectBudget - budgetUsed }; },
    get activeInstances() { return activeInstances; },
    accountTopology() {
      return { principals: [...accounts.keys()].sort(), capabilityUnion: capabilityUnion(), capabilityIntersection: capabilityIntersection(),
        provenance: Object.fromEntries(capabilityUnion().map((c) => [c, provenance(c)])), budget: { limit: projectBudget, used: budgetUsed, remaining: projectBudget - budgetUsed } };
    },
    registerAccount({ id, capabilities = [] }) {
      if (!id || accounts.has(id)) throw new Error('principal id missing or duplicate');
      accounts.set(id, { id, capabilities: new Set(capabilities) });
      return { id, capabilities: [...accounts.get(id).capabilities].sort() };
    },
    registerTool({ name, capability, handler, requiredMemoryMb = 0 }) {
      if (!name || tools.has(name) || typeof handler !== 'function') throw new Error('tool missing, duplicate, or invalid handler');
      if (!capability || !Number.isFinite(requiredMemoryMb) || requiredMemoryMb < 0) throw new Error('invalid tool capability/resource declaration');
      tools.set(name, { name, capability, handler, requiredMemoryMb });
      return { name, capability, requiredMemoryMb };
    },
    claimLease({ leaseId, accountId, branch, paths, ttlMs = 60000 }) {
      accountView(accountId);
      if (!leaseId || !branch || branch === 'main' || !Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('invalid lease request');
      const normalized = normalizePaths(paths);
      if (!normalized.length || !activeLease(accountId, branch, normalized)) return false;
      leases.set(leaseId, { leaseId, accountId, branch, paths: normalized, expiresAt: Date.now() + ttlMs });
      return true;
    },
    releaseLease(leaseId, accountId) {
      const lease = leases.get(leaseId);
      if (!lease || lease.accountId !== accountId) return false;
      leases.delete(leaseId);
      return true;
    },
    async runTask({ requestId = randomUUID(), accountId, branch, leaseId, toolName, input, cost = 1, requiredMemoryMb = null }) {
      const startedAt = new Date().toISOString();
      const start = performance.now();
      const inputHash = sha256(input);
      const principal = accounts.get(accountId);
      const tool = tools.get(toolName);
      const lease = leases.get(leaseId);
      const capacity = await capacityProvider();
      const needMemory = requiredMemoryMb ?? tool?.requiredMemoryMb ?? 0;
      const reject = async (reason, kind = 'task.rejected') => {
        const receipt = await emit({ requestId, kind, accountId: accountId ?? null, branch: branch ?? null, toolName: toolName ?? null,
          inputHash, outputHash: null, startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - start).toFixed(3)),
          capacity, outcome: 'denied', reason, errorHash: sha256(reason) });
        return { ok: false, reason, receipt };
      };
      if (!requestId || !principal) return reject('unknown principal');
      if (requests.has(requestId)) {
        const prior = requests.get(requestId);
        return prior.inputHash === inputHash && prior.accountId === accountId
          ? { ok: false, reason: 'duplicate request; original not re-executed', receipt: prior.receipt }
          : reject('request id collision');
      }
      if (!tool) return reject('unknown tool');
      if (!principal.capabilities.has(tool.capability)) return reject('capability denied');
      if (!lease || lease.accountId !== accountId || lease.branch !== branch || lease.expiresAt <= Date.now()) return reject('valid branch lease required');
      if (!activeLease(accountId, branch, lease.paths)) return reject('branch/file ownership conflict');
      if (budgetUsed + cost > projectBudget || !Number.isFinite(cost) || cost <= 0) return reject('shared project budget exhausted or invalid');
      if (!capacity || capacity.otherSessionActive || capacity.workerSlots < 1 || capacity.freeRamMb < needMemory + (capacity.reserveRamMb ?? 0)) return reject('capacity gate closed');
      budgetUsed += cost;
      activeInstances++;
      const instanceId = randomUUID();
      const instanceStart = await emit({ requestId, kind: 'instance.start', instanceId, accountId, branch, leaseId, toolName, inputHash,
        outputHash: null, startedAt, finishedAt: new Date().toISOString(), durationMs: 0, capacity, outcome: 'started' });
      try {
        const output = await tool.handler(input, { requestId, instanceId, accountId, branch });
        const outputHash = sha256(output);
        const toolReceipt = await emit({ requestId, kind: 'tool.call', instanceId, accountId, branch, leaseId, toolName, capability: tool.capability,
          inputHash, outputHash, startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - start).toFixed(3)),
          capacity, outcome: 'success' });
        requests.set(requestId, { accountId, inputHash, receipt: toolReceipt });
        const stop = await emit({ requestId, kind: 'instance.stop', instanceId, accountId, branch, toolName, inputHash, outputHash,
          startedAt, finishedAt: new Date().toISOString(), durationMs: 0, outcome: 'stopped' });
        return { ok: true, output, receipts: [instanceStart, toolReceipt, stop] };
      } catch (error) {
        const errorText = String(error?.message ?? error);
        const failed = await emit({ requestId, kind: 'tool.call', instanceId, accountId, branch, leaseId, toolName, capability: tool.capability,
          inputHash, outputHash: null, startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - start).toFixed(3)),
          capacity, outcome: 'error', errorHash: sha256(errorText) });
        const stop = await emit({ requestId, kind: 'instance.stop', instanceId, accountId, branch, toolName, inputHash, outputHash: null,
          startedAt, finishedAt: new Date().toISOString(), durationMs: 0, outcome: 'stopped_after_error' });
        requests.set(requestId, { accountId, inputHash, receipt: failed });
        return { ok: false, reason: 'tool execution failed', errorHash: sha256(errorText), receipts: [instanceStart, failed, stop] };
      } finally {
        activeInstances--;
      }
    },
    async recordPerformance({ requestId = randomUUID(), phase, metrics }) {
      if (!['idle', 'active'].includes(phase)) throw new Error('phase must be idle or active');
      return emit({ requestId, kind: 'performance.sample', phase, inputHash: sha256({ phase, metrics }), outputHash: sha256(metrics),
        startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), durationMs: 0, metrics, outcome: 'measured' });
    },
    verify() { return verifyReceiptChain(receipts); },
    anchor() { return anchorOf(receipts); },
  };
}

export function compareResourceSamples(idle, active) {
  const fields = ['cpuPercent', 'workingSetMb', 'privateBytesMb', 'processCount'];
  const delta = Object.fromEntries(fields.map((key) => [key, Number((active[key] - idle[key]).toFixed(3))]));
  return { idle: { ...idle }, active: { ...active }, delta, idleCpuPercent: idle.cpuPercent, activeCpuPercent: active.cpuPercent };
}
