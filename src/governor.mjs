// governor.mjs — HeavenzFire Legion Lane 4
// Pure RAM governor logic. No I/O, no OS calls, no timers: callers sample
// free memory themselves and pass the number in, so every decision here
// is deterministic and unit-testable.
//
// Tiers (free RAM, MiB):
//   > 1536        healthy    concurrency 2, heavy work allowed
//   700 .. 1536   constrained concurrency 1, heavy work allowed (singly)
//   350 .. <700   low        concurrency 1, heavy work DEFERRED
//   < 350         critical   concurrency 0 (paused), heavy work deferred

export const MB = 1024 * 1024;

export const THRESHOLDS_MB = Object.freeze({
  healthyAbove: 1536, // > 1.5 GiB
  constrainedAtLeast: 700, // ~1 GiB band floor
  lowAtLeast: 350,
});

function assertFiniteNonNegative(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a finite number >= 0, got ${value}`);
  }
}

/**
 * Decide scheduling posture from free RAM in MiB.
 * @param {number} freeMB free memory in mebibytes (1024*1024 bytes)
 * @returns {{tier:string, freeMB:number, concurrency:number, paused:boolean,
 *            heavyDeferred:boolean, allowHeavy:boolean, reason:string}}
 */
export function governorForFreeMB(freeMB) {
  assertFiniteNonNegative(freeMB, 'freeMB');
  const { healthyAbove, constrainedAtLeast, lowAtLeast } = THRESHOLDS_MB;

  if (freeMB > healthyAbove) {
    return freeze({
      tier: 'healthy', freeMB, concurrency: 2, paused: false,
      heavyDeferred: false, allowHeavy: true,
      reason: `free ${fmt(freeMB)} > 1.5GiB: run 2 concurrently`,
    });
  }
  if (freeMB >= constrainedAtLeast) {
    return freeze({
      tier: 'constrained', freeMB, concurrency: 1, paused: false,
      heavyDeferred: false, allowHeavy: true,
      reason: `free ${fmt(freeMB)} in [700MiB, 1.5GiB]: run 1 at a time`,
    });
  }
  if (freeMB >= lowAtLeast) {
    return freeze({
      tier: 'low', freeMB, concurrency: 1, paused: false,
      heavyDeferred: true, allowHeavy: false,
      reason: `free ${fmt(freeMB)} in [350MiB, 700MiB): run 1 light task, defer heavy`,
    });
  }
  return freeze({
    tier: 'critical', freeMB, concurrency: 0, paused: true,
    heavyDeferred: true, allowHeavy: false,
    reason: `free ${fmt(freeMB)} < 350MiB: pause all new work`,
  });
}

/** Same decision from free RAM in bytes. */
export function governorForFreeBytes(freeBytes) {
  assertFiniteNonNegative(freeBytes, 'freeBytes');
  return governorForFreeMB(freeBytes / MB);
}

/** Alias kept short for call sites. */
export const decide = governorForFreeMB;

function fmt(mb) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)}GiB` : `${Math.round(mb)}MiB`;
}
function freeze(o) { return Object.freeze(o); }

/**
 * Admission check for one candidate task.
 * @param {{freeMB:number, running?:number, heavy?:boolean}} input
 * @returns {{admit:boolean, decision:object, reason:string}}
 */
export function canAdmit({ freeMB, running = 0, heavy = false } = {}) {
  assertFiniteNonNegative(running, 'running');
  const decision = governorForFreeMB(freeMB);
  if (decision.paused) {
    return freeze({ admit: false, decision, reason: `paused (${decision.tier}): ${decision.reason}` });
  }
  if (heavy && decision.heavyDeferred) {
    return freeze({ admit: false, decision, reason: `heavy task deferred (${decision.tier}): ${decision.reason}` });
  }
  if (running >= decision.concurrency) {
    return freeze({
      admit: false, decision,
      reason: `concurrency full (${running}/${decision.concurrency}, ${decision.tier})`,
    });
  }
  return freeze({
    admit: true, decision,
    reason: `admitted (${running + 1}/${decision.concurrency}, ${decision.tier}${heavy ? ', heavy' : ''})`,
  });
}

/**
 * Partition a queue into runnable-now vs deferred under current RAM.
 * Light tasks fill slots first when heavy work is deferred; order within
 * each class is preserved. Pure: inputs are not mutated.
 * @param {Array<{id?:unknown, heavy?:boolean}>} tasks
 * @param {number} freeMB
 * @param {number} [running]
 */
export function planQueue(tasks, freeMB, running = 0) {
  if (!Array.isArray(tasks)) throw new TypeError('tasks must be an array');
  const decision = governorForFreeMB(freeMB);
  const slots = Math.max(0, decision.concurrency - running);
  const runnable = [];
  const deferred = [];
  for (const task of tasks) {
    const heavy = Boolean(task?.heavy);
    if (runnable.length < slots && !(heavy && decision.heavyDeferred)) {
      runnable.push(task);
    } else {
      deferred.push(task);
    }
  }
  return freeze({ decision, slots, runnable: Object.freeze(runnable), deferred: Object.freeze(deferred) });
}
