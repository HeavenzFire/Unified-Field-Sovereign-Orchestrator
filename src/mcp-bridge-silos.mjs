// Unified Field (Psi_UF): 9 domain silos + 1 outlier MCP bridge silo.
// Silos never talk directly; every message crosses the bridge and is audited.
import { createHash } from 'node:crypto';

const domain = (id, abilities) => Object.freeze({ id, kind: 'domain', outlier: false, abilities: Object.freeze(abilities) });

export const SILOS = Object.freeze([
  domain('identity', ['identify', 'attest']),
  domain('memory', ['recall', 'store']),
  domain('reasoning', ['infer', 'verify']),
  domain('planning', ['plan', 'sequence']),
  domain('tools', ['invoke', 'inspect']),
  domain('perception', ['observe', 'classify']),
  domain('action', ['execute', 'report']),
  domain('safety', ['guard', 'veto']),
  domain('learning', ['adapt', 'distill']),
  Object.freeze({ id: 'mcp-bridge', kind: 'bridge', outlier: true, abilities: Object.freeze(['route', 'audit', 'handoff']) }),
]);

export const PIPELINE = Object.freeze(SILOS.map((s) => s.id));
const byId = new Map(SILOS.map((s) => [s.id, s]));

export function getSilo(id) {
  const silo = byId.get(id);
  if (!silo) throw new Error(`unknown silo: ${id}`);
  return silo;
}

export function createBridge() {
  const audit = [];
  return {
    audit,
    route({ from, to, ability, payload = null, via = 'mcp-bridge' }) {
      if (via !== 'mcp-bridge') throw new Error('silos communicate only via mcp-bridge');
      getSilo(from);
      const target = getSilo(to);
      if (!target.abilities.includes(ability)) throw new Error(`${to} lacks ability: ${ability}`);
      const entry = Object.freeze({ seq: audit.length + 1, from, via, to, ability, payload });
      audit.push(entry);
      return entry;
    },
  };
}

// abilities -> next: abilities offered by the next silo in the pipeline.
export function nextAbilities(id) {
  const i = PIPELINE.indexOf(id);
  if (i === -1) throw new Error(`unknown silo: ${id}`);
  return i + 1 < PIPELINE.length ? [...getSilo(PIPELINE[i + 1]).abilities] : [];
}

const checkVector = (v, name) => {
  if (!Array.isArray(v) || v.length === 0 || v.some((x) => !Number.isFinite(x))) throw new Error(`${name} must be a non-empty finite vector`);
};

// Delta drift: RMS distance from baseline. Math only, no metaphor.
export function drift(vector, baseline) {
  checkVector(vector, 'vector'); checkVector(baseline, 'baseline');
  if (vector.length !== baseline.length) throw new Error('vector/baseline length mismatch');
  return Math.sqrt(vector.reduce((sum, x, i) => sum + (x - baseline[i]) ** 2, 0) / vector.length);
}

// Delta -> min: shrink toward baseline; alpha in [0,1], drift scales by (1-alpha).
export function minimizeDrift(vector, baseline, alpha = 0.5) {
  checkVector(vector, 'vector'); checkVector(baseline, 'baseline');
  if (vector.length !== baseline.length) throw new Error('vector/baseline length mismatch');
  if (!(alpha >= 0 && alpha <= 1)) throw new Error('alpha must be in [0,1]');
  return vector.map((x, i) => x + alpha * (baseline[i] - x));
}

// chi outlier: chi = |x - mean| / sd (population sd); flag chi > threshold.
export function chiOutliers(values, threshold = 2) {
  checkVector(values, 'values');
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  return values.map((value, index) => {
    const chi = sd === 0 ? 0 : Math.abs(value - mean) / sd;
    return { index, value, chi, outlier: chi > threshold };
  });
}

// Sigma(all AI): sum every contributor's scores; consensus = max total.
export function aggregate(contributions) {
  const totals = {};
  for (const scores of contributions) {
    for (const [option, score] of Object.entries(scores)) {
      if (!Number.isFinite(score)) throw new Error(`non-finite score for ${option}`);
      totals[option] = (totals[option] ?? 0) + score;
    }
  }
  return totals;
}

export function consensus(contributions) {
  const totals = aggregate(contributions);
  let best = null;
  for (const option of Object.keys(totals).sort()) {
    if (best === null || totals[option] > totals[best]) best = option;
  }
  return best === null ? null : { option: best, total: totals[best], totals };
}

// Canonical JSON: recursively sorted keys, so hashing is order-independent.
export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

export const hash = (text) => createHash('sha256').update(text).digest('hex');

// receipt = h(hash(R \ h)): double SHA-256 of the record minus its receipt field.
export function makeReceipt(record) {
  const { receipt: _ignored, ...rest } = record;
  return { ...rest, receipt: hash(hash(canonical(rest))) };
}

export function verifyReceipt(record) {
  return typeof record?.receipt === 'string' && makeReceipt(record).receipt === record.receipt;
}
