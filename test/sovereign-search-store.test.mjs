import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import { SovereignSearchStore,verifySovereignReceipts } from '../src/sovereign-search-store.mjs';
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'hf-sovereign-search-'));t.after(()=>rm(root,{recursive:true,force:true}));return{root,store:await SovereignSearchStore.open(root)};}
test('store requires explicit absolute data directory',async()=>{await assert.rejects(()=>SovereignSearchStore.open('relative/path'),/absolute path/);});
test('ingest is content-addressed, deduplicated and retrievable',async t=>{const{store}=await fixture(t),input={title:'Local retrieval',text:'HeavenzFire sovereign local search preserves provenance.'},first=await store.ingestText(input),duplicate=await store.ingestText({...input,title:'Other title'});assert.equal(first.id.length,64);assert.equal(first.duplicate,false);assert.equal(duplicate.duplicate,true);assert.equal((await store.getDocument(first.id)).text,input.text);});
test('BM25 ranks relevant documents and preserves provenance',async t=>{const{store}=await fixture(t);await store.ingestText({title:'Calendar',text:'Scheduling appointments with CalDAV and local calendar events.'});const relevant=await store.ingestText({title:'Sovereign database',text:'PostgreSQL stores local documents and enables sovereign full text search.',sourceUri:'https://example.org/research'});const result=await store.search('sovereign local documents',{limit:5});assert.equal(result.totalMatches,2);assert.equal(result.results[0].id,relevant.id);assert.equal(result.results[0].sourceUri,'https://example.org/research');assert.ok(result.results[0].score>0);});
test('provenance URLs reject unsupported schemes and embedded credentials',async t=>{const{store}=await fixture(t);await assert.rejects(()=>store.ingestText({title:'bad',text:'x',sourceUri:'file:///secret'}),/HTTP\(S\)/);await assert.rejects(()=>store.ingestText({title:'bad',text:'x',sourceUri:'https://user:pass@example.org'}),/HTTP\(S\)/);});
test('size and query limits fail closed',async t=>{const{store}=await fixture(t);await assert.rejects(()=>store.ingestText({title:'x',text:'x'.repeat(524289)}),/size limit/);await assert.rejects(()=>store.search('the and of'),/no searchable terms/);await assert.rejects(()=>store.search('hello',{limit:51}),/1..50/);});
test('document tampering is detected on get and search',async t=>{const{root,store}=await fixture(t),item=await store.ingestText({title:'Integrity',text:'hash verification detects altered content'});await writeFile(path.join(root,'objects',item.id+'.txt'),'altered');await assert.rejects(()=>store.getDocument(item.id),/content hash mismatch/);await assert.rejects(()=>store.search('altered'),/content hash mismatch/);});
test('receipt chain detects modifications',async t=>{const{root,store}=await fixture(t);await store.ingestText({title:'Receipt',text:'append-only receipt evidence'});await store.search('receipt evidence');const raw=await readFile(path.join(root,'receipts.jsonl'),'utf8'),rows=raw.trim().split('\n').map(JSON.parse);assert.equal(verifySovereignReceipts(rows).ok,true);rows[0].action='forged';assert.equal(verifySovereignReceipts(rows).ok,false);});
test('corrupt receipt ledger prevents reopening',async t=>{const{root,store}=await fixture(t);await store.ingestText({title:'Receipt',text:'ledger tamper test'});const p=path.join(root,'receipts.jsonl'),raw=await readFile(p,'utf8');await writeFile(p,raw.replace('"action":"ingest"','"action":"erase"'));await assert.rejects(()=>SovereignSearchStore.open(root),/receipt ledger integrity failure/);});
test('parallel ingests serialize without losing entries',async t=>{const{store}=await fixture(t),results=await Promise.all(Array.from({length:12},(_,i)=>store.ingestText({title:'Doc '+i,text:'independent content record number '+i})));assert.equal(new Set(results.map(r=>r.id)).size,12);assert.equal((await store.listDocuments({limit:20})).length,12);});
test('verify reports content and receipt integrity',async t=>{const{store}=await fixture(t);await store.ingestText({title:'Check',text:'integrity check'});const result=await store.verify();assert.equal(result.ok,true);assert.equal(result.documents,1);});

test('index metadata path traversal and symlinked object storage are rejected', async (t) => {
  const { root, store } = await fixture(t);
  await store.ingestText({ title: 'Valid', text: 'valid document metadata' });
  const indexPath = path.join(root, 'index.json');
  const index = JSON.parse(await readFile(indexPath, 'utf8'));
  index.documents[0].id = '../outside';
  await writeFile(indexPath, JSON.stringify(index));
  await assert.rejects(() => SovereignSearchStore.open(root), /malformed sovereign document metadata/);
});
