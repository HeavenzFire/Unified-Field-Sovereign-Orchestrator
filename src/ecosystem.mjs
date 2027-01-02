// Psi_ecosystem -> 1 field: all 10 silos as one vector field, math only.
// Hardened: quota NaN-proof + epoch reset, backoff validated, field sealed.
import { PIPELINE, drift, minimizeDrift, makeReceipt, verifyReceipt, hash, canonical } from './mcp-bridge-silos.mjs';
import { assertBranch } from './swarm.mjs';

const round = (x) => Number(x.toFixed(12));
export function createField(dim = 2, fill = 0) {
  return Object.fromEntries(PIPELINE.map((id) => [id, Array(dim).fill(fill)]));
}
export function fieldDrift(field, baseline) {
  const per = PIPELINE.map((id) => drift(field[id], baseline[id]));
  return Math.sqrt(per.reduce((a, d) => a + d ** 2, 0) / per.length);
}
export const coherence = (field, baseline) => 1 / (1 + fieldDrift(field, baseline));
export function refineAllSilos(field, baseline, alpha = 0.5) {
  const next = Object.fromEntries(PIPELINE.map((id) => [id, minimizeDrift(field[id], baseline[id], alpha)]));
  return { field: next, driftBefore: fieldDrift(field, baseline), driftAfter: fieldDrift(next, baseline) };
}
export function refineContinuously(field, baseline, { alpha = 0.5, epsilon = 1e-6, maxSteps = 100 } = {}) {
  if (!(alpha > 0 && alpha < 1)) throw new Error('alpha must be in (0,1)');
  if (!(Number.isFinite(epsilon) && epsilon > 0) || !Number.isInteger(maxSteps) || maxSteps < 0) throw new Error('bad epsilon/maxSteps');
  let current = field;
  const history = [fieldDrift(current, baseline)];
  while (history.at(-1) > epsilon && history.length - 1 < maxSteps) {
    current = refineAllSilos(current, baseline, alpha).field;
    history.push(fieldDrift(current, baseline));
  }
  return { field: current, history, steps: history.length - 1, converged: history.at(-1) <= epsilon };
}
// Quota lawful: hard budget, NaN-proof. reset(epoch) only advances epoch;
// same/older epoch never refills a spent budget.
export function createQuota(limit) {
  if (!Number.isFinite(limit) || limit <= 0) throw new Error('quota limit must be positive finite');
  let used = 0; let epoch = 0;
  return {
    get used() { return used; },
    get remaining() { return limit - used; },
    get epoch() { return epoch; },
    consume(n = 1) {
      if (!Number.isFinite(n) || n < 0 || used + n > limit) return false;
      used += n; return true;
    },
    reset(nextEpoch) {
      if (!Number.isInteger(nextEpoch) || nextEpoch <= epoch) return false;
      epoch = nextEpoch; used = 0; return true;
    },
  };
}
export function lawfulBackoffMs(attempt, baseMs = 1000, capMs = 60000) {
  if (!Number.isFinite(attempt) || attempt < 0) throw new Error('attempt must be finite >= 0');
  if (!Number.isFinite(baseMs) || baseMs <= 0 || !Number.isFinite(capMs) || capMs < baseMs) throw new Error('bad base/cap');
  return Math.min(capMs, baseMs * 2 ** Math.floor(attempt));
}
export function ecosystemStep({ field, baseline, branch, prevReceipt = null, alpha = 0.5 }) {
  assertBranch(branch);
  const { field: next, driftBefore, driftAfter } = refineAllSilos(field, baseline, alpha);
  const record = makeReceipt({
    spec: 'Psi_ecosystem->1 field;continuous build/refine all silos;math-only;100gate;receipts;branch!=main;quota lawful',
    branch, silos: PIPELINE.length,
    fieldHash: hash(canonical(next)),
    driftBefore: round(driftBefore), driftAfter: round(driftAfter),
    coherence: round(coherence(next, baseline)), prevReceipt,
  });
  return { field: next, record };
}
const mulberry32 = (seed) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export function ecosystemGate100(seed = 7, { validateTrial = () => true } = {}) {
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
      && second.record.driftAfter < first.record.driftAfter
      && validateTrial({ trial, converged, steps, first, second }) === true) passed++;
  }
  return { trials: 100, passed, gate: passed === 100 };
}
