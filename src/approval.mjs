// Approval bound to task_id + payload SHA-256 + expiry + single-use nonce.
// Consume is synchronous check-and-set: no await between check and burn,
// so in a single process a second consume (replay) is always denied.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

export function hashPayload(payload) {
  const bytes = Buffer.isBuffer(payload) ? payload
    : typeof payload === 'string' ? Buffer.from(payload)
    : Buffer.from(canonical(payload));
  return createHash('sha256').update(bytes).digest('hex');
}

const isHash = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
function resolveHash({ payload, payloadHash }) {
  if (payloadHash !== undefined) {
    if (!isHash(payloadHash)) throw new TypeError('payloadHash must be lowercase sha256 hex');
    return payloadHash;
  }
  if (payload === undefined) throw new TypeError('payload or payloadHash required');
  return hashPayload(payload);
}
function hashesEqual(a, b) {
  return isHash(a) && isHash(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function createApprovalStore({ now = () => Date.now(), initial = [], onChange = null } = {}) {
  const records = new Map(); // nonce -> record
  for (const r of initial) records.set(r.nonce, { ...r }); // later record wins (consume updates)
  const notify = (record) => { if (onChange) onChange({ ...record }); };

  function issue({ task_id, payload, payloadHash, ttlMs, expiresAt } = {}) {
    if (typeof task_id !== 'string' || !task_id) throw new TypeError('task_id required');
    const issued_at = now();
    const expires_at = expiresAt ?? (ttlMs !== undefined ? issued_at + ttlMs : undefined);
    if (!Number.isFinite(expires_at) || expires_at <= issued_at) {
      throw new TypeError('expiry must be in the future (ttlMs or expiresAt)');
    }
    const nonce = randomBytes(32).toString('hex');
    const record = {
      nonce, task_id, payload_hash: resolveHash({ payload, payloadHash }),
      issued_at, expires_at, consumed: false, consumed_at: null,
    };
    records.set(nonce, record);
    notify(record); // persist before the nonce is handed out
    return { ...record };
  }

  // Returns {ok:true,...} once; every denial is {ok:false, reason}.
  // Hash/task mismatch does not burn the nonce (caller may correct and retry);
  // expiry and replay are terminal.
  function consume({ task_id, payload, payloadHash, nonce } = {}) {
    const deny = (reason) => ({ ok: false, reason });
    if (typeof nonce !== 'string' || !nonce) return deny('not_found');
    const record = records.get(nonce);
    if (!record) return deny('not_found');
    if (record.consumed) return deny('replay');
    if (now() >= record.expires_at) return deny('expired');
    if (task_id !== record.task_id) return deny('task_mismatch');
    let presented;
    try { presented = resolveHash({ payload, payloadHash }); } catch { return deny('hash_mismatch'); }
    if (!hashesEqual(presented, record.payload_hash)) return deny('hash_mismatch');
    record.consumed = true; // atomic burn: same tick as checks above
    record.consumed_at = now();
    notify(record); // burn is durable before ok is returned: a crash cannot unburn
    return { ok: true, task_id: record.task_id, payload_hash: record.payload_hash, consumed_at: record.consumed_at };
  }

  return { issue, consume, size: () => records.size, records: () => [...records.values()].map((r) => ({ ...r })) };
}
