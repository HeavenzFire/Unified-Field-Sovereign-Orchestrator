// bench.mjs — HeavenzFire Legion Lane 4
// Classical baseline benchmark: sequential dispatch vs capability-routed
// dispatch, simulated over N tasks.
//
// This is ordinary classical scheduling arithmetic (greedy earliest-finish
// assignment to capable workers). It makes NO quantum claim of any kind:
// no quantum hardware, no quantum algorithm, no quantum advantage. Any
// speedup shown is plain parallelism + capability matching, and it is
// bounded by worker count and task mix.
//
// Simulation, not execution: task "costs" are simulated milliseconds, so
// makespans are computed, not slept through. Wall-clock time reported is
// only how long the simulation itself took. Deterministic for a seed.

import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

export const CAPABILITIES = Object.freeze(['cpu', 'io', 'gpu', 'net']);

/** Deterministic PRNG (mulberry32) so runs are reproducible. */
export function mulberry32(seed = 1) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generate N deterministic tasks: {id, capability, costMs}.
 * costMs in [1, 100] simulated ms.
 */
export function generateTasks(n, { seed = 1, capabilities = CAPABILITIES } = {}) {
  if (!Number.isInteger(n) || n < 0) throw new TypeError(`n must be an integer >= 0, got ${n}`);
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    throw new TypeError('capabilities must be a non-empty array');
  }
  const rand = mulberry32(seed);
  return Array.from({ length: n }, (_, i) => ({
    id: i,
    capability: capabilities[Math.floor(rand() * capabilities.length)],
    costMs: 1 + Math.floor(rand() * 100),
  }));
}

/**
 * Default worker pool: `count` workers, each covering a rotating pair of
 * capabilities (every capability covered when count >= 2). Pass explicit
 * workers to simulateRouted/runBench to model a real fleet.
 */
export function defaultWorkers(count = 4, capabilities = CAPABILITIES) {
  if (!Number.isInteger(count) || count < 1) throw new TypeError(`worker count must be an integer >= 1, got ${count}`);
  return Array.from({ length: count }, (_, i) => ({
    id: `w${i}`,
    capabilities: [...new Set([
      capabilities[i % capabilities.length],
      capabilities[(i + 1) % capabilities.length],
    ])],
  }));
}

function validateTasks(tasks) {
  if (!Array.isArray(tasks)) throw new TypeError('tasks must be an array');
  for (const t of tasks) {
    if (!t || typeof t.capability !== 'string' || !(t.costMs >= 0)) {
      throw new TypeError(`invalid task: ${JSON.stringify(t)}`);
    }
  }
}

/** Sequential baseline: one lane, tasks in order. Makespan = sum of costs. */
export function simulateSequential(tasks) {
  validateTasks(tasks);
  const start = performance.now();
  let makespanMs = 0;
  for (const t of tasks) makespanMs += t.costMs;
  return {
    mode: 'sequential',
    taskCount: tasks.length,
    completed: tasks.length,
    unroutable: 0,
    makespanMs,
    totalCostMs: makespanMs,
    perWorker: [{ id: 'sequential', tasks: tasks.length, busyMs: makespanMs }],
    wallMs: performance.now() - start,
  };
}

/**
 * Capability-routed dispatch: greedy, in task order, each task goes to the
 * capable worker that would finish it earliest (ties: lowest worker index).
 * Tasks no worker can run are counted unroutable, never silently dropped.
 */
export function simulateRouted(tasks, workers = defaultWorkers()) {
  validateTasks(tasks);
  if (!Array.isArray(workers) || workers.length === 0) {
    throw new TypeError('workers must be a non-empty array');
  }
  const start = performance.now();
  const state = workers.map((w) => ({
    id: w.id, capabilities: new Set(w.capabilities), availableAtMs: 0, tasks: 0, busyMs: 0,
  }));
  let completed = 0;
  let unroutable = 0;
  let totalCostMs = 0;
  for (const t of tasks) {
    totalCostMs += t.costMs;
    let best = null;
    for (const w of state) {
      if (!w.capabilities.has(t.capability)) continue;
      if (best === null || w.availableAtMs < best.availableAtMs) best = w;
    }
    if (best === null) { unroutable += 1; continue; }
    best.availableAtMs += t.costMs;
    best.busyMs += t.costMs;
    best.tasks += 1;
    completed += 1;
  }
  return {
    mode: 'capability-routed',
    taskCount: tasks.length,
    completed,
    unroutable,
    makespanMs: state.reduce((m, w) => Math.max(m, w.availableAtMs), 0),
    totalCostMs,
    perWorker: state.map(({ id, tasks: c, busyMs }) => ({ id, tasks: c, busyMs })),
    wallMs: performance.now() - start,
  };
}

/**
 * Run both modes over the same N tasks and compare simulated makespans.
 * speedup = sequentialMakespan / routedMakespan (classical parallelism
 * only; <= worker count in the ideal case, usually less).
 */
export function runBench({ n = 1000, seed = 1, workers = defaultWorkers(), tasks } = {}) {
  const list = tasks ?? generateTasks(n, { seed });
  const sequential = simulateSequential(list);
  const routed = simulateRouted(list, workers);
  const speedup = routed.makespanMs > 0 ? sequential.makespanMs / routed.makespanMs : 1;
  return {
    kind: 'classical-baseline',
    quantumClaim: 'none',
    n: list.length,
    seed,
    workerCount: workers.length,
    sequential,
    routed,
    speedup: Number(speedup.toFixed(3)),
    note: 'Simulated makespans from task costs; wallMs is simulation time only. '
      + 'Speedup is classical parallelism/capability routing, not quantum advantage.',
  };
}

function main(argv) {
  const n = Number(argv[0] ?? 1000);
  const workerCount = Number(argv[1] ?? 4);
  const seed = Number(argv[2] ?? 1);
  const result = runBench({ n, seed, workers: defaultWorkers(workerCount) });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
