import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowseRouter, verifyBrowseReceipt } from '../src/browse-router.mjs';

const own = {
  search: async () => ({ results: [{ url: 'https://example.org/a' }, { url: 'https://example.org/b' }] }),
  fetch: async ({ url }) => ({ title: url, text: 'source text' }),
};
const muse = { verify: async () => ({ independent: true, verdict: '+1', reason: 'cross-checked' }) };

test('own MCP browse meets Muse capability floor with receipt', async () => {
  const r = createBrowseRouter({ ownMcp: own, muse });
  const out = await r.run({ query: 'test' });
  assert.equal(out.status, 'VERIFIED');
  assert.deepEqual(out.receipt.missing, []);
  assert.equal(out.receipt.capabilities.independentVerify, true);
  assert.match(out.receipt.receipt, /^[a-f0-9]{64}$/);
  assert.equal(r.receipts.length, 1);
});

test('TinyFish is not called unless explicitly enabled', async () => {
  let calls = 0;
  const tinyfish = { callTool: async () => { calls++; return { results: [] }; } };
  const r = createBrowseRouter({ ownMcp: own, tinyfish, muse });
  await r.run({ query: 'test' });
  assert.equal(calls, 0);
});

test('explicit TinyFish opt-in cross-checks sequentially', async () => {
  const calls = [];
  const tinyfishAccounts = ['tf-account-a', 'tf-account-b'].map((id) => ({ id, enabled: true, callTool: async (name) => { calls.push(name); return name === 'search' ? { results: [{ url: 'https://example.org/c' }] } : { pages: [{ url: 'https://example.org/c', text: 'tinyfish source' }] }; } }));
  const r = createBrowseRouter({ ownMcp: own, tinyfishAccounts, tinyfishSessionKey: 'test-session', muse, allowTinyFish: true });
  const out = await r.run({ query: 'test' });
  assert.deepEqual(calls, ['search', 'fetch_content']);
  assert.deepEqual(out.receipt.providers, ['ownMCP', 'TinyFish']);\n  assert.ok(['tf-account-a', 'tf-account-b'].includes(out.receipt.tinyfishAccountId));\n  assert.equal(out.receipt.tinyfishAccountReceipts.length, 2);
  assert.equal(verifyBrowseReceipt(out.receipt), true);
  const next = await r.run({ query: 'second' });
  assert.equal(next.receipt.prevReceipt, out.receipt.receipt);
  assert.equal(verifyBrowseReceipt(next.receipt), true);
});

test('missing independent Muse verification abstains', async () => {
  const r = createBrowseRouter({ ownMcp: own, muse: { verify: async () => ({ independent: false, verdict: '0' }) } });
  const out = await r.run({ query: 'test' });
  assert.equal(out.status, 'ABSTAIN');
  assert.ok(out.receipt.missing.includes('independentVerify'));
});

test('hard one-tab ceiling and concurrent call rejection', async () => {
  let release;
  const slowOwn = { ...own, search: () => new Promise((resolve) => { release = () => resolve({ results: [] }); }) };
  const r = createBrowseRouter({ ownMcp: slowOwn, muse });
  const first = r.run({ query: 'first' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(r.activeTabs, 1);
  await assert.rejects(r.run({ query: 'second' }), /BROWSE_BUSY/);
  release();
  await first;
  assert.equal(r.activeTabs, 0);
});

test('rejects configurations above one tab', () => {
  assert.throws(() => createBrowseRouter({ ownMcp: own, muse, maxTabs: 2 }), /one tab/);
});

test('receipt tampering is detected', async () => { const r = createBrowseRouter({ ownMcp: own, muse }); const out = await r.run({ query: 'tamper' }); assert.equal(verifyBrowseReceipt({ ...out.receipt, museVerdict: '-1' }), false); });
\ntest('TinyFish opt-in refuses a single-account or credential-less configuration', () => {\n  assert.throws(() => createBrowseRouter({ ownMcp: own, tinyfish: { callTool: async () => ({}) }, muse, allowTinyFish: true }), /two account handles/);\n});\n