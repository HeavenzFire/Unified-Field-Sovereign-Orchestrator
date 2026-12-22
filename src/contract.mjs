// HeavenzFire Legion — task contract, capability routing, idempotency dedupe.

export function validateTask(task) {
  const errors = [];
  if (!task || typeof task !== "object" || Array.isArray(task)) return { ok: false, errors: ["task must be an object"] };
  if (typeof task.id !== "string" || !task.id) errors.push("id required (string)");
  if (typeof task.capability !== "string" || !task.capability) errors.push("capability required (string)");
  if (typeof task.idempotencyKey !== "string" || !task.idempotencyKey) errors.push("idempotencyKey required (string)");
  if (task.payload !== undefined && (typeof task.payload !== "object" || task.payload === null || Array.isArray(task.payload)))
    errors.push("payload must be an object");
  if (task.dependsOn !== undefined && (!Array.isArray(task.dependsOn) || task.dependsOn.some((d) => typeof d !== "string" || !d)))
    errors.push("dependsOn must be string[]");
  if (task.dependsOn?.includes(task.id)) errors.push("task cannot depend on itself");
  if (task.priority !== undefined && !Number.isFinite(task.priority)) errors.push("priority must be a number");
  if (task.maxAttempts !== undefined && (!Number.isInteger(task.maxAttempts) || task.maxAttempts < 1))
    errors.push("maxAttempts must be an integer >= 1");
  if (task.prefer !== undefined && !["cloud", "offline"].includes(task.prefer)) errors.push("prefer must be 'cloud' or 'offline'");
  return { ok: errors.length === 0, errors };
}

export function assertTask(task) {
  const { ok, errors } = validateTask(task);
  if (!ok) throw new TypeError(`invalid task: ${errors.join("; ")}`);
  return { payload: {}, dependsOn: [], priority: 0, maxAttempts: 3, ...task };
}

/**
 * Pick best agent for task.capability. Accepts a Registry (uses findByCapability
 * incl. stale) or a plain agent array with {id,kind,capabilities,health?,load?}.
 * Order: online before stale, preferred kind, lowest load, then id (deterministic).
 * Offline agents are never picked. Returns agent or null.
 */
export function pickAgent(agentsOrRegistry, task, at) {
  assertTask(task);
  const pool = typeof agentsOrRegistry?.findByCapability === "function"
    ? agentsOrRegistry.findByCapability(task.capability, at, { includeStale: true })
    : (agentsOrRegistry ?? []).filter((a) => a.capabilities?.includes(task.capability) && a.health !== "offline");
  const rank = (a) => (a.health === "stale" ? 1 : 0);
  return [...pool].sort((a, b) =>
    rank(a) - rank(b) ||
    (task.prefer ? (a.kind === task.prefer ? 0 : 1) - (b.kind === task.prefer ? 0 : 1) : 0) ||
    (a.load ?? 0) - (b.load ?? 0) ||
    String(a.id).localeCompare(String(b.id)))[0] ?? null;
}

export class IdempotencyStore {
  #seen = new Map(); // key -> {at, result}
  constructor({ ttlMs = 3_600_000, now = () => Date.now() } = {}) { this.ttlMs = ttlMs; this.now = now; }

  #live(key, at) {
    const rec = this.#seen.get(key);
    if (rec && at - rec.at > this.ttlMs) { this.#seen.delete(key); return null; }
    return rec ?? null;
  }

  has(key, at = this.now()) { return this.#live(key, at) !== null; }
  get(key, at = this.now()) { return this.#live(key, at)?.result ?? null; }

  /** Claim a key. First caller wins; later callers get duplicate:true + prior result. */
  claim(key, at = this.now()) {
    if (typeof key !== "string" || !key) throw new TypeError("idempotencyKey required");
    const prior = this.#live(key, at);
    if (prior) return { duplicate: true, result: prior.result };
    this.#seen.set(key, { at, result: null });
    return { duplicate: false, result: null };
  }

  remember(key, result, at = this.now()) {
    const rec = this.#live(key, at) ?? { at, result: null };
    rec.result = result; this.#seen.set(key, rec); return result;
  }

  prune(at = this.now()) {
    let n = 0;
    for (const [k, r] of this.#seen) if (at - r.at > this.ttlMs) { this.#seen.delete(k); n++; }
    return n;
  }
  get size() { return this.#seen.size; }
}

export const createDedupeStore = (opts) => new IdempotencyStore(opts);
