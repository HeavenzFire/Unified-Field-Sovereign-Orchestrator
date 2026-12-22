// HeavenzFire Legion — authenticated HTTP API for the orchestrator.
//
// Closes the "no auth on the orchestrator itself" gap in staging.
// Zero dependencies (node:http + node:crypto only).
//
// Security posture (deliberate, do not weaken casually):
// - Bearer token required on every /v1/* route. Token comes from the
//   `token` option (string, or a function returning the current token so
//   rotation needs no restart) or the LEGION_API_TOKEN env var. There is
//   NO unauthenticated mode: constructing the API without a usable token
//   throws, and a token that later resolves empty/short denies everything
//   (fail closed).
// - Token comparison is constant-time over SHA-256 digests, so neither
//   length nor prefix leaks through timing. Tokens are never logged,
//   never echoed in responses, and never accepted in the query string.
// - Binds 127.0.0.1 by default. This API is still meant to sit behind
//   Tailscale Serve (tailnet-only) + ACL when deployed; bearer auth is a
//   second layer, not a reason to expose the port.
// - GET /health is the one unauthenticated route, and it returns only
//   { ok: true } — no counts, no agent names, no version. Anything that
//   reveals state lives under /v1/* behind the token.
// - Approvals cannot be minted over this API. A gated task still needs a
//   single-use approval nonce issued out-of-band (in-process by the
//   owner via legion.approve); holding the API token alone is not enough
//   to approve your own gated task. Submitted tasks go through the exact
//   same legion.runDag path (approval gate, routing, governor, ledger)
//   as in-process calls — no bypass.
// - Request bodies are size-capped while streaming; malformed JSON,
//   wrong content type, and oversized bodies are rejected before any
//   legion state is touched. Error responses carry no stack traces.
import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";

export const MIN_TOKEN_LENGTH = 16;
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const MAX_TASKS_PER_DAG = 100;

const digest = (s) => createHash("sha256").update(s, "utf8").digest();

/** Constant-time bearer-token check. Exported for tests/reuse. */
export function tokenMatches(presented, expected) {
  if (typeof presented !== "string" || typeof expected !== "string") return false;
  if (expected.length < MIN_TOKEN_LENGTH || !presented) return false;
  return timingSafeEqual(digest(presented), digest(expected));
}

function parseBearer(header) {
  if (typeof header !== "string") return null;
  const m = /^Bearer[ \t]+([^ \t]+)[ \t]*$/i.exec(header);
  return m ? m[1] : null;
}

const agentView = (a) => ({
  id: a.id, kind: a.kind, capabilities: a.capabilities,
  health: a.health, load: a.load ?? 0,
  // endpoint/metadata deliberately omitted: registration data may carry
  // operator-private detail and the API has no need to hand it back.
});

const OUTCOME_STATUS = {
  done: 200, deduped: 200, queued_offline: 202,
  approval_denied: 403, no_agent: 503, dead_letter: 502,
  blocked_dep: 409, deferred_heavy: 503, paused_governor: 503,
};

