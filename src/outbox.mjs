// Offline outbox: ordered queue + idempotent replay + conflict detection.
// An item is { id, kind?, payload } where kind is e.g. "task" or "result".
import { createHash } from "node:crypto";

export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

export function payloadHash(payload) {
  return createHash("sha256").update(stableStringify(payload ?? null)).digest("hex");
}

function normalize(item) {
  if (!item || typeof item.id !== "string" || item.id.length === 0) {
    throw new TypeError("item.id must be a non-empty string");
  }
  const payload = item.payload ?? null;
  return { id: item.id, kind: item.kind ?? "task", payload, hash: payloadHash(payload) };
}

export class Outbox {
  #queue = []; // normalized items, FIFO
  #queuedById = new Map(); // id -> hash
  #appliedById = new Map(); // id -> hash
  #conflicts = []; // { id, existingHash, incomingHash, payload }
  #onChange;

  constructor({ onChange = null } = {}) { this.#onChange = onChange; }
  #notify() { if (this.#onChange) this.#onChange(this.snapshot()); }

  snapshot() {
    return {
      queue: this.#queue.map((q) => ({ ...q })),
      applied: [...this.#appliedById.entries()].map(([id, hash]) => ({ id, hash })),
      conflicts: this.#conflicts.map((c) => ({ ...c })),
    };
  }
  static restore(snapshot, { onChange = null } = {}) {
    const box = new Outbox({ onChange });
    for (const q of snapshot?.queue ?? []) { box.#queue.push({ ...q }); box.#queuedById.set(q.id, q.hash); }
    for (const a of snapshot?.applied ?? []) box.#appliedById.set(a.id, a.hash);
    box.#conflicts = (snapshot?.conflicts ?? []).map((c) => ({ ...c }));
    return box;
  }

  get size() { return this.#queue.length; }
  get appliedCount() { return this.#appliedById.size; }

  pending() { return this.#queue.map(({ id, kind, payload }) => ({ id, kind, payload })); }
  conflicts() { return this.#conflicts.map((c) => ({ ...c })); }
  hasApplied(id) { return this.#appliedById.has(id); }
  isQueued(id) { return this.#queuedById.has(id); }

  // Classify an item against queued+applied state without mutating.
  // -> "new" | "duplicate" (same id, same hash) | "conflict" (same id, other hash)
  check(item) {
    const n = normalize(item);
    const existing = this.#appliedById.get(n.id) ?? this.#queuedById.get(n.id);
    if (existing === undefined) return { status: "new", ...n };
    return { status: existing === n.hash ? "duplicate" : "conflict", existingHash: existing, ...n };
  }

  #recordConflict(n, existingHash) {
    const entry = { id: n.id, existingHash, incomingHash: n.hash, payload: n.payload };
    // Don't grow the list on repeated replays of the same conflict.
    if (!this.#conflicts.some((c) => c.id === entry.id && c.incomingHash === entry.incomingHash)) {
      this.#conflicts.push(entry);
    }
    return entry;
  }

  // Queue for later delivery. Duplicates are a no-op; conflicts are recorded
  // and NOT queued (the first payload for an id wins).
  enqueue(item) {
    const c = this.check(item);
    if (c.status === "duplicate") return { status: "duplicate", id: c.id, queued: false };
    if (c.status === "conflict") {
      this.#recordConflict(c, c.existingHash);
      return { status: "conflict", id: c.id, queued: false };
    }
    this.#queue.push(c);
    this.#queuedById.set(c.id, c.hash);
    this.#notify();
    return { status: "queued", id: c.id, queued: true, position: this.#queue.length };
  }

  // Mark an id applied (e.g. delivered immediately by the relay).
  // Returns "applied" | "duplicate" | "conflict".
  markApplied(item) {
    const c = this.check(item);
    if (c.status === "duplicate" && this.#appliedById.has(c.id)) return "duplicate";
    if (c.status === "conflict") { this.#recordConflict(c, c.existingHash); return "conflict"; }
    this.#appliedById.set(c.id, c.hash);
    this.#queuedById.delete(c.id);
    this.#queue = this.#queue.filter((q) => q.id !== c.id);
    this.#notify();
    return "applied";
  }

  // Flush queued items in FIFO order through deliver(item) (sync or async).
  // Stops at the first delivery error, preserving order of the remainder.
  // Already-applied ids are skipped; conflicts are recorded, not delivered.
  async flush(deliver) {
    if (typeof deliver !== "function") throw new TypeError("flush(deliver) requires a function");
    const report = { delivered: 0, skipped: 0, conflicts: 0, remaining: 0, error: null };
    while (this.#queue.length > 0) {
      const head = this.#queue[0];
      const appliedHash = this.#appliedById.get(head.id);
      if (appliedHash !== undefined) {
        this.#queue.shift();
        this.#queuedById.delete(head.id);
        if (appliedHash === head.hash) report.skipped++;
        else { this.#recordConflict(head, appliedHash); report.conflicts++; }
        continue;
      }
      try {
        await deliver({ id: head.id, kind: head.kind, payload: head.payload });
      } catch (err) {
        report.error = err instanceof Error ? err.message : String(err);
        break;
      }
      this.#queue.shift();
      this.#queuedById.delete(head.id);
      this.#appliedById.set(head.id, head.hash);
      this.#notify(); // applied is durable before the next delivery
      report.delivered++;
    }
    report.remaining = this.#queue.length;
    return report;
  }

  // Replay a batch (e.g. re-sent after a reconnect) through apply(item).
  // Already-applied ids with the same hash are skipped (idempotent);
  // same id with a different hash is a conflict and is not applied.
  async replay(items, apply) {
    if (typeof apply !== "function") throw new TypeError("replay(items, apply) requires a function");
    const report = { applied: 0, skipped: 0, conflicts: 0, conflictIds: [] };
    for (const item of items) {
      const n = normalize(item);
      const existing = this.#appliedById.get(n.id);
      if (existing !== undefined) {
        if (existing === n.hash) report.skipped++;
        else {
          this.#recordConflict(n, existing);
          report.conflicts++;
          report.conflictIds.push(n.id);
        }
        continue;
      }
      await apply({ id: n.id, kind: n.kind, payload: n.payload });
      this.#appliedById.set(n.id, n.hash);
      this.#notify();
      report.applied++;
    }
    return report;
  }
}
