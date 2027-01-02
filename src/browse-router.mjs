// Dual-provider browsing: local MCP first, TinyFish second, one active browser task.
// TinyFish calls are opt-in because provider MCP usage is billable.
import { createHash } from 'node:crypto';
import { createTwoAccountRouter } from './two-account-router.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const isHttpUrl = (value) => { try { const u = new URL(value); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };
const required = ['search', 'fetch', 'citations', 'independentVerify', 'receipts'];
const receiptHash = (record) => { const { receipt, ...body } = record; return sha256(JSON.stringify(body)); };
export const verifyBrowseReceipt = (record) => typeof record?.receipt === 'string' && receiptHash(record) === record.receipt;

export function createBrowseRouter({ ownMcp, tinyfish, tinyfishAccounts, tinyfishSessionKey, muse, allowTinyFish = false, maxTabs = 1 } = {}) {
  if (!ownMcp || !muse) throw new Error('ownMcp and independent Muse verifier are required');
  if (maxTabs !== 1) throw new Error('browse router is hard-limited to one tab');
  const accountRouter = tinyfishAccounts ? createTwoAccountRouter({ accounts: tinyfishAccounts, maxTabs }) : null;
  if (allowTinyFish && (!accountRouter || !tinyfishSessionKey)) throw new Error('TinyFish opt-in requires two account handles and a session key');
  const tinyfishCall = async (tool, args) => {
    if (accountRouter) {
      const routed = await accountRouter.call({ sessionKey: tinyfishSessionKey, tool, args });
      if (routed.status !== 'COMPLETED') throw new Error('TINYFISH_ACCOUNT_ABSTAIN');
      return routed;
    }
    if (!tinyfish) throw new Error('TinyFish provider unavailable');
    return { result: await tinyfish.callTool(tool, args), accountId: null, receipt: null };
  };
  let active = false;
  let sequence = 0;
  let previousReceipt = null;
  const receipts = [];

  async function run(task) {
    if (active) throw new Error('BROWSE_BUSY: one-tab limit');
    if (!task || typeof task.query !== 'string' || !task.query.trim()) throw new Error('query required');
    active = true;
    const started = Date.now();
    try {
      const own = await ownMcp.search({ query: task.query, maxResults: task.maxResults ?? 5 });
      let secondary = null;
      if (allowTinyFish) {
        // Search is a single MCP tool call; no async run/polling and no browser actions.
        const routed = await tinyfishCall('search', { query: task.query, purpose: 'independent source cross-check' });
        secondary = routed.result;
        task._tinyfishSearchReceipt = routed.receipt;
        task._tinyfishAccountId = routed.accountId;
      }
      const candidates = [own, ...(secondary ? [secondary] : [])];
      const urls = [...new Set(candidates.flatMap((r) => Array.isArray(r?.results) ? r.results.map((x) => x.url).filter((u) => typeof u === 'string' && /^https?:\/\//.test(u)) : []))];
      const fetched = [];
      for (const url of urls.slice(0, task.maxPages ?? 5)) {
        // Keep exactly one tab active: fetches are strictly sequential.
        const page = await ownMcp.fetch({ url, maxChars: task.maxChars ?? 12000 });
        fetched.push({ url, title: page?.title ?? '', text: page?.text ?? page?.content ?? '' });
      }
      if (secondary && (tinyfish || accountRouter)) {
        const routed = await tinyfishCall('fetch_content', { urls: urls.slice(0, task.maxPages ?? 5), format: 'markdown', links: true, purpose: 'independent content cross-check' });
        const tinyPages = routed.result;
        task._tinyfishFetchReceipt = routed.receipt;
        const pages = Array.isArray(tinyPages?.pages) ? tinyPages.pages : Array.isArray(tinyPages?.results) ? tinyPages.results : [];
        for (const p of pages) {
          const url = p.url;
          const text = p.text ?? p.content ?? p.markdown ?? '';
          if (isHttpUrl(url) && typeof text === 'string' && text.length) fetched.push({ url, title: p.title ?? '', text, provider: 'TinyFish' });
        }
      }
      const evidence = fetched.filter((p) => p.text.length > 0);
      const verdict = await muse.verify({ query: task.query, searchResults: candidates, pages: evidence });
      const capabilities = {
        search: candidates.some((r) => Array.isArray(r?.results) && r.results.length > 0),
        fetch: evidence.length > 0,
        citations: evidence.every((p) => /^https?:\/\//.test(p.url)),
        independentVerify: verdict?.independent === true && ['+1', '0', '-1'].includes(verdict?.verdict),
        receipts: true,
      };
      const missing = required.filter((k) => !capabilities[k]);
      const record = {
        schema: 'heavenzfire.browse-receipt.v1',
        seq: ++sequence,
        queryHash: sha256(task.query),
        providers: ['ownMCP', ...(secondary ? ['TinyFish'] : [])],\n        tinyfishAccountId: task._tinyfishAccountId ?? null,\n        tinyfishAccountReceipts: [task._tinyfishSearchReceipt?.receipt, task._tinyfishFetchReceipt?.receipt].filter(Boolean),
        prevReceipt: previousReceipt,
        pages: evidence.map((p) => ({ url: p.url, contentHash: sha256(p.text) })),
        museVerdict: verdict?.verdict ?? '0',
        capabilities,
        missing,
        status: missing.length ? 'ABSTAIN' : 'VERIFIED',
        startedAt: new Date(started).toISOString(),
        completedAt: new Date().toISOString(),
      };
      record.receipt = receiptHash(record);
      previousReceipt = record.receipt;
      receipts.push(Object.freeze(record));
      return { status: record.status, evidence, verdict: verdict ?? { verdict: '0', reason: 'Muse unavailable' }, receipt: record };
    } finally {
      active = false;
    }
  }

  return Object.freeze({
    run,
    get activeTabs() { return active ? 1 : 0; },
    get receipts() { return [...receipts]; },
    get capabilities() { return [...required]; },
  });
}
