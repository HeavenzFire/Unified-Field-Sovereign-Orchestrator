// Psi_swarm: many inference engines -> exactly one decision.
// Hardened: unseen -> ESCALATE (no decision), gate checks permutation stability.
import { SILOS, drift, minimizeDrift, makeReceipt, verifyReceipt } from './mcp-bridge-silos.mjs';

export function assertBranch(branch) {
  if (!branch || branch === 'main' || branch === 'refs/heads/main') throw new Error(`refusing branch: ${branch}`);
  return branch;
}
export function unifyEngines(engines, input) {
  if (!Array.isArray(engines) || engines.length === 0) throw new Error('swarm needs at least one engine');
  const ids = new Set();
  for (const e of engines) {
    if (!e || typeof e.id !== 'string' || !e.id || ids.has(e.id)) throw new Error(`duplicate or missing engine id: ${e?.id}`);
    if (!(e.weight > 0) || !Number.isFinite(e.weight)) throw new Error(`bad weight for ${e.id}`);
    ids.add(e.id);
  }
  const ordered = [...engines].sort((a, b) => a.id.localeCompare(b.id));
  const maxWeight = Math.max(...ordered.map(e => e.weight));
  const scaledTotal = ordered.reduce((sum, e) => sum + e.weight / maxWeight, 0);
  const weights = Object.create(null), totals = new Map(), failures = [];
  for (const e of ordered) {
    const w = (e.weight / maxWeight) / scaledTotal; weights[e.id] = w;
    try {
      const result = e.infer(input);
      if (typeof result?.choice !== 'string' || !(result.score >= 0) || !Number.isFinite(result.score)) throw new Error('invalid inference result');
      const next = (totals.get(result.choice) ?? 0) + w * result.score;
      if (!Number.isFinite(next)) throw new Error('weighted score overflow');
      totals.set(result.choice, next);
    } catch (error) { failures.push({ id: e.id, reason: error?.message ?? 'inference failed' }); }
  }
  const plainTotals = Object.fromEntries([...totals.entries()].sort(([a], [b]) => a.localeCompare(b)));
  let decision = null;
  for (const choice of Object.keys(plainTotals)) if (decision === null || plainTotals[choice] > plainTotals[decision]) decision = choice;
  return { decision, totals: plainTotals, weights, engines: engines.length, failures };
}
export function chiUnseen(value, seen, threshold = 3) {
  if (!Number.isFinite(value) || !Array.isArray(seen) || seen.length === 0 || seen.some((x) => !Number.isFinite(x))) throw new Error('chiUnseen needs a finite value and seen set');
  if (!Number.isFinite(threshold) || threshold < 0) throw new Error('bad threshold');
  const scale = Math.max(1, Math.abs(value), ...seen.map(Math.abs));
  const values = seen.map(x => x / scale), meanN = values.reduce((a,b)=>a+b,0) / values.length;
  const varianceN = values.reduce((a,b)=>a+(b-meanN)**2,0) / values.length;
  const sdN = Math.sqrt(varianceN), mean = meanN * scale, sd = sdN * scale;
  const unseen = sdN === 0 ? value / scale !== meanN : Math.abs((value / scale - meanN) / sdN) > threshold;
  const chi = sdN === 0 ? (unseen ? Number.MAX_VALUE : 0) : Math.abs((value / scale - meanN) / sdN);
  return { value, mean, sd, chi, unseen };
}
const round = (x) => Number(x.toFixed(12));
export function swarmStep({ engines, input, seen, state, baseline, branch }) {
  assertBranch(branch);
  const novelty = chiUnseen(input.value, seen);
  const unified = novelty.unseen ? null : unifyEngines(engines, input);
  const corrected = minimizeDrift(state, baseline, 0.5);
  return makeReceipt({
    spec: 'Psi_swarm;Sigma(inference engines)->1;chi_unseen;drift(math)->min;100gate;branch!=main',
    branch,
    decision: unified?.failures.length ? null : unified?.decision ?? null,
    escalate: novelty.unseen || !unified?.decision || unified.failures.length > 0,
    engines: engines.length,
    unseen: novelty.unseen,
    chi: round(novelty.chi),
    driftBefore: round(drift(state, baseline)),
    driftAfter: round(drift(corrected, baseline)),
  });
}
const editDistance = (a, b) => {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return dp[a.length][b.length];
};
export function attemptAbility(ability) {
  for (const silo of SILOS) if (silo.abilities.includes(ability)) return { possible: true, ability, silo: silo.id };
  const nearest = SILOS.flatMap((s) => s.abilities)
    .sort((x, y) => editDistance(ability, x) - editDistance(ability, y) || x.localeCompare(y)).slice(0, 3);
  return { possible: false, ability, nearest, escalation: 'human-or-new-silo' };
}
const mulberry32 = (seed) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export function gate100(seed = 1, { validateTrial = () => true } = {}) {
  const rand = mulberry32(seed);
  let passed = 0;
  for (let trial = 0; trial < 100; trial++) {
    const outputs = [1, 2, 3].map(() => ({ choice: rand() < 0.5 ? 'alpha' : 'beta', score: rand() }));
    const engines = outputs.map((o, i) => ({ id: `engine-${i + 1}`, weight: i + 1, infer: () => o }));
    const permuted = [engines[2], engines[0], engines[1]];
    const state = [rand() * 4 - 2, rand() * 4 - 2];
    const result = swarmStep({ engines, input: { value: rand() }, seen: [0, 0.5, 1], state, baseline: [0, 0], branch: 'feat/mcp-bridge-silos' });
    const stable = unifyEngines(engines, {}).decision === unifyEngines(permuted, {}).decision;
    const weightsSum = Object.values(unifyEngines(engines, {}).weights).reduce((a, b) => a + b, 0);
    if (typeof result.decision === 'string' && stable && result.driftAfter < result.driftBefore
      && Math.abs(weightsSum - 1) < 1e-12 && verifyReceipt(result)
      && validateTrial({ trial, result, stable, weightsSum }) === true) passed++;
  }
  return { trials: 100, passed, gate: passed === 100 };
}
