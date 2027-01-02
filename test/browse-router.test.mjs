import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowseRouter } from '../src/browse-router.mjs';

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
  let calls = 0;
  const tinyfish = { callTool: async (name) => { calls++; assert.equal(name, 'search'); return { results: [{ url: 'https://example.org/c' }] }; } };
  const r = createBrowseRouter({ ownMcp: own, tinyfish, muse, allowTinyFish: true });
  const out = await r.run({ query: 'test' });
  assert.equal(calls, 1);
  assert.deepEqual(out.receipt.providers, ['ownMCP', 'TinyFish']);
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
