import { spawn } from 'node:child_process';
import { getMcpProvider } from './mcp-providers.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const MAX_LINE_BYTES = 1024 * 1024;
const SECRET_ENV_NAME = /(TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTH)/i;
const ALLOWED_EXTRA_ENV = new Set(['NODE_ENV', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'FIREBASE_PROJECT']);

export function validateGoogleMcpRuntimeConfig(config) {
  const errors = [];
  const provider = getMcpProvider(config?.providerId);
  if (!provider) errors.push('unknown Google MCP provider');
  else if (provider.transport !== 'stdio' || provider.mode !== 'stdio') errors.push('provider does not use stdio transport');
  if (typeof config?.command !== 'string' || !config.command.trim()) errors.push('absolute command path is required');
  else if (!/^(?:[A-Za-z]:\\|\/)/.test(config.command)) errors.push('command must be an absolute executable path');
  if (config?.args !== undefined && (!Array.isArray(config.args) || config.args.some((v) => typeof v !== 'string'))) errors.push('args must be a string array');
  if (config?.cwd !== undefined && (typeof config.cwd !== 'string' || !config.cwd.trim())) errors.push('cwd must be a non-empty path');
  if (config?.env !== undefined) {
    if (!config.env || typeof config.env !== 'object' || Array.isArray(config.env)) errors.push('env must be a key/value object');
    else for (const [key, value] of Object.entries(config.env)) {
      if (!/^[A-Z_][A-Z0-9_]*$/i.test(key) || SECRET_ENV_NAME.test(key) || !ALLOWED_EXTRA_ENV.has(key)) errors.push('environment variable name is not allowed');
      if (typeof value !== 'string') errors.push('environment values must be strings');
    }
  }
  return { ok: errors.length === 0, errors, providerId: config?.providerId ?? null };
}
function safeEnvironment(extra = {}) {
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
  return Object.assign(env, extra);
}

