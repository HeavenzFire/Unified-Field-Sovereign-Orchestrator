// Authenticated HTTP API: bearer auth, fail-closed token, approval gate
// cannot be bypassed (or minted) through the API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLegion } from "../src/legion.mjs";
import { createLegionHttpApi, tokenMatches } from "../src/http-api.mjs";

const TOKEN = "test-token-0123456789abcdef";

async function start(t, { maxBodyBytes, logger } = {}) {
  const legion = createLegion();
  const executed = [];
  const executor = async (task, agent) => {
    executed.push({ task: task.id, agent: agent.id });
    return { ran: task.id };
  };
  const api = createLegionHttpApi({ legion, executor, token: TOKEN, maxBodyBytes, logger });
  const addr = await api.listen();
  t.after(() => api.close());
  return { legion, executed, api, base: `http://127.0.0.1:${addr.port}` };
}

const auth = { authorization: `Bearer ${TOKEN}` };
const post = (base, path, body, headers = auth) => fetch(`${base}${path}`, {
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

test("health is unauthenticated and reveals nothing but ok", async (t) => {
  const { base, legion } = await start(t);
  legion.registerAgent({ id: "cloud-1", kind: "cloud", capabilities: ["echo"] });
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("401 without token, with wrong token, and with token in query string", async (t) => {
  const { base } = await start(t);
  for (const init of [
    {},
    { headers: { authorization: "Bearer wrong-token-0123456789" } },
    { headers: { authorization: "Bearer short" } },
    { headers: { authorization: TOKEN } }, // missing Bearer scheme
  ]) {
    const res = await fetch(`${base}/v1/status`, init);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), "Bearer");
    assert.equal((await res.json()).ok, false);
  }
  const viaQuery = await fetch(`${base}/v1/status?token=${TOKEN}`);
  assert.equal(viaQuery.status, 401);
  // Unauthenticated callers cannot probe which /v1 routes exist.
  assert.equal((await fetch(`${base}/v1/nope`)).status, 401);
});

test("correct token: status, register, list, heartbeat", async (t) => {
  const { base } = await start(t);
  const created = await post(base, "/v1/agents",
    { id: "cloud-1", kind: "cloud", capabilities: ["echo"], metadata: { secret: "nope" } });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.agent.id, "cloud-1");
  assert.equal(createdBody.agent.health, "online");
  assert.equal(JSON.stringify(createdBody).includes("nope"), false);

  const list = await (await fetch(`${base}/v1/agents`, { headers: auth })).json();
  assert.equal(list.agents.length, 1);

  const beat = await post(base, "/v1/agents/cloud-1/heartbeat", { load: 2 });
  assert.equal(beat.status, 200);
  assert.equal((await beat.json()).agent.load, 2);
  assert.equal((await post(base, "/v1/agents/ghost/heartbeat", {})).status, 404);

  const status = await (await fetch(`${base}/v1/status`, { headers: auth })).json();
  assert.equal(status.ok, true);
  assert.equal(status.agents, 1);
  assert.equal(status.ledger.ok, true);
});

test("malformed JSON 400, wrong content-type 415, invalid task 400", async (t) => {
  const { base } = await start(t);
  assert.equal((await post(base, "/v1/tasks", "{not json")).status, 400);
  const wrongType = await fetch(`${base}/v1/tasks`, {
    method: "POST", headers: { ...auth, "content-type": "text/plain" }, body: "{}",
  });
  assert.equal(wrongType.status, 415);
  const invalid = await post(base, "/v1/tasks", { task: { id: "x" } });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /capability/);
});

test("oversized body 413 before any state change", async (t) => {
  const { base, legion } = await start(t, { maxBodyBytes: 128 });
  const res = await post(base, "/v1/agents",
    { id: "cloud-1", kind: "cloud", capabilities: ["x".repeat(500)] });
  assert.equal(res.status, 413);
  assert.equal(legion.registry.size, 0);
});

test("gated task via API: no nonce denied, executor never runs", async (t) => {
  const { base, legion, executed } = await start(t);
  legion.registerAgent({ id: "cloud-1", kind: "cloud", capabilities: ["deploy"] });
  const task = {
    id: "gated-1", capability: "deploy", idempotencyKey: "gated-1",
    payload: { target: "prod" }, requiresApproval: true,
  };
  const res = await post(base, "/v1/tasks", { task });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.outcome.status, "approval_denied");
  assert.equal(executed.length, 0);
});

