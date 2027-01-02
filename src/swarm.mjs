// Psi_swarm: many inference engines -> exactly one decision.
import { SILOS, drift, minimizeDrift, makeReceipt, verifyReceipt } from './mcp-bridge-silos.mjs';

export function assertBranch(branch) {
  if (!branch || branch === 'main' || branch === 'refs/heads/main') throw new Error(`refusing branch: ${branch}`);
  return branch;
}

// Sigma(inference engines) -> 1: weights normalized to sum to 1,
// weighted scores summed, one max decision, alphabetical tie-break.
export function unifyEngines(engines, input) {
  if (!Array.isArray(engines) || engines.length === 0) throw new Error('swarm needs at least one engine');
  const ids = new Set();
  let weightSum = 0;
  for (const e of engines) {
    if (!e.id || ids.has(e.id)) throw new Error(`duplicate or missing engine id: ${e.id}`);
    if (!(e.weight > 0) || !Number.isFinite(e.weight)) throw new Error(`bad weight for ${e.id}`);
    ids.add(e.id); weightSum += e.weight;
  }
  const weights = {}; const totals = {};
  for (const e of engines) {
    const w = e.weight / weightSum;
    weights[e.id] = w;
    const { choice, score } = e.infer(input);
    if (typeof choice !== 'string' || !(score >= 0) || !Number.isFinite(score)) throw new Error(`bad inference from ${e.id}`);
    totals[choice] = (totals[choice] ?? 0) + w * score;
  }
  let decision = null;
  for (const choice of Object.keys(totals).sort()) {
    if (decision === null || totals[choice] > totals[decision]) decision = choice;
  }
  return { decision, totals, weights, engines: engines.length };
}

// chi_unseen: novelty of an unseen value vs the seen distribution.
// Flagged, never silently absorbed into the seen set.
export function chiUnseen(value, seen, threshold = 3) {
  if (!Number.isFinite(value) || !Array.isArray(seen) || seen.length === 0 || seen.some((x) => !Number.isFinite(x))) throw new Error('chiUnseen needs a finite value and seen set');
  const mean = seen.reduce((a, b) => a + b, 0) / seen.length;
  const sd = Math.sqrt(seen.reduce((a, b) => a + (b - mean) ** 2, 0) / seen.length);
  const chi = sd === 0 ? (value === mean ? 0 : 1e9) : Math.abs(value - mean) / sd;
  return { value, mean, sd, chi, unseen: chi > threshold };
}

const round = (x) => Number(x.toFixed(12));

// One swarm step: unify -> novelty check -> drift minimized -> receipt.
export function swarmStep({ engines, input, seen, state, baseline, branch }) {
  assertBranch(branch);
  const unified = unifyEngines(engines, input);
  const novelty = chiUnseen(input.value, seen);
  const corrected = minimizeDrift(state, baseline, 0.5);
  return makeReceipt({
    spec: 'Psi_swarm;Sigma(inference engines)->1;chi_unseen;drift(math)->min;100gate;branch!=main',
    branch,
    decision: unified.decision,
    engines: unified.engines,
    unseen: novelty.unseen,
    chi: round(novelty.chi),
    driftBefore: round(drift(state, baseline)),
    driftAfter: round(drift(corrected, baseline)),
  });
}

// abilities -> impossible? No. Abilities are bounded by the registry:
// unregistered abilities are refused, with nearest matches + escalation.
const editDistance = (a, b) => {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return dp[a.length][b.length];
};

export function attemptAbility(ability) {
  for (const silo of SILOS) {
    if (silo.abilities.includes(ability)) return { possible: true, ability, silo: silo.id };
  }
  const nearest = SILOS.flatMap((s) => s.abilities)
    .sort((x, y) => editDistance(ability, x) - editDistance(ability, y) || x.localeCompare(y))
    .slice(0, 3);
  return { possible: false, ability, nearest, escalation: 'human-or-new-silo' };
}

// 100gate: 100 deterministic seeded trials; gate opens only at 100/100.
const mulberry32 = (seed) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export function gate100(seed = 1) {
  const rand = mulberry32(seed);
  let passed = 0;
  for (let trial = 0; trial < 100; trial++) {
    const engines = [1, 2, 3].map((n) => ({
      id: `engine-${n}`, weight: n,
      infer: () => ({ choice: rand() < 0.5 ? 'alpha' : 'beta', score: rand() }),
    }));
    const state = [rand() * 4 - 2, rand() * 4 - 2];
    const result = swarmStep({
      engines, input: { value: rand() }, seen: [0, 0.5, 1],
      state, baseline: [0, 0], branch: 'feat/mcp-bridge-silos',
    });
    const weightsSum = Object.values(unifyEngines(engines, { value: 0 }).weights).reduce((a, b) => a + b, 0);
    if (typeof result.decision === 'string' && result.driftAfter < result.driftBefore
      && Math.abs(weightsSum - 1) < 1e-12 && verifyReceipt(result)) passed++;
  }
  return { trials: 100, passed, gate: passed === 100 };
}
