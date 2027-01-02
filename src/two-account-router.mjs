import { createHash } from 'node:crypto';

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
const digest = (value) => hash(JSON.stringify(value));

/**
 * Two-account TinyFish router.
 * Account handles are injected OAuth/MCP sessions; credential material is never accepted or stored.
 * Sticky assignment is deterministic per session key. An unavailable assigned account abstains;
 * it never silently falls over to another identity.
 */
export function createTwoAccountRouter({ accounts, maxTabs = 1 } = {}) {
  if (maxTabs !== 1) throw new Error('one-tab invariant: maxTabs must equal 1');
  if (!Array.isArray(accounts) || accounts.length !== 2) throw new Error('exactly two account handles required');
  const ids = accounts.map((a) => a?.id);
  if (ids.some((id) => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== 2) {
    throw new Error('account ids must be two unique non-empty strings');
  }
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const sticky = new Map();
  const receipts = [];
  let active = false;
  let seq = 0;
  let previous = null;

  function assign(sessionKey) {
    if (typeof sessionKey !== 'string' || !sessionKey.trim()) throw new Error('sessionKey required');
    if (sticky.has(sessionKey)) return sticky.get(sessionKey);
    const index = Number.parseInt(hash(sessionKey).slice(0, 8), 16) % 2;
    const id = ids[index];
    sticky.set(sessionKey, id);
    return id;
  }

  async function call({ sessionKey, accountId, tool, args }) {
    if (active) throw new Error('BROWSE_BUSY: global one-tab lock');
    if (typeof tool !== 'string' || !['search', 'fetch_content'].includes(tool)) throw new Error('tool not permitted');
    const assigned = assign(sessionKey);
    if (accountId && accountId !== assigned) throw new Error('ACCOUNT_STICKY_MISMATCH');
    const account = byId.get(assigned);
    if (!account?.enabled || typeof account.callTool !== 'function') {
      return { status: 'ABSTAIN', reason: 'ASSIGNED_ACCOUNT_UNAVAILABLE', accountId: assigned, receipt: null };
    }
    active = true;
    const startedAt = new Date().toISOString();
    try {
      const result = await account.callTool(tool, args ?? {});
      const record = {
        schema: 'heavenzfire.account-receipt.v1',
        seq: ++seq,
        sessionHash: hash(sessionKey),
        accountId: assigned,
        tool,
        argsHash: hash(JSON.stringify(args ?? {})),
        resultHash: hash(JSON.stringify(result)),
        prevReceipt: previous,
        startedAt,
        completedAt: new Date().toISOString(),
        status: 'COMPLETED',
      };
      record.receipt = digest(record);
      previous = record.receipt;
      receipts.push(Object.freeze(record));
      return { status: 'COMPLETED', accountId: assigned, result, receipt: record };
    } finally {
      active = false;
    }
  }

  return Object.freeze({
    assign,
    call,
    get activeTabs() { return active ? 1 : 0; },
    get receipts() { return [...receipts]; },
    get accountIds() { return [...ids]; },
  });
}

export function verifyAccountReceipt(record, previousReceipt = null) {
  if (!record || record.schema !== 'heavenzfire.account-receipt.v1') return false;
  if (record.prevReceipt !== previousReceipt) return false;
  const { receipt, ...body } = record;
  return typeof receipt === 'string' && /^[a-f0-9]{64}$/.test(receipt) && digest(body) === receipt;
}

export function continuityMetrics(receipts) {
  const list = Array.isArray(receipts) ? receipts : [];
  const n = list.length;
  const valid = list.reduce((ok, item, i) => ok && verifyAccountReceipt(item, i ? list[i - 1].receipt : null), true);
  const complete = list.filter((r) => r.status === 'COMPLETED').length;
  return {
    n,
    complete,
    continuity: n === 0 ? 1 : (valid && complete === n ? 1 : 0),
    chainValid: valid,
    completionRate: n === 0 ? 1 : complete / n,
    oneTabBound: true,
  };
}
