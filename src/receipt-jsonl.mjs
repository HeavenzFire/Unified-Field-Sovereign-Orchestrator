// Receipt JSONL: one sealed record per line, seq + prevReceipt chain.
// Paired math/prose dataset: quantities actually compute.
import { makeReceipt, verifyReceipt, hash } from './mcp-bridge-silos.mjs';

export function sealJsonl(records) {
  let prevReceipt = null;
  return records.map((r, i) => {
    const sealed = makeReceipt({ ...r, seq: i + 1, prevReceipt });
    prevReceipt = sealed.receipt;
    return JSON.stringify(sealed);
  }).join('\n') + '\n';
}

// Anchored verify: head + length must match the anchor, so truncation,
// edits, reordering, drops and duplicates all fail.
export function verifyJsonl(text, anchor = null) {
  const lines = text.trim().split('\n').filter(Boolean);
  let prevReceipt = null;
  for (let i = 0; i < lines.length; i++) {
    let r;
    try { r = JSON.parse(lines[i]); } catch { return { ok: false, at: i + 1, reason: 'parse' }; }
    if (r.seq !== i + 1) return { ok: false, at: i + 1, reason: 'seq' };
    if (r.prevReceipt !== prevReceipt) return { ok: false, at: i + 1, reason: 'chain' };
    if (!verifyReceipt(r)) return { ok: false, at: i + 1, reason: 'hash' };
    prevReceipt = r.receipt;
  }
  if (anchor && (anchor.head !== prevReceipt || anchor.length !== lines.length)) return { ok: false, reason: 'anchor' };
  return { ok: true, length: lines.length, head: prevReceipt };
}

export const anchorOf = (text) => { const v = verifyJsonl(text); return v.ok ? { head: v.head, length: v.length } : null; };

// 100 real pairs: drift shrink, chi, Sigma weights, coherence, quota.
// answer is computed here, prose renders the same quantities.
export function generatePairs(n = 100) {
  const labels = ['entailed', 'contradicted', 'neutral'];
  return Array.from({ length: n }, (_, i) => {
    const a = (i % 9) + 1; const b = (i % 5) + 1; const kind = i % 5;
    let math; let prose; let answer;
    if (kind === 0) { answer = a / 2; math = `drift ${a} shrunk alpha=0.5 -> ${answer}`; prose = `Halving drift ${a} toward baseline gives drift ${answer}.`; }
    else if (kind === 1) { answer = a + b; math = `Sigma scores ${a}+${b}=${answer}`; prose = `The summed score of ${a} and ${b} is ${answer}.`; }
    else if (kind === 2) { answer = Number((1 / (1 + b)).toFixed(6)); math = `coherence 1/(1+${b})=${answer}`; prose = `Coherence at drift ${b} is ${answer}.`; }
    else if (kind === 3) { answer = a * b; math = `chi numerator |${a*b}-${0}| sd=1 -> ${answer}`; prose = `A value ${answer} from mean 0 with sd 1 has chi ${answer}.`; }
    else { answer = Math.max(0, 100 - a * b); math = `quota 100-${a*b}=${answer} remaining`; prose = `After using ${a*b} of a 100 quota, ${answer} remains.`; }
    return { id: `pair-${i + 1}`, math, prose, answer, inference: labels[i % 3] };
  });
}

export function validatePairs(pairs) {
  const errors = [];
  const ids = new Set(pairs.map((p) => p.id));
  if (ids.size !== pairs.length) errors.push('duplicate id');
  const balance = {};
  for (const p of pairs) {
    balance[p.inference] = (balance[p.inference] ?? 0) + 1;
    if (!Number.isFinite(p.answer)) errors.push(`${p.id} bad answer`);
    if (!p.math.includes(String(p.answer))) errors.push(`${p.id} math lacks answer`);
    if (!p.prose.includes(String(p.answer))) errors.push(`${p.id} prose lacks answer`);
  }
  return { ok: errors.length === 0, errors, balance, count: pairs.length };
}

export const pairsJsonl = (pairs) => pairs.map((p) => JSON.stringify(p)).join('\n') + '\n';
export const datasetHash = (pairs) => hash(pairsJsonl(pairs));
