// MeshForge: event-driven, receipt-first runtime. No idle workers, timers, daemons or model launches.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { isAbsolute } from 'node:path';
import { unifyEngines } from './swarm.mjs';

export function canonical(value) {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (typeof value === 'object') return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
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


// One-shot local MCP stdio adapter. The child exists only for an admitted tool call.
export function createStdioMcpTool({ command, args = [], cwd, serverCodeHash, timeoutMs = 10000 } = {}) {
  if (typeof command !== 'string' || !isAbsolute(command) || !Array.isArray(args) ||
      args.some((arg) => typeof arg !== 'string') || typeof cwd !== 'string' || !isAbsolute(cwd) ||
      !/^[a-f0-9]{64}$/.test(serverCodeHash ?? '') || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
    throw new TypeError('MCP stdio adapter requires absolute executable/cwd, string args, server SHA-256 and bounded timeout');
  }
  const implementationHash = sha256({ transport: 'stdio', command, args, cwd, serverCodeHash, timeoutMs });
  let activeProcesses = 0;
  return {
    implementationHash,
    get activeProcesses() { return activeProcesses; },
    handler(toolName) {
      if (typeof toolName !== 'string' || !toolName.trim()) throw new TypeError('MCP tool name required');
      return async (input, context = {}) => {
        const child = spawn(command, args, {
          cwd, shell: false, windowsHide: true,
          env: Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP'].filter((key) => process.env[key]).map((key) => [key, process.env[key]])),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        activeProcesses++;
        const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
        const pending = new Map();
        let nextId = 1, exited = false;
        const failPending = (error) => {
          for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
          pending.clear();
        };
        reader.on('line', (line) => {
          let message;
          try { message = JSON.parse(line); }
          catch { failPending(new Error('MCP stdio emitted invalid JSON')); return; }
          if (!pending.has(message.id)) return;
          const entry = pending.get(message.id);
          pending.delete(message.id);
          clearTimeout(entry.timer);
          if (message.error) entry.reject(new Error('MCP JSON-RPC error ' + message.error.code));
          else entry.resolve(message.result);
        });
        child.on('error', (error) => {
          exited = true;
          failPending(new Error('MCP process spawn failed: ' + sha256(String(error?.message ?? error))));
        });
        child.on('exit', (code, signal) => {
          exited = true;
          failPending(new Error('MCP process exited before response: ' + String(code) + '/' + String(signal)));
        });
        const request = (method, params, requestId = null) => new Promise((resolve, reject) => {
          if (exited || child.stdin.destroyed) { reject(new Error('MCP process is not writable')); return; }
          const id = requestId ?? nextId++;
          const timer = setTimeout(() => { pending.delete(id); reject(new Error('MCP request timed out')); }, timeoutMs);
          pending.set(id, { resolve, reject, timer });
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', (error) => {
            if (!error) return;
            const entry = pending.get(id);
            if (entry) { pending.delete(id); clearTimeout(entry.timer); entry.reject(error); }
          });
        });
        try {
          const initialized = await request('initialize', {
            protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'meshforge', version: '0.1.0' },
          });
          if (initialized?.protocolVersion !== '2024-11-05' || initialized?.capabilities === undefined) {
            throw new Error('MCP initialize response failed protocol validation');
          }
          const advertised = await request('tools/list', {});
          if (!Array.isArray(advertised?.tools) || !advertised.tools.some((tool) => tool?.name === toolName)) {
            throw new Error('MCP server did not advertise the requested tool');
          }
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          const result = await request('tools/call', {
            name: toolName, arguments: input ?? {},
            _meta: { requestId: context.requestId ?? null, instanceId: context.instanceId ?? null },
          }, context.requestId ?? null);
          if (!result || result.isError) throw new Error('MCP tool returned an error');
          return result;
        } finally {
          reader.close();
          if (!exited) {
            child.stdin.end();
            await new Promise((resolve) => {
              const onExit = () => { clearTimeout(termTimer); clearTimeout(killTimer); resolve(); };
              child.once('exit', onExit);
              const termTimer = setTimeout(() => { if (!exited) child.kill(); }, 250);
              const killTimer = setTimeout(() => { if (!exited) child.kill('SIGKILL'); }, 1000);
            });
          }
          activeProcesses--;
        }
      };
    },
  };
}


