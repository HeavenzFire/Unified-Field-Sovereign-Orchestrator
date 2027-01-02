import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge, aggregate, consensus, canonical, chiOutliers } from '../src/mcp-bridge-silos.mjs';
import { sealJsonl, sealJsonlWithAnchor, verifyJsonl, anchorOf, generatePairs, validatePairs } from '../src/receipt-jsonl.mjs';
import { unifyEngines, chiUnseen, swarmStep, gate100 } from '../src/swarm.mjs';
import { refineContinuously, createField, ecosystemGate100 } from '../src/ecosystem.mjs';
import { googleRegistry, eligibleZeroCapitalItems, validateGoogleRegistry } from '../src/google-zero-capital.mjs';
import { createGoogleMcpClient, createGoogleMcpHttpClient } from '../src/google-mcp-runtime.mjs';
import { createServer } from 'node:http';

test('audit history and nested payloads cannot be changed through returned references', () => {
  const bridge = createBridge(), payload = { nested: { value: 'before' } };
  const returned = bridge.route({ from: 'reasoning', to: 'planning', ability: 'plan', payload });
  payload.nested.value = 'caller changed'; returned.payload.nested.value = 'return changed';
  const audit = bridge.audit; audit[0].payload.nested.value = 'snapshot changed';
  assert.equal(bridge.audit[0].payload.nested.value, 'before');
  assert.equal(bridge.audit.length, 1);
});
test('aggregation safely preserves prototype-like option names and rejects overflow', () => {
  const result = aggregate([JSON.parse('{"__proto__":2,"constructor":3,"toString":4}')]);
  assert.equal(result.__proto__, 2); assert.equal(result.constructor, 3); assert.equal(result.toString, 4);
  assert.equal(consensus([JSON.parse('{"__proto__":2,"constructor":3}')]).option, 'constructor');
  assert.throws(() => aggregate([{ x: 1e308 }, { x: 1e308 }]), /overflow/);
});
test('canonical receipt payload follows JSON undefined semantics', () => {
  assert.equal(canonical({ a: 1, omitted: undefined }), '{"a":1}');
  assert.equal(canonical([undefined]), '[null]');
  const { text, anchor } = sealJsonlWithAnchor([{ layer: 'x', note: undefined }]);
  assert.equal(verifyJsonl(text, anchor).ok, true);
});
test('receipt verification requires an independent anchor and rejects malformed/truncated logs', () => {
  const { text, anchor } = sealJsonlWithAnchor([{ a: 1 }, { b: 2 }]);
  assert.equal(verifyJsonl(text).reason, 'anchor-required');
  assert.equal(verifyJsonl(text.split('\n').slice(0, 1).join('\n') + '\n', anchor).ok, false);
  assert.equal(verifyJsonl('null\n', anchor).reason, 'record'); assert.equal(anchorOf('null\n'), null);
  assert.equal(verifyJsonl(text.replace('\n', '\n\n'), anchor).reason, 'blank-line');
});
test('paired dataset labels are content-derived and arithmetic is recomputed', () => {
  const pairs = generatePairs(100), valid = validatePairs(pairs);
  assert.equal(valid.ok, true, valid.errors.join('; '));
  assert.deepEqual(valid.balance, { entailed: 34, contradicted: 33, neutral: 33 });
  const corrupt = structuredClone(pairs); corrupt[1].answer += 0.5;
  assert.equal(validatePairs(corrupt).ok, false);
  const mislabeled = structuredClone(pairs); mislabeled[0].inference = 'contradicted';
  assert.equal(validatePairs(mislabeled).ok, false);
});
test('swarm normalization is overflow-safe, deterministic, prototype-safe and isolates failures', () => {
  const e = (id, weight, choice, score, fail = false) => ({ id, weight, infer: () => { if (fail) throw new Error('offline'); return { choice, score }; } });
  const large = unifyEngines([e('a', 1e308, '__proto__', 1), e('b', 1e308, 'constructor', 1)], {});
  assert.equal(Object.values(large.weights).reduce((a,b)=>a+b,0) > 0.999999999, true);
  assert.equal(large.decision, '__proto__');
  const a = [e('a', 1, 'alpha', .1), e('b', 1, 'alpha', .2), e('c', 1, 'alpha', .3), e('d', 1, 'beta', .6000000000000001)];
  assert.equal(unifyEngines(a, {}).decision, unifyEngines([...a].reverse(), {}).decision);
  const partial = unifyEngines([e('a', 1, 'ok', 1), e('b', 1, 'bad', 1, true)], {});
  assert.equal(partial.decision, 'ok'); assert.equal(partial.failures.length, 1);
});
test('chi novelty remains finite and escalates for huge or constant observations', () => {
  assert.equal(chiUnseen(0, [1e308, 1e308]).unseen, true);
  assert.equal(chiUnseen(6, [5, 5], 1e12).unseen, true);
});
test('ecosystem rejects infinite epsilon', () => assert.throws(() => refineContinuously(createField(), createField(), { epsilon: Infinity }), /epsilon/));
test('zero-capital eligibility validates the whole policy and allowance disclosure', () => {
  assert.equal(validateGoogleRegistry().ok, true);
  assert.equal(eligibleZeroCapitalItems().length, 13);
  assert.equal(eligibleZeroCapitalItems({ ...googleRegistry, policy: { ...googleRegistry.policy, capitalBudgetUsd: 1 } }).length, 0);
  for (const freeAllowance of [{}, [], true, '   ']) {
    const registry = structuredClone(googleRegistry);
    registry.adopt.find(x => x.costClass === 'no-cost-hosted-quota').freeAllowance = freeAllowance;
    assert.equal(validateGoogleRegistry(registry).ok, false);
    assert.equal(eligibleZeroCapitalItems(registry).length, 0);
  }
});
test('stdio initialize is shared and server ping is answered without consuming client request', async (t) => {
  const fixture = `const rl=require('node:readline').createInterface({input:process.stdin}); const nl=String.fromCharCode(10); let listId; rl.on('line',line=>{const m=JSON.parse(line); if(m.method==='initialize'){setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}})+nl),80);} else if(m.method==='tools/list'){listId=m.id;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:77,method:'ping',params:{}})+nl);} else if(m.id===77 && m.result){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:listId,result:{tools:[{name:'x'}]}})+nl);} });`;
  const client = createGoogleMcpClient({ providerId: 'firebase-mcp', command: process.execPath, args: ['-e', fixture] }, { timeoutMs: 2000 });
  t.after(() => client.stop());
  const [one, two] = await Promise.all([client.start(), client.start()]);
  assert.equal(one.state, 'running'); assert.equal(two.state, 'running');
  assert.equal((await client.listTools())[0].name, 'x');
});
test('stdio stdin closure fails pending requests and tears down the child', async (t) => {
  const fixture = `const rl=require('node:readline').createInterface({input:process.stdin}); const nl=String.fromCharCode(10); rl.on('line',line=>{const m=JSON.parse(line); if(m.method==='initialize'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2024-11-05'}})+nl); setTimeout(()=>process.stdin.destroy(),40);} });`;
  const client = createGoogleMcpClient({ providerId: 'firebase-mcp', command: process.execPath, args: ['-e', fixture] }, { timeoutMs: 1000 });
  t.after(() => client.stop()); await client.start();
  await assert.rejects(() => client.listTools(), /stdin|not running|child exited/i);
});
test('stdio and HTTP tools/list aggregate paginated tool sets', async (t) => {
  const fixture = `const rl=require('node:readline').createInterface({input:process.stdin}); const nl=String.fromCharCode(10); rl.on('line',line=>{const m=JSON.parse(line); let result; if(m.method==='initialize') result={protocolVersion:'2024-11-05'}; else if(m.method==='tools/list') result=m.params.cursor?{tools:[{name:'second'}]}:{tools:[{name:'first'}],nextCursor:'page-2'}; if(m.id!==undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+nl); });`;
  const stdio = createGoogleMcpClient({ providerId: 'firebase-mcp', command: process.execPath, args: ['-e', fixture] }); t.after(() => stdio.stop());
  await stdio.start(); assert.deepEqual((await stdio.listTools()).map(x=>x.name), ['first','second']);
  const httpServer = createServer(async (req,res) => { let body=''; for await (const chunk of req) body+=chunk; const m=JSON.parse(body); if(m.method==='notifications/initialized'){res.writeHead(202);return res.end();} const result=m.method==='initialize'?{protocolVersion:'2024-11-05'}:m.params.cursor?{tools:[{name:'second'}]}:{tools:[{name:'first'}],nextCursor:'page-2'}; res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:m.id,result})); });
  await new Promise(resolve=>httpServer.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>httpServer.close(resolve)));
  const http=createGoogleMcpHttpClient({providerId:'mcp-toolbox',endpoint:`http://127.0.0.1:${httpServer.address().port}/mcp`});
  await http.start(); assert.deepEqual((await http.listTools()).map(x=>x.name),['first','second']); await http.stop();
});
test('HTTP tools/call rejects cross-origin redirects before forwarding arguments', async (t) => {
  let received = 0;
  const target = createServer(async (req, res) => { for await (const _ of req) received++; res.end('{}'); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => target.close(resolve)));
  const source = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    if (message.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (message.method === 'initialize') { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-local' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05' } })); }
    res.writeHead(307, { location: `http://localhost:${target.address().port}/redirect` }); res.end();
  });
  await new Promise(resolve => source.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => source.close(resolve)));
  const client = createGoogleMcpHttpClient({ providerId: 'mcp-toolbox', endpoint: `http://127.0.0.1:${source.address().port}/mcp` });
  await client.start(); await assert.rejects(() => client.callTool('echo', { value: 'sample' }));
  assert.equal(received, 0); await client.stop();
});

test('100-gates fail closed when any trial validation fails', () => { assert.equal(gate100(42, { validateTrial: () => false }).gate, false); assert.equal(ecosystemGate100(7, { validateTrial: () => false }).gate, false); });

test('chi outlier statistics avoid overflow for finite extreme values', () => { const rows = chiOutliers([1e308, 1e308, -1e308], 1); assert.ok(rows.every(x => Number.isFinite(x.chi))); assert.equal(rows[2].outlier, true); });
test('paired validator rejects missing identifiers and malformed entries', () => { assert.equal(validatePairs([null]).ok, false); const rows = generatePairs(1); rows[0].id = ''; assert.equal(validatePairs(rows).ok, false); });
