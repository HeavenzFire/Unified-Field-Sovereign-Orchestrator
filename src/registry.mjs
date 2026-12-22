// HeavenzFire Legion — agent registry (cloud + offline), heartbeat & leases.
const KINDS = new Set(["cloud", "offline"]);

export class Registry {
  #agents = new Map();
  constructor({ leaseMs = 30_000, staleMs = null, now = () => Date.now() } = {}) {
    if (!(leaseMs > 0)) throw new TypeError("leaseMs must be > 0");
    this.leaseMs = leaseMs;
    this.staleMs = staleMs ?? Math.floor(leaseMs / 2);
    if (!(this.staleMs >= 0 && this.staleMs <= leaseMs)) throw new TypeError("staleMs must be within [0, leaseMs]");
    this.now = now;
  }

  register(agent, at = this.now()) {
    if (!agent || typeof agent.id !== "string" || !agent.id) throw new TypeError("agent.id required");
    if (!KINDS.has(agent.kind)) throw new TypeError("agent.kind must be 'cloud' or 'offline'");
    if (!Array.isArray(agent.capabilities) || agent.capabilities.some((c) => typeof c !== "string" || !c))
      throw new TypeError("agent.capabilities must be string[]");
    const rec = {
      id: agent.id, kind: agent.kind, capabilities: [...new Set(agent.capabilities)],
      endpoint: agent.endpoint ?? null, metadata: agent.metadata ?? {},
      load: agent.load ?? 0, registeredAt: at, lastSeenAt: at, leaseExpiresAt: at + this.leaseMs,
    };
    this.#agents.set(rec.id, rec);
    return this.#view(rec, at);
  }

  heartbeat(id, at = this.now(), patch = {}) {
    const rec = this.#agents.get(id);
    if (!rec) throw new Error(`unknown agent: ${id}`);
    rec.lastSeenAt = at;
    rec.leaseExpiresAt = at + this.leaseMs;
    if (patch.load !== undefined) rec.load = patch.load;
    if (patch.capabilities !== undefined) rec.capabilities = [...new Set(patch.capabilities)];
    return this.#view(rec, at);
  }

  health(id, at = this.now()) {
    const rec = this.#agents.get(id);
    return rec ? this.#health(rec, at) : "offline";
  }

  #health(rec, at) {
    if (at <= rec.lastSeenAt + this.staleMs) return "online";
    if (at <= rec.leaseExpiresAt) return "stale";
    return "offline";
  }

  #view(rec, at) { return { ...rec, capabilities: [...rec.capabilities], health: this.#health(rec, at) }; }

  get(id, at = this.now()) {
    const rec = this.#agents.get(id);
    return rec ? this.#view(rec, at) : null;
  }

  list(at = this.now()) { return [...this.#agents.values()].map((r) => this.#view(r, at)); }

  findByCapability(capability, at = this.now(), { includeStale = false } = {}) {
    return this.list(at).filter((a) =>
      a.capabilities.includes(capability) &&
      (a.health === "online" || (includeStale && a.health === "stale")));
  }

  /** Remove lease-expired agents; returns their ids (sorted). */
  sweep(at = this.now()) {
    const expired = [];
    for (const [id, rec] of this.#agents) if (at > rec.leaseExpiresAt) { expired.push(id); this.#agents.delete(id); }
    return expired.sort();
  }

  remove(id) { return this.#agents.delete(id); }
  get size() { return this.#agents.size; }
}

export const createRegistry = (opts) => new Registry(opts);