test("gated task with out-of-band nonce runs once; nonce replay denied", async (t) => {
  const { base, legion, executed } = await start(t);
  legion.registerAgent({ id: "cloud-1", kind: "cloud", capabilities: ["deploy"] });
  const task = {
    id: "gated-2", capability: "deploy", idempotencyKey: "gated-2-a",
    payload: { target: "prod" }, requiresApproval: true,
  };
  const approval = legion.approve(task); // owner, in-process: not via API
  const ok = await post(base, "/v1/tasks", { task, approvalNonce: approval.nonce });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).outcome.status, "done");
  assert.equal(executed.length, 1);

  // Same nonce, fresh idempotency key: replay must be denied.
  const replay = await post(base, "/v1/tasks",
    { task: { ...task, idempotencyKey: "gated-2-b" }, approvalNonce: approval.nonce });
  assert.equal(replay.status, 403);
  assert.equal((await replay.json()).outcome.reason, "replay");
  assert.equal(executed.length, 1);
});

test("approvals cannot be minted over the API", async (t) => {
  const { base } = await start(t);
  const res = await post(base, "/v1/approvals", { task_id: "x", payload: {} });
  assert.equal(res.status, 404);
});

test("ungated task routes to a registered agent; no agent is 503", async (t) => {
  const { base, legion, executed } = await start(t);
  const task = { id: "t1", capability: "echo", idempotencyKey: "t1", payload: {} };
  assert.equal((await post(base, "/v1/tasks", { task })).status, 503);
  legion.registerAgent({ id: "cloud-1", kind: "cloud", capabilities: ["echo"] });
  const res = await post(base, "/v1/tasks", { task: { ...task, id: "t2", idempotencyKey: "t2" } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.outcome.status, "done");
  assert.equal(body.outcome.agent, "cloud-1");
  assert.deepEqual(executed, [{ task: "t2", agent: "cloud-1" }]);
});

test("unknown route 404 and wrong method 405 (authenticated)", async (t) => {
  const { base } = await start(t);
  assert.equal((await fetch(`${base}/v1/nope`, { headers: auth })).status, 404);
  assert.equal((await fetch(`${base}/v1/tasks`, { headers: auth })).status, 405);
});

test("token and nonce never appear in responses or log lines", async (t) => {
  const lines = [];
  const { base, legion } = await start(t, { logger: (entry) => lines.push(entry) });
  legion.registerAgent({ id: "cloud-1", kind: "cloud", capabilities: ["deploy"] });
  const task = {
    id: "gated-3", capability: "deploy", idempotencyKey: "gated-3",
    payload: {}, requiresApproval: true,
  };
  const approval = legion.approve(task);
  const res = await post(base, "/v1/tasks", { task, approvalNonce: approval.nonce });
  const text = await res.text();
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes(approval.nonce), false);
  await fetch(`${base}/v1/status`, { headers: auth });
  const logged = JSON.stringify(lines);
  assert.equal(logged.includes(TOKEN), false);
  assert.equal(logged.includes(approval.nonce), false);
  assert.ok(lines.length >= 2 && lines.every((l) => l.method && l.path && l.status));
});

test("fail closed: no/short token refuses construction; binds loopback", async (t) => {
  const legion = createLegion();
  const executor = async () => ({});
  const saved = process.env.LEGION_API_TOKEN;
  delete process.env.LEGION_API_TOKEN;
  try {
    assert.throws(() => createLegionHttpApi({ legion, executor }), /refusing to start unauthenticated/);
    assert.throws(() => createLegionHttpApi({ legion, executor, token: "short" }), /token required/);
  } finally {
    if (saved !== undefined) process.env.LEGION_API_TOKEN = saved;
  }
  const { api } = await start(t);
  assert.equal(api.address().address, "127.0.0.1");
});

test("tokenMatches is exact and length-safe", () => {
  assert.equal(tokenMatches(TOKEN, TOKEN), true);
  assert.equal(tokenMatches(TOKEN + "x", TOKEN), false);
  assert.equal(tokenMatches("", TOKEN), false);
  assert.equal(tokenMatches(TOKEN, "short"), false);
  assert.equal(tokenMatches(null, TOKEN), false);
});
