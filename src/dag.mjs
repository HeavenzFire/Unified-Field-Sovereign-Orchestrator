// HeavenzFire Legion — DAG dispatch order, retry/backoff, dead-letter queue.
import { assertTask } from "./contract.mjs";

/** Topological dispatch order (Kahn). Ready ties: higher priority first, then input order. */
export function dispatchOrder(tasks) {
  const byId = new Map();
  tasks.forEach((t, i) => {
    assertTask(t);
    if (byId.has(t.id)) throw new Error(`duplicate task id: ${t.id}`);
    byId.set(t.id, { task: t, i, deps: new Set(t.dependsOn ?? []) });
  });
  for (const { task, deps } of byId.values())
    for (const d of deps) if (!byId.has(d)) throw new Error(`task ${task.id} depends on unknown task: ${d}`);

  const done = new Set(), order = [];
  while (order.length < byId.size) {
    const ready = [...byId.values()]
      .filter(({ task, deps }) => !done.has(task.id) && [...deps].every((d) => done.has(d)))
      .sort((a, b) => (b.task.priority ?? 0) - (a.task.priority ?? 0) || a.i - b.i);
    if (!ready.length) throw new Error(`cycle detected among: ${[...byId.keys()].filter((id) => !done.has(id)).join(", ")}`);
    done.add(ready[0].task.id);
    order.push(ready[0].task);
  }
  return order;
}

/** Tasks whose dependencies are all in `completed` and which are not completed themselves. */
export function readyTasks(tasks, completed = new Set()) {
  const done = completed instanceof Set ? completed : new Set(completed);
  return tasks.filter((t) => !done.has(t.id) && (t.dependsOn ?? []).every((d) => done.has(d)));
}

/** Pure exponential backoff for a 1-based retry attempt. No jitter unless seed given. */
export function backoffMs(attempt, { baseMs = 500, factor = 2, maxMs = 30_000, jitterMs = 0, seed = 0 } = {}) {
  if (!Number.isInteger(attempt) || attempt < 1) throw new TypeError("attempt must be an integer >= 1");
  const raw = Math.min(maxMs, baseMs * factor ** (attempt - 1));
  if (!jitterMs) return raw;
  // Deterministic pseudo-jitter in [0, jitterMs) from seed+attempt (pure, reproducible).
  const x = Math.sin(seed * 9973 + attempt * 7919) * 10000;
  return raw + Math.floor((x - Math.floor(x)) * jitterMs);
}

/** Delays before retries 1..maxAttempts-1 (empty if maxAttempts <= 1). */
export function retrySchedule(maxAttempts, opts = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new TypeError("maxAttempts must be an integer >= 1");
  return Array.from({ length: maxAttempts - 1 }, (_, i) => backoffMs(i + 1, opts));
}

export const shouldDeadLetter = (task, attempt) => attempt >= (task.maxAttempts ?? 3);

export class DeadLetterQueue {
  #items = new Map();
  constructor({ now = () => Date.now() } = {}) { this.now = now; }

  add(task, error, attempts = task.maxAttempts ?? 3, at = this.now()) {
    assertTask(task);
    const entry = {
      task, attempts, deadAt: at,
      error: error instanceof Error ? error.message : String(error ?? "unknown error"),
    };
    this.#items.set(task.id, entry);
    return entry;
  }

  /** Record a failure; dead-letters only when attempts are exhausted. Returns entry or null. */
  fail(task, error, attempt, at = this.now()) {
    return shouldDeadLetter(task, attempt) ? this.add(task, error, attempt, at) : null;
  }

  get(id) { return this.#items.get(id) ?? null; }
  list() { return [...this.#items.values()]; }
  remove(id) { return this.#items.delete(id); }
  clear() { this.#items.clear(); }
  get size() { return this.#items.size; }
}

export const createDeadLetterQueue = (opts) => new DeadLetterQueue(opts);
