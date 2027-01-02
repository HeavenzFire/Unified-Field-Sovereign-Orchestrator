// Psi_ecosystem -> 1 field: all 10 silos as one vector field, math only.
// Continuous build/refine: iterate drift minimization until convergence.
// Quota lawful: quotas are respected, never evaded; backoff, do not bypass.
import { PIPELINE, drift, minimizeDrift, makeReceipt, verifyReceipt } from './mcp-bridge-silos.mjs';
import { assertBranch } from './swarm.mjs';

const round = (x) => Number(x.toFixed(12));

// One field: { siloId: vector } for every silo in the pipeline.
export function createField(dim = 2, fill = 0) {
  return Object.fromEntries(PIPELINE.map((id) => [id, Array(dim).fill(fill)]));
}

// Field drift: RMS over all silos of per-silo RMS drift. One number.
export function fieldDrift(field, baseline) {
  const per = PIPELINE.map((id) => drift(field[id], baseline[id]));
  return Math.sqrt(per.reduce((a, d) => a + d ** 2, 0) / per.length);
}

// Coherence in (0,1]: 1 at baseline, decays with drift. Math only.
export const coherence = (field, baseline) => 1 / (1 + fieldDrift(field, baseline));

// Refine ALL silos one step toward baseline; drift scales by (1-alpha).
export function refineAllSilos(field, baseline, alpha = 0.5) {
  const next = Object.fromEntries(PIPELINE.map((id) => [id, minimizeDrift(field[id], baseline[id], alpha)]));
  return { field: next, driftBefore: fieldDrift(field, baseline), driftAfter: fieldDrift(next, baseline) };
}

// Continuous build/refine: iterate until drift <= epsilon or maxSteps.
// History is strictly decreasing while drift > 0 (alpha in (0,1)).
export function refineContinuously(field, baseline, { alpha = 0.5, epsilon = 1e-6, maxSteps = 100 } = {}) {
  if (!(alpha > 0 && alpha < 1)) throw new Error('alpha must be in (0,1)');
  let current = field;
  const history = [fieldDrift(current, baseline)];
  while (history.at(-1) > epsilon && history.length - 1 < maxSteps) {
    current = refineAllSilos(current, baseline, alpha).field;
    history.push(fieldDrift(current, baseline));
  }
  return { field: current, history, steps: history.length - 1, converged: history.at(-1) <= epsilon };
}

// Quota lawful: a hard budget. consume() refuses past the limit;
// lawfulBackoff() says how long to wait. No evasion path exists here.
export function createQuota(limit) {
  if (!(limit > 0)) throw new Error('quota limit must be positive');
  let used = 0;
  return {
    get used() { return used; },
    get remaining() { return limit - used; },
    consume(n = 1) {
      if (n < 0 || used + n > limit) return false;
      used += n; return true;
    },
    reset() { used = 0; },
  };
}

export const lawfulBackoffMs = (attempt, baseMs = 1000, capMs = 60000) =>
  Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));

// One ecosystem step, sealed into a receipt chain (prev receipt included).
export function ecosystemStep({ field, baseline, branch, prevReceipt = null, alpha = 0.5 }) {
  assertBranch(branch);
  const { field: next, driftBefore, driftAfter } = refineAllSilos(field, baseline, alpha);
  const record = makeReceipt({
    spec: 'Psi_ecosystem->1 field;continuous build/refine all silos;math-only;100gate;receipts;branch!=main;quota lawful',
    branch,
    silos: PIPELINE.length,
    driftBefore: round(driftBefore),
    driftAfter: round(driftAfter),
    coherence: round(coherence(next, baseline)),
    prevReceipt,
  });
  return { field: next, record };
}

// 100gate for the ecosystem: 100 seeded fields must all converge,
// keep a verifiable receipt chain, and never exceed quota.
const mulberry32 = (seed) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export function ecosystemGate100(seed = 7) {
  const rand = mulberry32(seed);
  let passed = 0;
  for (let trial = 0; trial < 100; trial++) {
    const baseline = createField(2, 0);
    const field = Object.fromEntries(PIPELINE.map((id) => [id, [rand() * 4 - 2, rand() * 4 - 2]]));
    const quota = createQuota(1000);
    const { converged, steps } = refineContinuously(field, baseline);
    const first = ecosystemStep({ field, baseline, branch: 'feat/mcp-bridge-silos' });
    const second = ecosystemStep({ field: first.field, baseline, branch: 'feat/mcp-bridge-silos', prevReceipt: first.record.receipt });
    if (converged && steps <= 100 && quota.consume(steps) && quota.used <= 1000
      && verifyReceipt(first.record) && verifyReceipt(second.record)
      && second.record.prevReceipt === first.record.receipt
      && second.record.driftAfter < first.record.driftAfter) passed++;
  }
  return { trials: 100, passed, gate: passed === 100 };
}