/** Owner-configured local stdio client. No shell, install, auto-download or cloud fallback. */
export class GoogleMcpStdioClient {
  #child = null; #buffer = ''; #nextId = 1; #pending = new Map();
  #closed = false; #started = false; #starting = null; #stderrBytes = 0;
  constructor(config, { timeoutMs = 10_000, maxLineBytes = MAX_LINE_BYTES } = {}) {
    const checked = validateGoogleMcpRuntimeConfig(config);
    if (!checked.ok) throw new TypeError(checked.errors.join('; '));
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) throw new TypeError('timeoutMs must be 100..120000');
    this.config = { ...config, args: [...(config.args ?? [])] };
    this.timeoutMs = timeoutMs; this.maxLineBytes = maxLineBytes;
  }
  get status() {
    return { providerId: this.config.providerId, state: this.#closed ? 'stopped' : this.#started ? 'running' : 'configured',
      pid: this.#child?.pid ?? null, pendingRequests: this.#pending.size, stderrBytes: this.#stderrBytes };
  }
  async start() {
    if (this.#started) return this.status;
    if (this.#starting) return this.#starting;
    if (this.#closed) throw new Error('client is stopped and cannot be restarted');
    this.#starting = this.#start();
    try { return await this.#starting; } finally { this.#starting = null; }
  }
  async #start() {
    this.#child = spawn(this.config.command, this.config.args, { cwd: this.config.cwd, env: safeEnvironment(this.config.env),
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (chunk) => this.#consume(chunk));
    this.#child.stderr.on('data', (chunk) => { this.#stderrBytes += Buffer.byteLength(chunk); });
    this.#child.stdin.on('error', (error) => { this.#failAll(new Error('MCP child stdin error: ' + error.message)); this.#child?.kill(); });
    this.#child.on('error', (error) => this.#failAll(new Error('MCP child process error: ' + error.message)));
    this.#child.on('exit', (code, signal) => { this.#closed = true; this.#failAll(new Error('MCP child exited: ' + (signal ?? code))); });
    try {
      const initialized = await this.#request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {},
        clientInfo: { name: 'HeavenzFire-Google-MCP-Bridge', version: '0.1.0' } });
      if (initialized?.protocolVersion !== PROTOCOL_VERSION) throw new Error('MCP server selected an unsupported protocol version');
      this.#notify('notifications/initialized');
      this.#started = true;
      return this.status;
    } catch (error) { await this.stop(); throw error; }
  }
  #consume(chunk) {
    this.#buffer += chunk;
    if (Buffer.byteLength(this.#buffer) > this.maxLineBytes && !this.#buffer.includes('\n')) {
      this.#failAll(new Error('MCP response exceeds line-size limit')); this.#child?.kill(); return;
    }
    let pos;
    while ((pos = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, pos).trim(); this.#buffer = this.#buffer.slice(pos + 1);
      if (!line) continue;
      if (Buffer.byteLength(line) > this.maxLineBytes) { this.#failAll(new Error('MCP response exceeds line-size limit')); this.#child?.kill(); return; }
      let message;
      try { message = JSON.parse(line); }
      catch { this.#failAll(new Error('MCP child emitted invalid JSON')); this.#child?.kill(); return; }
      if (!message || typeof message !== 'object' || Array.isArray(message)) { this.#failAll(new Error('MCP child emitted invalid message')); this.#child?.kill(); return; }
      if (message.method && message.id !== undefined) { const reply = message.method === 'ping' ? { jsonrpc: '2.0', id: message.id, result: {} } : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not supported by this client' } }; this.#child.stdin.write(JSON.stringify(reply) + String.fromCharCode(10)); continue; }
      if (message.id !== undefined && this.#pending.has(message.id) && !message.method) {
        const pending = this.#pending.get(message.id); clearTimeout(pending.timer); this.#pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message ?? 'MCP request failed'));
        else pending.resolve(message.result);
      }
    }
  }
  #failAll(error) {
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.#pending.clear();
  }
  #request(method, params = {}) {
    if (!this.#child || this.#closed) return Promise.reject(new Error('MCP child is not running'));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error('MCP request timed out: ' + method)); }, this.timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', (error) => {
        if (error && this.#pending.has(id)) { clearTimeout(timer); this.#pending.delete(id); reject(new Error('MCP stdin write failed')); }
      });
    });
  }
  #notify(method, params = {}) {
    if (!this.#child || this.#closed) throw new Error('MCP child is not running');
    this.#child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  async listTools() {
    if (!this.#started || this.#closed) throw new Error('MCP client is not running');
    const tools = []; let cursor; const seen = new Set();
    for (let page = 0; page < 100; page++) {
      const result = await this.#request('tools/list', cursor ? { cursor } : {});
      if (!Array.isArray(result?.tools)) throw new Error('MCP tools/list response lacks tools[]');
      tools.push(...result.tools); cursor = result.nextCursor;
      if (!cursor) return tools.map((tool) => ({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema ?? { type: 'object' } }));
      if (seen.has(cursor)) throw new Error('MCP tools/list cursor repeated'); seen.add(cursor);
    }
    throw new Error('MCP tools/list page limit exceeded');
  }
  async callTool(name, args = {}) {
    if (!this.#started || this.#closed) throw new Error('MCP client is not running');
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('tool name required');
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('tool arguments must be an object');
    return this.#request('tools/call', { name, arguments: args });
  }
  async stop() {
    if (this.#closed) return this.status;
    this.#closed = true; this.#failAll(new Error('MCP client stopped'));
    const child = this.#child;
    if (child && child.exitCode === null && child.signalCode === null) await new Promise((resolve) => {
      const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill('SIGTERM');
    });
    return this.status;
  }
}
export const createGoogleMcpClient = (config, options) => new GoogleMcpStdioClient(config, options);


function isLoopbackEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

export function validateGoogleMcpHttpConfig(config) {
  const errors = [];
  const provider = getMcpProvider(config?.providerId);
  if (!provider) errors.push('unknown Google MCP provider');
  else if (provider.transport !== 'http' || provider.mode !== 'http') errors.push('provider does not use HTTP transport');
  const endpoint = config?.endpoint ?? provider?.endpoint;
  if (typeof endpoint !== 'string' || !isLoopbackEndpoint(endpoint)) errors.push('endpoint must be a local HTTP URL on loopback');
  return { ok: errors.length === 0, errors, providerId: config?.providerId ?? null, endpoint: endpoint ?? null };
}

async function readMcpHttpResult(response) {
  if (response.status === 202 || response.status === 204) return null;
  const body = await response.text();
  if (!response.ok) throw new Error('MCP HTTP request failed with status ' + response.status);
  if (!body) return null;
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('application/json')) return JSON.parse(body);
  if (type.includes('text/event-stream')) {
    const events = body.split(/\r?\n\r?\n/);
    const payloads = [];
    for (const event of events) {
      const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
      if (data && data !== '[DONE]') payloads.push(JSON.parse(data));
    }
    return payloads.at(-1) ?? null;
  }
  throw new Error('MCP HTTP response must be JSON or server-sent events');
}

/** Local-only Streamable HTTP client for MCP Toolbox. */
export class GoogleMcpHttpClient {
  #nextId = 1;
  #sessionId = null;
  #started = false;
  #stopped = false;
  #initialized = false;
  constructor(config = {}, { timeoutMs = 10_000 } = {}) {
    const checked = validateGoogleMcpHttpConfig(config);
    if (!checked.ok) throw new TypeError(checked.errors.join('; '));
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) throw new TypeError('timeoutMs must be 100..120000');
    this.endpoint = checked.endpoint;
    this.providerId = config.providerId;
    this.timeoutMs = timeoutMs;
  }
  get status() {
    return { providerId: this.providerId, transport: 'http', endpoint: this.endpoint,
      state: this.#stopped ? 'stopped' : this.#started ? 'running' : 'configured',
      sessionActive: Boolean(this.#sessionId) };
  }
  async #send(message) {
    if (this.#stopped) throw new Error('MCP HTTP client is stopped');
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (this.#sessionId) headers['mcp-session-id'] = this.#sessionId;
    if (this.#initialized) headers['mcp-protocol-version'] = PROTOCOL_VERSION;
    const response = await fetch(this.endpoint, {
      method: 'POST', headers, body: JSON.stringify(message),
      signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error',
    });
    const session = response.headers.get('mcp-session-id');
    if (session) this.#sessionId = session;
    const payload = await readMcpHttpResult(response);
    if (message.id !== undefined) {
      if (payload?.error) throw new Error(payload.error.message ?? 'MCP HTTP request failed');
      if (payload?.id !== message.id) throw new Error('MCP HTTP response id mismatch');
      return payload.result;
    }
    return payload;
  }
  async start() {
    if (this.#started) return this.status;
    if (this.#stopped) throw new Error('MCP HTTP client is stopped and cannot be restarted');
    const initialized = await this.#send({ jsonrpc: '2.0', id: this.#nextId++, method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {},
        clientInfo: { name: 'HeavenzFire-Google-MCP-Bridge', version: '0.1.0' } } });
    if (initialized?.protocolVersion !== PROTOCOL_VERSION) throw new Error('MCP server selected an unsupported protocol version');
    this.#initialized = true;
    await this.#send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
    this.#started = true;
    return this.status;
  }
  async listTools() {
    if (!this.#started || this.#stopped) throw new Error('MCP HTTP client is not running');
    const tools = []; let cursor; const seen = new Set();
    for (let page = 0; page < 100; page++) {
      const id = this.#nextId++;
      const result = await this.#send({ jsonrpc: '2.0', id, method: 'tools/list', params: cursor ? { cursor } : {} });
      if (!Array.isArray(result?.tools)) throw new Error('MCP tools/list response lacks tools[]');
      tools.push(...result.tools); cursor = result.nextCursor;
      if (!cursor) return tools.map((tool) => ({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema ?? { type: 'object' } }));
      if (seen.has(cursor)) throw new Error('MCP tools/list cursor repeated'); seen.add(cursor);
    }
    throw new Error('MCP tools/list page limit exceeded');
  }
  async callTool(name, args = {}) {
    if (!this.#started || this.#stopped) throw new Error('MCP HTTP client is not running');
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('tool name required');
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('tool arguments must be an object');
    const id = this.#nextId++;
    return this.#send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  }
  async stop() {
    this.#stopped = true; this.#sessionId = null; this.#started = false; this.#initialized = false;
    return this.status;
  }
}
export const createGoogleMcpHttpClient = (config, options) => new GoogleMcpHttpClient(config, options);
