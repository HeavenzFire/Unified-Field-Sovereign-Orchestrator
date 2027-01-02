import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  createGoogleMcpHttpClient, validateGoogleMcpHttpConfig,
} from '../src/google-mcp-runtime.mjs';

async function startFixture(t) {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seen.push({ message, session: req.headers['mcp-session-id'] ?? null, protocol: req.headers['mcp-protocol-version'] ?? null });
    if (message.method === 'notifications/initialized') {
      res.writeHead(202); return res.end();
    }
    let result;
    if (message.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture-toolbox', version: '1' } };
    else if (message.method === 'tools/list') result = { tools: [{ name: 'db_health', inputSchema: { type: 'object' } }] };
    else if (message.method === 'tools/call') result = { content: [{ type: 'text', text: String(message.params.arguments.query) }] };
    else result = {};
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'fixture-session' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { endpoint: 'http://127.0.0.1:' + server.address().port + '/mcp', seen };
}

test('HTTP config is restricted to loopback and the Toolbox provider', () => {
  assert.equal(validateGoogleMcpHttpConfig({ providerId: 'mcp-toolbox', endpoint: 'http://127.0.0.1:5000/mcp' }).ok, true);
  assert.equal(validateGoogleMcpHttpConfig({ providerId: 'firebase-mcp', endpoint: 'http://127.0.0.1:5000/mcp' }).ok, false);
  assert.equal(validateGoogleMcpHttpConfig({ providerId: 'mcp-toolbox', endpoint: 'https://example.com/mcp' }).ok, false);
  assert.equal(validateGoogleMcpHttpConfig({ providerId: 'mcp-toolbox', endpoint: 'http://127.0.0.1:5000/mcp?token=x' }).ok, false);
});

test('HTTP initialize, session propagation, tools/list and tools/call round-trip', async (t) => {
  const fixture = await startFixture(t);
  const client = createGoogleMcpHttpClient({ providerId: 'mcp-toolbox', endpoint: fixture.endpoint }, { timeoutMs: 3000 });
  assert.equal((await client.start()).state, 'running');
  assert.deepEqual((await client.listTools()).map((tool) => tool.name), ['db_health']);
  const result = await client.callTool('db_health', { query: 'select 1' });
  assert.equal(result.content[0].text, 'select 1');
  assert.equal(fixture.seen[1].session, 'fixture-session');
  assert.equal(fixture.seen[2].session, 'fixture-session');
  assert.equal(fixture.seen[1].protocol, '2024-11-05');
  assert.equal(fixture.seen[2].protocol, '2024-11-05');
  assert.equal((await client.stop()).state, 'stopped');
});
