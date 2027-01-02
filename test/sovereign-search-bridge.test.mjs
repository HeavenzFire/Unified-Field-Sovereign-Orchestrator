import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGoogleMcpClient } from '../src/google-mcp-runtime.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverScript = path.resolve(here, '../src/sovereign-search-mcp.mjs');

test('real local sovereign search server launches through the MCP stdio bridge', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'hf-search-bridge-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const client = createGoogleMcpClient({
    providerId: 'heavenzfire-local-search',
    command: process.execPath,
    args: [serverScript, '--data-dir', dataDir],
  }, { timeoutMs: 5000 });
  t.after(() => client.stop());
  const state = await client.start();
  assert.equal(state.state, 'running');
  const tools = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['ingest_text', 'search_documents', 'get_document', 'list_documents', 'verify_store']);
  const ingested = await client.callTool('ingest_text', { title: 'Bridge acceptance', text: 'actual child process local sovereign search acceptance' });
  const record = JSON.parse(ingested.content[0].text);
  const searched = await client.callTool('search_documents', { query: 'sovereign search acceptance' });
  assert.equal(JSON.parse(searched.content[0].text).results[0].id, record.id);
  const verified = await client.callTool('verify_store', {});
  assert.equal(JSON.parse(verified.content[0].text).ok, true);
  assert.equal((await client.stop()).state, 'stopped');
});
