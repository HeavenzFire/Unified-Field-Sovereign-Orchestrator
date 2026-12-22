// Hash-chained evidence ledger: each entry commits to its predecessor,
// so editing, deleting, or reordering history breaks verify().
import { createHash } from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
const clone = (v) => JSON.parse(JSON.stringify(v));

export function hashEntry({ seq, ts, type, data, prev_hash }) {
  return createHash('sha256')
    .update(canonical({ seq, ts, type, data, prev_hash }))
    .digest('hex');
}

// Pure check over any entry list (e.g. loaded from disk). Returns first break.
export function verifyLedger(entries) {
  if (!Array.isArray(entries)) return { ok: false, reason: 'not_array', at: -1 };
  let prev_hash = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || e.seq !== i) return { ok: false, reason: 'seq', at: i };
    if (e.prev_hash !== prev_hash) return { ok: false, reason: 'prev_hash', at: i };
    if (e.hash !== hashEntry(e)) return { ok: false, reason: 'hash', at: i };
    prev_hash = e.hash;
  }
  return { ok: true, count: entries.length, head: prev_hash };
}

export function createLedger({ now = () => Date.now(), initial = [] } = {}) {
  const check = verifyLedger(initial);
  if (!check.ok) throw new Error(`initial ledger fails verify: ${check.reason} at ${check.at}`);
  const entries = clone(initial);
  function append({ type, data = null, ts } = {}) {
    if (typeof type !== 'string' || !type) throw new TypeError('type required');
    const entry = {
      seq: entries.length,
      ts: ts ?? now(),
      type,
      data: clone(data),
      prev_hash: entries.length ? entries[entries.length - 1].hash : GENESIS_HASH,
    };
    entry.hash = hashEntry(entry);
    entries.push(entry);
    return clone(entry);
  }
  return {
    append,
    entries: () => clone(entries), // copies: callers cannot mutate history
    head: () => (entries.length ? entries[entries.length - 1].hash : GENESIS_HASH),
    verify: (list = entries) => verifyLedger(list),
  };
}