// One-shot local MCP Streamable HTTP adapter. No connection is opened until an admitted tool call.
export function createHttpMcpTool({ endpoint, serverCodeHash, authEnv = null, timeoutMs = 10000 } = {}) {
  let parsed;
  try { parsed = new URL(endpoint); } catch { throw new TypeError('MCP HTTP endpoint must be a valid loopback URL'); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (!loopback || parsed.protocol !== 'http:' || parsed.username || parsed.password || parsed.search || parsed.hash ||
      !/^[a-f0-9]{64}$/.test(serverCodeHash ?? '') ||
      (authEnv !== null && (typeof authEnv !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(authEnv))) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
    throw new TypeError('MCP HTTP adapter requires a loopback HTTP URL, server SHA-256, optional env-key name and bounded timeout');
  }
  const implementationHash = sha256({ transport: 'streamable-http', endpoint: parsed.href, serverCodeHash, authEnv, timeoutMs });
  let activeRequests = 0;
  return {
    implementationHash,
    get activeRequests() { return activeRequests; },
    handler(toolName) {
      if (typeof toolName !== 'string' || !toolName.trim()) throw new TypeError('MCP tool name required');
      return async (input, context = {}) => {
        const requestId = context.requestId;
        if (typeof requestId !== 'string' || !requestId.trim()) throw new TypeError('MCP request id required');
        const token = authEnv ? process.env[authEnv] : null;
        if (authEnv && (typeof token !== 'string' || !token)) throw new Error('MCP authorization unavailable');
        let sessionId = null;
        activeRequests++;
        const baseHeaders = {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2024-11-05',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        };
        const decodeSse = async (response, expectedId) => {
          const reader = response.body?.getReader();
          if (!reader) throw new Error('MCP HTTP response body missing');
          const decoder = new TextDecoder();
          let buffer = '', data = [];
          try {
            while (true) {
              const { value, done } = await reader.read();
              buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
              const rows = buffer.split(/\r?\n/);
              buffer = rows.pop() ?? '';
              for (const row of rows) {
                if (row.startsWith('data:')) data.push(row.slice(5).trimStart());
                if (row === '') {
                  if (!data.length) continue;
                  const raw = data.join('\n'); data = [];
                  if (raw === '[DONE]') continue;
                  let message;
                  try { message = JSON.parse(raw); } catch { throw new Error('MCP HTTP SSE contained invalid JSON'); }
                  if (message.id === expectedId) return message;
                  if (message.error && message.id === expectedId) throw new Error('MCP JSON-RPC error ' + message.error.code);
                }
              }
              if (done) break;
            }
          } finally { await reader.cancel().catch(() => {}); }
          throw new Error('MCP HTTP SSE ended without matching response');
        };
        const post = async (payload, expectedId = null) => {
          const response = await fetch(parsed, {
            method: 'POST',
            headers: { ...baseHeaders, ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(timeoutMs),
          });
          sessionId = response.headers.get('Mcp-Session-Id') ?? sessionId;
          if (response.status === 202 && expectedId === null) return null;
          if (!response.ok) throw new Error('MCP HTTP status ' + response.status);
          if (expectedId === null) return null;
          const type = response.headers.get('content-type') ?? '';
          let message;
          if (type.includes('application/json')) message = await response.json();
          else if (type.includes('text/event-stream')) message = await decodeSse(response, expectedId);
          else throw new Error('MCP HTTP response content type unsupported');
          if (message?.id !== expectedId) throw new Error('MCP JSON-RPC response id mismatch');
          if (message.error) throw new Error('MCP JSON-RPC error ' + message.error.code);
          return message.result;
        };
        try {
          const initialized = await post({ jsonrpc: '2.0', id: requestId + ':initialize', method: 'initialize',
            params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'meshforge', version: '0.1.0' } } },
          requestId + ':initialize');
          if (initialized?.protocolVersion !== '2024-11-05' || initialized?.capabilities === undefined) {
            throw new Error('MCP initialize response failed protocol validation');
          }
          const advertised = await post({ jsonrpc: '2.0', id: requestId + ':tools-list', method: 'tools/list', params: {} },
            requestId + ':tools-list');
          if (!Array.isArray(advertised?.tools) || !advertised.tools.some((tool) => tool?.name === toolName)) {
            throw new Error('MCP server did not advertise the requested tool');
          }
          await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
          const result = await post({ jsonrpc: '2.0', id: requestId + ':tool-call', method: 'tools/call',
            params: { name: toolName, arguments: input ?? {}, _meta: { requestId, instanceId: context.instanceId ?? null } } },
          requestId + ':tool-call');
          if (!result || result.isError) throw new Error('MCP tool returned an error');
          return result;
        } finally {
          if (sessionId) {
            await fetch(parsed, { method: 'DELETE', headers: { ...baseHeaders, 'Mcp-Session-Id': sessionId },
              signal: AbortSignal.timeout(Math.min(timeoutMs, 2000)) }).catch(() => {});
          }
          activeRequests--;
        }
      };
    },
  };
}

// Durable append sink: one runtime writer; each JSONL record is fsynced before acknowledgement.
export function createJsonlSink(path) {
  let queue = Promise.resolve(), initialized = false, lastSequence = 0, lastReceipt = null;
  const lockPath = path + '.lock';
  return (record) => {
    const write = async () => {
      await mkdir(dirname(path), { recursive: true });
      let lock;
      try { lock = await open(lockPath, 'wx'); }
      catch (error) {
        if (error?.code === 'EEXIST') throw new Error('receipt sink is locked by another writer');
        throw error;
      }
      try {
        let existing = '';
        try { existing = await readFile(path, 'utf8'); }
        catch (error) { if (error?.code !== 'ENOENT') throw error; }
        if (!initialized && existing.length > 0) throw new Error('non-empty receipt log requires explicit recovery; refusing sequence reset');
        if (initialized && existing.length > 0) {
          const lastLine = existing.trimEnd().split('\n').at(-1);
          const persisted = JSON.parse(lastLine);
          if (persisted.sequence !== lastSequence || persisted.receipt !== lastReceipt) {
            throw new Error('receipt log head changed outside this writer');
          }
        }
        if (record.sequence !== lastSequence + 1 || record.previousHash !== lastReceipt) {
          throw new Error('receipt sequence or previous hash mismatch');
        }
        const handle = await open(path, 'a');
        try { await handle.writeFile(JSON.stringify(record) + '\n', 'utf8'); await handle.sync(); }
        finally { await handle.close(); }
        initialized = true;
        lastSequence = record.sequence;
        lastReceipt = record.receipt;
      } finally {
        await lock.close();
        await unlink(lockPath).catch(() => {});
      }
    };
    queue = queue.then(write, write);
    return queue;
  };
}

export function createJsonlLeaseStore(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new TypeError('lease store path must be absolute');
  let queue = Promise.resolve();
  const lockPath = path + '.lock';
  const withState = async (operation) => {
    await mkdir(dirname(path), { recursive: true });
    let lock;
    try { lock = await open(lockPath, 'wx'); }
    catch (error) {
      if (error?.code === 'EEXIST') throw new Error('lease store is locked by another writer');
      throw error;
    }
    try {
      let raw = '';
      try { raw = await readFile(path, 'utf8'); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
      const lines = raw.length ? raw.split('\n') : [];
      if (lines.at(-1) === '') lines.pop();
      if (lines.some((line) => !line.trim())) throw new Error('blank line in lease ledger');
      const records = lines.map((line) => JSON.parse(line));
      const verified = verifyReceiptChain(records);
      if (!verified.ok) throw new Error('lease ledger integrity failure: ' + verified.reason);
      const leases = new Map();
      for (const record of records) {
        if (record.kind === 'lease.claim' && record.outcome === 'success') {
          leases.set(record.leaseId, { leaseId: record.leaseId, accountId: record.accountId,
            branch: record.branch, paths: record.paths, expiresAt: record.expiresAt });
        } else if (record.kind === 'lease.release' && record.outcome === 'success') leases.delete(record.leaseId);
      }
      for (const [id, lease] of leases) if (lease.expiresAt <= Date.now()) leases.delete(id);
      const append = async (event) => {
        const record = seal({ sequence: records.length + 1, previousHash: records.at(-1)?.receipt ?? null,
          eventId: randomUUID(), timestamp: new Date().toISOString(), ...event });
        const handle = await open(path, 'a');
        try { await handle.writeFile(JSON.stringify(record) + '\n', 'utf8'); await handle.sync(); }
        finally { await handle.close(); }
        records.push(record);
        return record;
      };
      return await operation(leases, append);
    } finally {
      await lock.close();
      await unlink(lockPath).catch(() => {});
    }
  };
  const serialize = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };
  return {
    claim({ leaseId, accountId, branch, paths, expiresAt, requestId }) {
      return serialize(() => withState(async (leases, append) => {
        const conflict = [...leases.values()].some((held) => held.branch === branch &&
          held.paths.some((a) => paths.some((b) => overlaps(a, b))));
        const allowed = !leases.has(leaseId) && !conflict;
        const receipt = await append({ requestId, kind: 'lease.claim', leaseId, accountId, branch, paths, expiresAt,
          inputHash: sha256({ leaseId, accountId, branch, paths, expiresAt }),
          outputHash: sha256({ allowed }), outcome: allowed ? 'success' : 'denied' });
        if (allowed) leases.set(leaseId, { leaseId, accountId, branch, paths, expiresAt });
        return { allowed, receipt };
      }));
    },
    get(leaseId, requestId) {
      return serialize(() => withState(async (leases, append) => {
        const lease = leases.get(leaseId) ?? null;
        const valid = Boolean(lease && lease.expiresAt > Date.now());
        const receipt = await append({ requestId, kind: 'lease.check', leaseId,
          accountId: lease?.accountId ?? null, branch: lease?.branch ?? null,
          inputHash: sha256({ leaseId }), outputHash: sha256({ valid }),
          outcome: valid ? 'success' : 'denied' });
        return { lease: valid ? lease : null, receipt };
      }));
    },
    release(leaseId, accountId, requestId) {
      return serialize(() => withState(async (leases, append) => {
        const lease = leases.get(leaseId);
        const released = Boolean(lease && lease.accountId === accountId);
        const receipt = await append({ requestId, kind: 'lease.release', leaseId, accountId,
          branch: lease?.branch ?? null, inputHash: sha256({ leaseId, accountId }),
          outputHash: sha256({ released }), outcome: released ? 'success' : 'denied' });
        if (released) leases.delete(leaseId);
        return { released, lease, receipt };
      }));
    },
  };
}


// Shared local project budget and request-id ledger. Separate runtimes coordinate through one locked JSONL file.
export function createJsonlBudgetStore(path, limit) {
  if (typeof path !== 'string' || !isAbsolute(path) || !Number.isFinite(limit) || limit <= 0) {
    throw new TypeError('budget store requires an absolute path and finite positive project limit');
  }
  let queue = Promise.resolve();
  const lockPath = path + '.lock';
  const withState = async (operation) => {
    await mkdir(dirname(path), { recursive: true });
    let lock;
    try { lock = await open(lockPath, 'wx'); }
    catch (error) {
      if (error?.code === 'EEXIST') throw new Error('budget store is locked by another writer');
      throw error;
    }
    try {
      let raw = '';
      try { raw = await readFile(path, 'utf8'); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
      const lines = raw.length ? raw.split('\n') : [];
      if (lines.at(-1) === '') lines.pop();
      if (lines.some((line) => !line.trim())) throw new Error('blank line in budget ledger');
      const records = lines.map((line) => JSON.parse(line));
      const verified = verifyReceiptChain(records);
      if (!verified.ok) throw new Error('budget ledger integrity failure: ' + verified.reason);
      if (records.some((record) => record.limit !== limit)) throw new Error('project budget limit mismatch');
      const used = records.filter((record) => record.kind === 'budget.reserve' && record.outcome === 'success')
        .reduce((sum, record) => sum + record.cost, 0);
      const requests = new Map(records.filter((record) => record.kind === 'budget.reserve' && record.requestId)
        .map((record) => [record.requestId, record]));
      const append = async (event) => {
        const record = seal({ sequence: records.length + 1, previousHash: records.at(-1)?.receipt ?? null,
          eventId: randomUUID(), timestamp: new Date().toISOString(), limit, ...event });
        const handle = await open(path, 'a');
        try { await handle.writeFile(JSON.stringify(record) + '\n', 'utf8'); await handle.sync(); }
        finally { await handle.close(); }
        records.push(record);
        return record;
      };
      return await operation({ used, requests, append });
    } finally {
      await lock.close();
      await unlink(lockPath).catch(() => {});
    }
  };
  const serialize = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };
  return {
    reserve({ requestId, accountId, requestHash, cost, projectLimit = limit }) {
      return serialize(() => withState(async (state) => {
        if (projectLimit !== limit || typeof requestId !== 'string' || !requestId.trim() ||
            typeof accountId !== 'string' || !accountId || !/^[a-f0-9]{64}$/.test(requestHash ?? '') ||
            !Number.isFinite(cost) || cost <= 0) throw new Error('invalid shared budget reservation');
        const prior = state.requests.get(requestId);
        if (prior) {
          const same = prior.accountId === accountId && prior.requestHash === requestHash && prior.cost === cost;
          return { allowed: false, reason: same ? 'duplicate request already reserved' : 'request id collision in shared budget',
            used: state.used, remaining: limit - state.used, receipt: prior };
        }
        const allowed = state.used + cost <= limit;
        const receipt = await state.append({ requestId, kind: 'budget.reserve', accountId, requestHash, cost,
          inputHash: sha256({ requestId, accountId, requestHash, cost, limit }),
          outputHash: sha256({ allowed, used: state.used + (allowed ? cost : 0), remaining: limit - state.used - (allowed ? cost : 0) }),
          outcome: allowed ? 'success' : 'denied' });
        return { allowed, reason: allowed ? null : 'shared project budget exhausted', used: state.used + (allowed ? cost : 0),
          remaining: limit - state.used - (allowed ? cost : 0), receipt };
      }));
    },
    snapshot() {
      return serialize(() => withState(async (state) => ({ limit, used: state.used, remaining: limit - state.used,
        head: state.requests.size ? state.requests.values().next().value?.receipt ?? null : null })));
    },
    verify() {
      return serialize(() => withState(async ({ append, ...state }) => ({ ok: true, used: state.used })));
    },
  };
}

const normalizePaths = (paths) => [...new Set(paths.map((p) => p.replaceAll('\\', '/').replace(/^\.\//, '')))].sort();
const safeBranch = (branch) => typeof branch === 'string' && branch.length <= 200 &&
  /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) && branch !== 'main' && branch !== 'refs/heads/main' &&
  !branch.includes('..') && !branch.includes('//') && !branch.endsWith('/') && !branch.endsWith('.') && !branch.includes('@{');
const overlaps = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

export function createMeshForge({ capacityProvider, projectBudget = Infinity, receiptSink = async () => {}, leaseStore: providedLeaseStore = null, budgetStore: providedBudgetStore = null } = {}) {
  if (typeof capacityProvider !== 'function') throw new TypeError('capacityProvider required');
  if (!(projectBudget > 0)) throw new TypeError('projectBudget must be positive');
  const accounts = new Map(), tools = new Map(), leases = new Map(), receipts = [], requests = new Map(), inFlight = new Map();
  let budgetUsed = 0, activeInstances = 0, activeMemoryMb = 0, emitQueue = Promise.resolve();

  function topology() {
    const all = [...accounts.values()];
    const union = [...new Set(all.flatMap((a) => [...a.capabilities]))].sort();
    const intersection = all.length ? [...all[0].capabilities].filter((c) => all.every((a) => a.capabilities.has(c))).sort() : [];
    return { principals: [...accounts.keys()].sort(), capabilityUnion: union, capabilityIntersection: intersection,
      provenance: Object.fromEntries(union.map((c) => [c, all.filter((a) => a.capabilities.has(c)).map((a) => a.id).sort()])),
      budget: { limit: projectBudget, used: budgetUsed, remaining: projectBudget - budgetUsed } };
  }
  function emit(event) {
    const operation = emitQueue.then(async () => {
      const record = seal({ sequence: receipts.length + 1, previousHash: receipts.at(-1)?.receipt ?? null,
        eventId: randomUUID(), timestamp: new Date().toISOString(), ...event });
      await receiptSink(record);
      receipts.push(record);
      return record;
    });
    emitQueue = operation.catch(() => {});
    return operation;
  }
  const memoryLeaseStore = {
    async claim(lease) {
      const prior = leases.get(lease.leaseId);
      if (prior && prior.expiresAt <= Date.now()) leases.delete(lease.leaseId);
      const allowed = !leases.has(lease.leaseId) && !leaseConflict(lease.branch, lease.paths);
      if (allowed) leases.set(lease.leaseId, lease);
      return { allowed, receipt: null };
    },
    async get(leaseId) {
      const lease = leases.get(leaseId) ?? null;
      return { lease: lease && lease.expiresAt > Date.now() ? lease : null, receipt: null };
    },
    async release(leaseId, accountId) {
      const lease = leases.get(leaseId) ?? null;
      const released = Boolean(lease && lease.accountId === accountId);
      if (released) leases.delete(leaseId);
      return { released, lease, receipt: null };
    },
  };
  const activeLeaseStore = providedLeaseStore ?? memoryLeaseStore;
  const memoryBudgetStore = {
    async reserve({ requestId, accountId, requestHash, cost }) {
      const allowed = budgetUsed + cost <= projectBudget;
      if (allowed) budgetUsed += cost;
      return { allowed, reason: allowed ? null : 'shared project budget exhausted',
        used: budgetUsed, remaining: projectBudget - budgetUsed, receipt: null };
    },
    async snapshot() { return { limit: projectBudget, used: budgetUsed, remaining: projectBudget - budgetUsed }; },
  };
  const activeBudgetStore = providedBudgetStore ?? memoryBudgetStore;
  if (typeof activeBudgetStore.reserve !== 'function' || typeof activeBudgetStore.snapshot !== 'function' ||
      (providedBudgetStore && providedBudgetStore.limit !== undefined && providedBudgetStore.limit !== projectBudget)) {
    throw new TypeError('budgetStore must implement reserve and snapshot with the same project limit');
  }
  if (typeof activeLeaseStore.claim !== 'function' || typeof activeLeaseStore.get !== 'function' || typeof activeLeaseStore.release !== 'function') {
    throw new TypeError('leaseStore must implement claim, get and release');
  }
  async function validLease(accountId, branch, leaseId, requestId) {
    const result = await activeLeaseStore.get(leaseId, requestId);
    const lease = result?.lease ?? null;
    return { valid: Boolean(lease && lease.accountId === accountId && lease.branch === branch && lease.expiresAt > Date.now()),
      receipt: result?.receipt ?? null };
  }
  function leaseConflict(branch, paths, exceptLeaseId = null) {
    const now = Date.now();
    for (const lease of leases.values()) {
      if (lease.leaseId !== exceptLeaseId && lease.expiresAt > now && lease.branch === branch &&
        lease.paths.some((held) => paths.some((requested) => overlaps(held, requested)))) return true;
    }
    return false;
  }

  const runtime = {
    get receipts() { return receipts.map((r) => ({ ...r })); },
    get budget() { return { limit: projectBudget, used: budgetUsed, remaining: projectBudget - budgetUsed }; },
    get activeInstances() { return activeInstances; },
    get activeMemoryMb() { return activeMemoryMb; },
    accountTopology: topology,
    async registerAccount({ id, capabilities = [] }, requestId = randomUUID()) {
      const started = new Date().toISOString(), timer = performance.now();
      const validCapabilities = typeof id === 'string' && id.length > 0 && id === id.trim() && Array.isArray(capabilities) &&
        capabilities.every((x) => typeof x === 'string' && x.length > 0 && x === x.trim());
      const view = { id: id ?? null, capabilities: validCapabilities ? [...new Set(capabilities)].sort() : [] };
      if (!id || accounts.has(id) || !validCapabilities) {
        const reason = 'principal id missing, duplicate, or invalid capabilities';
        const receipt = await emit({ requestId, kind: 'account.register', accountId: id ?? null, inputHash: sha256(view), outputHash: null,
          startedAt: started, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)), outcome: 'denied', errorHash: sha256(reason) });
        return { ok: false, reason, receipt };
      }
      accounts.set(id, { id, capabilities: new Set(view.capabilities) });
      try {
        const receipt = await emit({ requestId, kind: 'account.register', accountId: id, inputHash: sha256(view), outputHash: sha256(view),
          startedAt: started, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)), outcome: 'success' });
        return { ...view, receipt };
      } catch (error) { accounts.delete(id); throw error; }
    },
    async registerTool({ name, capability, handler, requiredMemoryMb = 0, implementationHash = null }, requestId = randomUUID()) {
      const started = new Date().toISOString(), timer = performance.now();
      const codeHash = implementationHash ?? (typeof handler === 'function' ? sha256(handler.toString()) : null);
      const declaration = { name: name ?? null, capability: capability ?? null, requiredMemoryMb, implementationHash: codeHash };
      const invalid = typeof name !== 'string' || !name.trim() || name !== name.trim() || tools.has(name) || typeof handler !== 'function' ||
        typeof capability !== 'string' || !capability || capability !== capability.trim() || !Number.isFinite(requiredMemoryMb) || requiredMemoryMb < 0 || !/^[a-f0-9]{64}$/.test(codeHash ?? '');
      if (invalid) {
        const reason = 'invalid or duplicate tool declaration';
        const receipt = await emit({ requestId, kind: 'tool.register', inputHash: sha256(declaration), outputHash: null,
          startedAt: started, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)), outcome: 'denied', errorHash: sha256(reason) });
        return { ok: false, reason, receipt };
      }
      tools.set(name, { ...declaration, handler });
      try {
        const receipt = await emit({ requestId, kind: 'tool.register', inputHash: sha256(declaration), outputHash: sha256(declaration),
          startedAt: started, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)), outcome: 'success' });
        return { ...declaration, receipt };
      } catch (error) { tools.delete(name); throw error; }
    },
    async claimLease({ leaseId, accountId, branch, paths, ttlMs = 60000 }, requestId = randomUUID()) {
      const started = new Date().toISOString(), timer = performance.now();
      const normalized = Array.isArray(paths) && paths.every((p) => typeof p === 'string') ? normalizePaths(paths) : [];
      const safePaths = normalized.length > 0 && normalized.every((p) => p && !p.startsWith('/') &&
        !/^[A-Za-z]:/.test(p) && !/[\u0000-\u001f]/.test(p) &&
        p.split('/').every((segment) => segment && segment !== '.' && segment !== '..'));
      const input = { leaseId: leaseId ?? null, accountId: accountId ?? null, branch: branch ?? null, paths: normalized, ttlMs };
      const valid = Boolean(accounts.has(accountId) && typeof leaseId === 'string' && leaseId &&
        safeBranch(branch) && Array.isArray(paths) && Number.isFinite(ttlMs) && ttlMs > 0 && safePaths);
      let claim = { allowed: false, receipt: null }, storeError = null;
      if (valid) {
        try {
          claim = await activeLeaseStore.claim({ leaseId, accountId, branch, paths: normalized,
            expiresAt: Date.now() + ttlMs, requestId });
        } catch (error) { storeError = sha256(String(error?.message ?? error)); }
      }
      const allowed = Boolean(valid && claim?.allowed && !storeError);
      const reason = storeError ? 'lease store unavailable' : allowed ? null : 'lease conflict or invalid lease';
      const receipt = await emit({ requestId, kind: 'branch.lease', accountId: accountId ?? null, branch: branch ?? null,
        inputHash: sha256(input), outputHash: sha256({ allowed }), storeReceipt: claim.receipt?.receipt ?? null,
        startedAt: started, finishedAt: new Date().toISOString(),
        durationMs: Number((performance.now() - timer).toFixed(3)),
        outcome: storeError ? 'error' : allowed ? 'success' : 'denied', reason, ...(storeError ? { errorHash: storeError } : {}) });
      return { allowed, reason, receipt, storeReceipt: claim.receipt ?? null };
    },
    async releaseLease(leaseId, accountId, requestId = randomUUID()) {
      const started = new Date().toISOString(), timer = performance.now();
      let result = { released: false, lease: null, receipt: null }, storeError = null;
      try { result = await activeLeaseStore.release(leaseId, accountId, requestId); }
      catch (error) { storeError = sha256(String(error?.message ?? error)); }
      const released = Boolean(result?.released && !storeError);
      const receipt = await emit({ requestId, kind: 'branch.release', accountId, branch: result.lease?.branch ?? null,
        inputHash: sha256({ leaseId, accountId }), outputHash: sha256({ released }),
        storeReceipt: result.receipt?.receipt ?? null, startedAt: started, finishedAt: new Date().toISOString(),
        durationMs: Number((performance.now() - timer).toFixed(3)),
        outcome: storeError ? 'error' : released ? 'success' : 'denied',
        ...(storeError ? { errorHash: storeError } : {}) });
      return { released, receipt, storeReceipt: result.receipt ?? null };
    },
    async runTask({ requestId = randomUUID(), accountId, branch, leaseId, toolName, input, cost = 1, requiredMemoryMb = null }) {
      const startedAt = new Date().toISOString(), timer = performance.now(), inputHash = sha256(input ?? null);
      const requestHash = sha256({ accountId: accountId ?? null, branch: branch ?? null, leaseId: leaseId ?? null,
        toolName: toolName ?? null, input: input ?? null, cost, requiredMemoryMb });
      const reject = async (reason, capacity = null, extra = {}) => {
        const receipt = await emit({ requestId, kind: 'task.rejected', accountId: accountId ?? null, branch: branch ?? null,
          toolName: toolName ?? null, inputHash, outputHash: null, startedAt, finishedAt: new Date().toISOString(),
          durationMs: Number((performance.now() - timer).toFixed(3)), capacity, outcome: 'denied', reason, errorHash: sha256(reason), ...extra });
        return { ok: false, reason, receipt };
      };
      if (typeof requestId !== 'string' || !requestId.trim() || !accounts.has(accountId)) return reject('invalid request id or unknown principal');
      if (requests.has(requestId)) {
        const prior = requests.get(requestId);
        return reject(prior.requestHash === requestHash && prior.accountId === accountId ? 'duplicate request; not re-executed' : 'request id collision', null, { priorReceipt: prior.receipt ?? null });
      }
      if (inFlight.has(requestId)) {
        const prior = inFlight.get(requestId);
        return reject(prior.requestHash === requestHash && prior.accountId === accountId ? 'duplicate request is already in flight' : 'request id collision while in flight');
      }
      const tool = tools.get(toolName);
      if (!tool) return reject('unknown tool');
      if (!accounts.get(accountId).capabilities.has(tool.capability)) return reject('capability denied');
      if (!safeBranch(branch)) return reject('valid non-main branch lease required');
      let leaseCheck;
      try { leaseCheck = await validLease(accountId, branch, leaseId, requestId); }
      catch (error) { return reject('lease store unavailable: ' + sha256(String(error?.message ?? error))); }
      if (!leaseCheck.valid) return reject('valid non-main branch lease required', null,
        { leaseStoreReceipt: leaseCheck.receipt?.receipt ?? null });
      if (!Number.isFinite(cost) || cost <= 0) return reject('shared project budget exhausted or invalid');
      let reservation;
      try { reservation = await activeBudgetStore.reserve({ requestId, accountId, requestHash, cost, projectLimit: projectBudget }); }
      catch (error) { inFlight.delete(requestId); return reject('shared budget store unavailable: ' + sha256(String(error?.message ?? error))); }
      budgetUsed = reservation.used;
      if (!reservation.allowed) {
        inFlight.delete(requestId);
        return reject(reservation.reason ?? 'shared project budget exhausted', null,
          { budgetStoreReceipt: reservation.receipt?.receipt ?? null });
      }
      if (requiredMemoryMb !== null && (!Number.isFinite(requiredMemoryMb) || requiredMemoryMb < 0)) return reject('invalid memory request');
      inFlight.set(requestId, { accountId, requestHash });
      let capacity;
      try { capacity = await capacityProvider(); }
      catch (error) { inFlight.delete(requestId); return reject('capacity provider failed: ' + sha256(String(error?.message ?? error))); }
      const needMemory = requiredMemoryMb ?? tool.requiredMemoryMb;
      const capacityValid = capacity && Number.isFinite(capacity.freeRamMb) && Number.isInteger(capacity.workerSlots) && capacity.workerSlots >= 0 &&
        Number.isFinite(capacity.reserveRamMb ?? 0) && capacity.otherSessionActive === false;
      if (!capacityValid || capacity.workerSlots - activeInstances < 1 ||
        capacity.freeRamMb - activeMemoryMb < needMemory + (capacity.reserveRamMb ?? 0)) {
        inFlight.delete(requestId);
        return reject('capacity gate closed', capacity);
      }
      activeInstances++;
      activeMemoryMb += needMemory;
      const instanceId = randomUUID();
      let startReceipt;
      try {
        startReceipt = await emit({ requestId, kind: 'instance.start', instanceId, accountId, branch, leaseId, toolName,
          inputHash, outputHash: null, leaseStoreReceipt: leaseCheck.receipt?.receipt ?? null,
          budgetStoreReceipt: reservation.receipt?.receipt ?? null,
          startedAt, finishedAt: new Date().toISOString(), durationMs: 0, capacity, outcome: 'started' });
        const output = await tool.handler(input, { requestId, instanceId, accountId, branch });
        const outputHash = sha256(output);
        const callReceipt = await emit({ requestId, kind: 'tool.call', instanceId, accountId, branch, leaseId, toolName, capability: tool.capability,
          inputHash, outputHash, implementationHash: tool.implementationHash, leaseStoreReceipt: leaseCheck.receipt?.receipt ?? null,
          budgetStoreReceipt: reservation.receipt?.receipt ?? null,
          startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)),
          capacity, outcome: 'success' });
        requests.set(requestId, { accountId, requestHash, receipt: callReceipt.receipt });
        const stopReceipt = await emit({ requestId, kind: 'instance.stop', instanceId, accountId, branch, toolName, inputHash, outputHash,
          leaseStoreReceipt: leaseCheck.receipt?.receipt ?? null, startedAt, finishedAt: new Date().toISOString(), durationMs: 0, outcome: 'stopped' });
        return { ok: true, output, receipts: [startReceipt, callReceipt, stopReceipt] };
      } catch (error) {
        const message = String(error?.message ?? error), errorHash = sha256(message);
        const failure = await emit({ requestId, kind: 'tool.call', instanceId, accountId, branch, leaseId, toolName, capability: tool.capability,
          inputHash, outputHash: null, implementationHash: tool.implementationHash, leaseStoreReceipt: leaseCheck.receipt?.receipt ?? null,
          budgetStoreReceipt: reservation.receipt?.receipt ?? null,
          startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)),
          capacity, outcome: 'error', errorHash });
        const stopReceipt = await emit({ requestId, kind: 'instance.stop', instanceId, accountId, branch, toolName, inputHash, outputHash: null,
          leaseStoreReceipt: leaseCheck.receipt?.receipt ?? null, startedAt, finishedAt: new Date().toISOString(), durationMs: 0, outcome: 'stopped_after_error' });
        requests.set(requestId, { accountId, requestHash, receipt: failure.receipt });
        return { ok: false, reason: 'tool execution failed', errorHash, receipts: [startReceipt, failure, stopReceipt] };
      } finally {
        activeInstances--;
        activeMemoryMb -= needMemory;
        inFlight.delete(requestId);
      }
    },
    async runSwarm({ requestId = randomUUID(), branch, engines, input }) {
      const startedAt = new Date().toISOString(), timer = performance.now(), engineResults = [];
      const valid = Array.isArray(engines) && engines.length > 0 && engines.every((e) => e && typeof e.accountId === 'string' &&
        typeof e.leaseId === 'string' && typeof e.toolName === 'string' && Number.isFinite(e.weight) && e.weight > 0);
      if (!valid || new Set(engines.map((e) => e.toolName)).size !== engines.length) {
        const reason = 'invalid, empty, or duplicate swarm engine set';
        const receipt = await emit({ requestId, kind: 'swarm.abort', branch: branch ?? null, inputHash: sha256({ input: input ?? null, engines: engines ?? null }),
          outputHash: null, startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)),
          outcome: 'denied', errorHash: sha256(reason) });
        return { ok: false, reason, receipt };
      }
      for (let i = 0; i < engines.length; i++) {
        const engine = engines[i];
        const result = await runtime.runTask({ requestId: requestId + ':' + i, accountId: engine.accountId, branch, leaseId: engine.leaseId,
          toolName: engine.toolName, input, cost: engine.cost ?? 1 });
        if (!result.ok) {
          const receipt = await emit({ requestId, kind: 'swarm.abort', branch,
            inputHash: sha256({ input, engines: engines.map(({ accountId, toolName, weight }) => ({ accountId, toolName, weight })) }),
            outputHash: null, startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)),
            outcome: 'denied', failedEngine: engine.toolName, failureReceipt: result.receipt?.receipt ?? result.receipts?.[1]?.receipt ?? null });
          return { ok: false, reason: 'swarm engine failed or was denied', engineResults, receipt };
        }
        engineResults.push({ engine, output: result.output, receipts: result.receipts });
      }
      let output;
      try {
        const decision = unifyEngines(engineResults.map(({ engine, output: value }) => ({ id: engine.toolName, weight: engine.weight, infer: () => value })), input);
        output = { decision: decision.decision, totals: decision.totals, weights: decision.weights, engines: decision.engines };
      } catch (error) {
        const reason = String(error?.message ?? error);
        const receipt = await emit({ requestId, kind: 'swarm.abort', branch,
          inputHash: sha256({ input, engines: engines.map(({ accountId, toolName, weight }) => ({ accountId, toolName, weight })) }),
          outputHash: null, startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)),
          outcome: 'error', errorHash: sha256(reason) });
        return { ok: false, reason: 'swarm aggregation failed', engineResults, receipt };
      }
      const receipt = await emit({ requestId, kind: 'swarm.decision', branch,
        inputHash: sha256({ input, engines: engines.map(({ accountId, toolName, weight }) => ({ accountId, toolName, weight })) }),
        outputHash: sha256(output), startedAt, finishedAt: new Date().toISOString(),
        durationMs: Number((performance.now() - timer).toFixed(3)), outcome: 'success',
        engineReceipts: engineResults.flatMap((r) => r.receipts.map((x) => x.receipt)) });
      return { ok: true, ...output, engineResults, receipt };
    },
    async snapshotAccounts(requestId = randomUUID()) {
      const startedAt = new Date().toISOString(), timer = performance.now(), snapshot = topology();
      const receipt = await emit({ requestId, kind: 'account.topology', inputHash: sha256({ request: 'snapshot' }), outputHash: sha256(snapshot),
        startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)), outcome: 'measured' });
      return { snapshot, receipt };
    },
    async recordPerformance({ requestId = randomUUID(), phase, metrics }) {
      if (!['idle', 'active'].includes(phase)) throw new Error('phase must be idle or active');
      const startedAt = new Date().toISOString(), timer = performance.now();
      return emit({ requestId, kind: 'performance.sample', phase, inputHash: sha256({ phase, metrics }), outputHash: sha256(metrics),
        startedAt, finishedAt: new Date().toISOString(), durationMs: Number((performance.now() - timer).toFixed(3)), metrics, outcome: 'measured' });
    },
    async budgetSnapshot() {
      const snapshot = await activeBudgetStore.snapshot();
      budgetUsed = snapshot.used;
      return snapshot;
    },
    idleState() { return { idle: activeInstances === 0 && activeMemoryMb === 0, activeInstances, activeMemoryMb, persistentWorkers: 0 }; },
    verify() { return verifyReceiptChain(receipts); },
    anchor() { return anchorOf(receipts); },
  };
  return runtime;
}

export function compareResourceSamples(idle, active) {
  const fields = ['cpuPercent', 'workingSetMb', 'privateBytesMb', 'processCount'];
  for (const sample of [idle, active]) for (const key of fields) if (!Number.isFinite(sample[key])) throw new TypeError('resource sample missing finite ' + key);
  const delta = Object.fromEntries(fields.map((key) => [key, Number((active[key] - idle[key]).toFixed(3))]));
  return { idle: { ...idle }, active: { ...active }, delta };
}
