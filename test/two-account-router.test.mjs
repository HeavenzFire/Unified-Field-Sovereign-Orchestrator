import test from 'node:test';
import assert from 'node:assert/strict';
import { createTwoAccountRouter, verifyAccountReceipt, continuityMetrics } from '../src/two-account-router.mjs';

const makeAccounts = (calls = []) => ['tf-account-a', 'tf-account-b'].map((id) => ({
  id, enabled: true,
  callTool: async (tool, args) => { calls.push({ id, tool, args }); return { ok: true, account: id, tool }; },
}));

test('requires exactly two unique account handles', () => {
  assert.throws(() => createTwoAccountRouter({ accounts: [] }), /exactly two/);
  assert.throws(() => createTwoAccountRouter({ accounts: [{ id: 'x' }, { id: 'x' }] }), /unique/);
  assert.throws(() => createTwoAccountRouter({ accounts: makeAccounts(), maxTabs: 2 }), /one-tab/);
});

test('session assignment is deterministic and sticky', () => {
  const r = createTwoAccountRouter({ accounts: makeAccounts() });
  const first = r.assign('session-alpha');
  assert.equal(r.assign('session-alpha'), first);
  assert.ok(r.accountIds.includes(first));
  assert.equal(r.accountIds.length, 2);
});

test('account override cannot silently switch a sticky session', async () => {
  const r = createTwoAccountRouter({ accounts: makeAccounts() });
  const assigned = r.assign('sticky');
  const other = r.accountIds.find((id) => id !== assigned);
  await assert.rejects(r.call({ sessionKey: 'sticky', accountId: other, tool: 'search' }), /ACCOUNT_STICKY_MISMATCH/);
});

test('calls are routed to the selected account and receipt records identity', async () => {
  const calls = [];
  const r = createTwoAccountRouter({ accounts: makeAccounts(calls) });
  const out = await r.call({ sessionKey: 'account-route', tool: 'search', args: { query: 'proof' } });
  assert.equal(out.status, 'COMPLETED');
  assert.equal(out.accountId, r.assign('account-route'));
  assert.equal(calls[0].id, out.accountId);
  assert.equal(out.receipt.accountId, out.accountId);
});

test('unavailable assigned account abstains without cross-account failover', async () => {
  const accounts = makeAccounts();
  const r = createTwoAccountRouter({ accounts });
  const session = 'unavailable';
  const assigned = r.assign(session);
  accounts.find((a) => a.id === assigned).enabled = false;
  const out = await r.call({ sessionKey: session, tool: 'search' });
  assert.equal(out.status, 'ABSTAIN');
  assert.equal(out.accountId, assigned);
  assert.equal(r.receipts.length, 0);
});

test('tool allowlist rejects side-effect tools', async () => {
  const r = createTwoAccountRouter({ accounts: makeAccounts() });
  await assert.rejects(r.call({ sessionKey: 'safe', tool: 'submit_form' }), /not permitted/);
});

test('one global tab rejects concurrent account calls', async () => {
  let release;
  const accounts = makeAccounts();
  const assignedAccount = (session) => {
    const r = createTwoAccountRouter({ accounts });
    return r.assign(session);
  };
  const router = createTwoAccountRouter({ accounts: accounts.map((a) => ({
    ...a, callTool: () => new Promise((resolve) => { release = resolve; }),
  })) });
  const first = router.call({ sessionKey: 'first', tool: 'search' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(router.activeTabs, 1);
  await assert.rejects(router.call({ sessionKey: 'second', tool: 'search' }), /BROWSE_BUSY/);
  release({ ok: true });
  await first;
  assert.equal(router.activeTabs, 0);
  assert.equal(typeof assignedAccount, 'function');
});

test('receipt chain validates and detects mutation', async () => {
  const r = createTwoAccountRouter({ accounts: makeAccounts() });
  const a = await r.call({ sessionKey: 'chain', tool: 'search' });
  const b = await r.call({ sessionKey: 'chain', tool: 'fetch_content' });
  assert.equal(verifyAccountReceipt(a.receipt), true);
  assert.equal(b.receipt.prevReceipt, a.receipt.receipt);
  assert.equal(verifyAccountReceipt(b.receipt, a.receipt.receipt), true);
  assert.equal(verifyAccountReceipt(b.receipt, null), false);
  assert.equal(verifyAccountReceipt({ ...b.receipt, tool: 'purchase' }, a.receipt.receipt), false);
});

test('continuity formula is 1 only for a complete valid chain', async () => {
  const r = createTwoAccountRouter({ accounts: makeAccounts() });
  await r.call({ sessionKey: 'math', tool: 'search' });
  await r.call({ sessionKey: 'math', tool: 'fetch_content' });
  const metrics = continuityMetrics(r.receipts);
  assert.deepEqual({ n: metrics.n, complete: metrics.complete, continuity: metrics.continuity, chainValid: metrics.chainValid, completionRate: metrics.completionRate }, {
    n: 2, complete: 2, continuity: 1, chainValid: true, completionRate: 1,
  });
  const broken = continuityMetrics([{ ...r.receipts[1], prevReceipt: '0'.repeat(64) }]);
  assert.equal(broken.continuity, 0);
});

test('empty chain has neutral continuity and no division by zero', () => {
  assert.deepEqual(continuityMetrics([]), {
    n: 0, complete: 0, continuity: 1, chainValid: true, completionRate: 1, oneTabBound: true,
  });
});
