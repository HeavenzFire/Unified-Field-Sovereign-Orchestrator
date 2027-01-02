import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleMcpClient, validateGoogleMcpRuntimeConfig } from '../src/google-mcp-runtime.mjs';
const fixture = "const rl = require('node:readline').createInterface({ input: process.stdin });\nrl.on('line', (line) => { const m = JSON.parse(line); let result;\nif (m.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };\nelse if (m.method === 'tools/list') result = { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] };\nelse if (m.method === 'tools/call') result = { content: [{ type: 'text', text: String(m.params.arguments.value) }] };\nif (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n'); });";
const config = () => ({ providerId: 'firebase-mcp', command: process.execPath, args: ['-e', fixture] });

test('runtime allows only explicit stdio provider and absolute executable', () => {
 assert.equal(validateGoogleMcpRuntimeConfig(config()).ok, true);
 assert.equal(validateGoogleMcpRuntimeConfig({ ...config(), providerId: 'mcp-toolbox' }).ok, false);
 assert.equal(validateGoogleMcpRuntimeConfig({ ...config(), providerId: 'google-mcp-catalog' }).ok, false);
 assert.equal(validateGoogleMcpRuntimeConfig({ ...config(), command: 'npx' }).ok, false);
});
test('secret-bearing environment names are rejected', () => {
 const result = validateGoogleMcpRuntimeConfig({ ...config(), env: { FIREBASE_TOKEN: 'placeholder' } });
 assert.equal(result.ok, false);
 assert.equal(validateGoogleMcpRuntimeConfig({ ...config(), env: { FIREBASE_CONFIG: '{}' } }).ok, false);
});
test('stdio initialize, tools/list and tools/call round-trip through spawned child', async (t) => {
 const client = createGoogleMcpClient(config(), { timeoutMs: 3000 }); t.after(() => client.stop());
 const state = await client.start(); assert.equal(state.state, 'running'); assert.ok(state.pid > 0);
 assert.deepEqual((await client.listTools()).map((tool) => tool.name), ['echo']);
 const result = await client.callTool('echo', { value: 'round-trip-ok' });
 assert.equal(result.content[0].text, 'round-trip-ok');
});
test('process exit fails the handshake rather than returning a false success', async () => {
 const client = createGoogleMcpClient({ providerId: 'firebase-mcp', command: process.execPath, args: ['-e', 'process.exit(19)'] }, { timeoutMs: 1000 });
 await assert.rejects(() => client.start(), /exited|child process error/);
});
test('client cannot be used before start or restarted after stop', async () => {
 const client = createGoogleMcpClient(config());
 await assert.rejects(() => client.listTools(), /not running/);
 await client.stop();
 await assert.rejects(() => client.start(), /stopped/);
});
test('stop is idempotent and public status contains no environment values', async (t) => {
 const client = createGoogleMcpClient(config()); await client.start(); t.after(() => client.stop());
 assert.equal(client.status.state, 'running');
 assert.equal(JSON.stringify(client.status).includes('placeholder'), false);
 assert.equal((await client.stop()).state, 'stopped');
 assert.equal((await client.stop()).state, 'stopped');
});