export function createLegionHttpApi({
  legion,
  executor,
  token,
  host = "127.0.0.1",
  port = 0,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  logger = null,
} = {}) {
  if (!legion || typeof legion.runDag !== "function" || !legion.registry)
    throw new TypeError("legion (from createLegion) required");
  if (typeof executor !== "function")
    throw new TypeError("executor function required (no simulated default)");
  if (!(maxBodyBytes > 0)) throw new TypeError("maxBodyBytes must be > 0");

  const resolveToken = () =>
    typeof token === "function" ? token()
    : token !== undefined ? token
    : process.env.LEGION_API_TOKEN;
  const initial = resolveToken();
  if (typeof initial !== "string" || initial.length < MIN_TOKEN_LENGTH)
    throw new TypeError(
      `API token required (>= ${MIN_TOKEN_LENGTH} chars) via token option or LEGION_API_TOKEN; refusing to start unauthenticated`);

  function send(res, status, body, extraHeaders = {}) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    });
    res.end(payload);
    return status;
  }
  const fail = (res, status, error, extra) =>
    send(res, status, { ok: false, error }, extra);

  // Read a JSON body with a hard streaming cap. Resolves {value} or
  // {status, error} for 400/413/415; never throws for client input.
  function readJson(req) {
    return new Promise((resolve) => {
      const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (type !== "application/json") {
        req.resume();
        return resolve({ status: 415, error: "content-type must be application/json" });
      }
      const chunks = [];
      let size = 0;
      let oversized = false;
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBodyBytes) {
          // Discard, don't buffer — but keep draining so the 413 response
          // can actually reach the client. A body that keeps coming far
          // past the cap is abuse: cut the socket instead of draining it.
          oversized = true;
          chunks.length = 0;
          if (size > maxBodyBytes + 1024 * 1024) {
            done({ status: 413, error: `body exceeds ${maxBodyBytes} bytes` });
            req.destroy();
          }
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (oversized) return done({ status: 413, error: `body exceeds ${maxBodyBytes} bytes` });
        const text = Buffer.concat(chunks).toString("utf8");
        if (!text.trim()) return done({ value: {} });
        try { done({ value: JSON.parse(text) }); }
        catch { done({ status: 400, error: "malformed JSON" }); }
      });
      req.on("error", () => done({ status: 400, error: "request body error" }));
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (path === "/health") {
      if (method !== "GET") return fail(res, 405, "method not allowed", { allow: "GET" });
      return send(res, 200, { ok: true });
    }
    if (!path.startsWith("/v1/")) return fail(res, 404, "not found");

    // Auth before routing detail: unauthenticated callers learn nothing
    // about which /v1 routes exist.
    if (!tokenMatches(parseBearer(req.headers.authorization), resolveToken()))
      return fail(res, 401, "unauthorized", { "www-authenticate": "Bearer" });

    try {
      if (path === "/v1/status" && method === "GET") {
        const agents = legion.registry.list();
        return send(res, 200, {
          ok: true,
          agents: agents.length,
          agentsOnline: agents.filter((a) => a.health === "online").length,
          relayOnline: Boolean(legion.relay?.online),
          pendingOffline: legion.pendingOfflineCount ?? 0,
          deadLetter: legion.deadLetter?.list().length ?? 0,
          ledger: legion.verifyLedger(),
        });
      }
      if (path === "/v1/ledger/verify" && method === "GET")
        return send(res, 200, { ok: true, ledger: legion.verifyLedger() });
      if (path === "/v1/agents" && method === "GET")
        return send(res, 200, { ok: true, agents: legion.registry.list().map(agentView) });

      if (path === "/v1/agents" && method === "POST") {
        const body = await readJson(req);
        if (body.error) return fail(res, body.status, body.error);
        const { id, kind, capabilities } = body.value ?? {};
        // Allowlist only: endpoint/metadata are not accepted over the API.
        const rec = legion.registerAgent({ id, kind, capabilities });
        return send(res, 201, { ok: true, agent: agentView(rec) });
      }

      const heartbeat = /^\/v1\/agents\/([^/]+)\/heartbeat$/.exec(path);
      if (heartbeat && method === "POST") {
        const body = await readJson(req);
        if (body.error) return fail(res, body.status, body.error);
        const id = decodeURIComponent(heartbeat[1]);
        if (!legion.registry.get(id)) return fail(res, 404, "unknown agent");
        const patch = {};
        if (Number.isFinite(body.value?.load)) patch.load = body.value.load;
        return send(res, 200, { ok: true, agent: agentView(legion.heartbeat(id, patch)) });
      }

      if ((path === "/v1/tasks" || path === "/v1/dags") && method === "POST") {
        const body = await readJson(req);
        if (body.error) return fail(res, body.status, body.error);
        const input = body.value ?? {};
        const tasks = path === "/v1/tasks" ? [input.task] : input.tasks;
        if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > MAX_TASKS_PER_DAG)
          return fail(res, 400, `tasks must be an array of 1..${MAX_TASKS_PER_DAG}`);
        if (input.freeMB !== undefined && !(Number.isFinite(input.freeMB) && input.freeMB >= 0))
          return fail(res, 400, "freeMB must be a number >= 0");
        const approvalNonces = { ...(input.approvalNonces ?? {}) };
        if (path === "/v1/tasks" && typeof input.approvalNonce === "string" && tasks[0]?.id)
          approvalNonces[tasks[0].id] = input.approvalNonce;
        // Same path as in-process calls: approval gate, routing, governor.
        const { outcomes, governor } = await legion.runDag(tasks, executor, {
          freeMB: input.freeMB ?? 2048,
          approvalNonces,
        });
        if (path === "/v1/tasks") {
          const outcome = outcomes[0];
          return send(res, OUTCOME_STATUS[outcome.status] ?? 200,
            { ok: outcome.status === "done" || outcome.status === "deduped", outcome, governor });
        }
        return send(res, 200, { ok: true, outcomes, governor });
      }

      const known = ["/v1/status", "/v1/ledger/verify", "/v1/agents", "/v1/tasks", "/v1/dags"];
      if (known.includes(path) || heartbeat)
        return fail(res, 405, "method not allowed");
      return fail(res, 404, "not found");
    } catch (err) {
      // Client-caused validation errors are 400; anything else is a plain
      // 500 with no stack/internal detail. Never include the token/nonce.
      if (err instanceof TypeError) return fail(res, 400, err.message);
      return fail(res, 500, "internal error");
    }
  }

  const server = createServer((req, res) => {
    const started = Date.now();
    handle(req, res)
      .catch(() => { if (!res.headersSent) fail(res, 500, "internal error"); })
      .finally(() => {
        // Method + path (no query) + status only: no headers, no body,
        // so tokens and approval nonces can never reach a log line.
        if (logger) {
          try {
            logger({
              method: req.method,
              path: String(req.url ?? "").split("?")[0],
              status: res.statusCode,
              ms: Date.now() - started,
            });
          } catch { /* logging must never break the API */ }
        }
      });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  return {
    server,
    host,
    listen: () => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve(server.address()));
    }),
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
    address: () => server.address(),
  };
}
