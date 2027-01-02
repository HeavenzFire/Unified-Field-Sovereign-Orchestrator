// Receipt JSONL: one sealed record per line, seq + prevReceipt chain.
import { makeReceipt, verifyReceipt, hash } from './mcp-bridge-silos.mjs';
export function sealJsonlWithAnchor(records) {
  let prevReceipt = null;
  const lines = records.map((r, i) => { const sealed = makeReceipt({ ...r, seq: i + 1, prevReceipt }); prevReceipt = sealed.receipt; return JSON.stringify(sealed); });
  return { text: lines.join('\n') + (lines.length ? '\n' : ''), anchor: lines.length ? { head: prevReceipt, length: lines.length } : null };
}
export const sealJsonl = (records) => sealJsonlWithAnchor(records).text;
function verifyStructure(text) {
  if (typeof text !== 'string') return { ok: false, reason: 'text' };
  const lines = text.split(/\r?\n/); if (lines.at(-1) === '') lines.pop(); if (!lines.length) return { ok: false, reason: 'empty' }; if (lines.some(line => !line)) return { ok: false, reason: 'blank-line' };
  let prevReceipt = null;
  for (let i = 0; i < lines.length; i++) {
    let r; try { r = JSON.parse(lines[i]); } catch { return { ok: false, at: i + 1, reason: 'parse' }; }
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, at: i + 1, reason: 'record' };
    if (r.seq !== i + 1) return { ok: false, at: i + 1, reason: 'seq' };
    if (r.prevReceipt !== prevReceipt) return { ok: false, at: i + 1, reason: 'chain' };
    if (!verifyReceipt(r)) return { ok: false, at: i + 1, reason: 'hash' };
    prevReceipt = r.receipt;
  }
  return { ok: true, length: lines.length, head: prevReceipt };
}
// An independently retained anchor is mandatory for authenticity/completeness.
export function verifyJsonl(text, anchor) {
  if (!anchor || typeof anchor !== 'object' || !Number.isSafeInteger(anchor.length) || typeof anchor.head !== 'string') return { ok: false, reason: 'anchor-required' };
  const result = verifyStructure(text); if (!result.ok) return result;
  if (anchor.head !== result.head || anchor.length !== result.length) return { ok: false, reason: 'anchor' };
  return result;
}
// Structural convenience only; deriving this from an untrusted file does not authenticate it.
export const anchorOf = (text) => { const v = verifyStructure(text); return v.ok ? { head: v.head, length: v.length } : null; };
export function generatePairs(n = 100) {
  const labels = ['entailed', 'contradicted', 'neutral'];
  return Array.from({ length: n }, (_, i) => {
    const a = i % 9 + 1, b = i % 5 + 1, kind = i % 5, inference = labels[i % 3];
    let operation, answer;
    if (kind === 0) { operation = 'divide'; answer = a / 2; }
    else if (kind === 1) { operation = 'add'; answer = a + b; }
    else if (kind === 2) { operation = 'coherence'; answer = Number((1 / (1 + b)).toFixed(6)); }
    else if (kind === 3) { operation = 'chi'; answer = a * b; }
    else { operation = 'quota'; answer = Math.max(0, 100 - a * b); }
    const proseResult = inference === 'entailed' ? answer : inference === 'contradicted' ? answer + 1 : null;
    const math = `${operation}:${a}:${b}=${answer}`;
    const prose = inference === 'neutral' ? `The observation concerns ${a} and ${b}, without stating the calculated result.` : `The reported result is ${proseResult}.`;
    return { id: `pair-${i + 1}`, operation, a, b, math, prose, answer, proseResult, inference };
  });
}
function calculate(p) {
  switch (p.operation) { case 'divide': return p.a / 2; case 'add': return p.a + p.b; case 'coherence': return Number((1 / (1 + p.b)).toFixed(6)); case 'chi': return p.a * p.b; case 'quota': return Math.max(0, 100 - p.a * p.b); default: return NaN; }
}
export function validatePairs(pairs) {
  const errors = [], ids = new Set(), balance = {};
  if (!Array.isArray(pairs)) return { ok: false, errors: ['pairs must be an array'], balance, count: 0 };
  for (const p of pairs) {
    if (!p || typeof p !== 'object') { errors.push('invalid pair'); continue; }
    if (typeof p.id !== 'string' || !p.id.trim()) errors.push('missing id');
    if (ids.has(p.id)) errors.push('duplicate id'); ids.add(p.id);
    const expected = calculate(p);
    if (!Number.isFinite(expected) || !Object.is(expected, p.answer)) errors.push(`${p.id} arithmetic mismatch`);
    if (p.math !== `${p.operation}:${p.a}:${p.b}=${expected}`) errors.push(`${p.id} math mismatch`);
    if (p.inference === 'entailed') { if (p.proseResult !== expected || p.prose !== `The reported result is ${expected}.`) errors.push(`${p.id} entailment mismatch`); }
    else if (p.inference === 'contradicted') { if (p.proseResult !== expected + 1 || p.prose !== `The reported result is ${expected + 1}.`) errors.push(`${p.id} contradiction mismatch`); }
    else if (p.inference === 'neutral') { if (p.proseResult !== null || !p.prose.includes('without stating')) errors.push(`${p.id} neutrality mismatch`); }
    else errors.push(`${p.id} invalid inference label`);
    balance[p.inference] = (balance[p.inference] ?? 0) + 1;
  }
  return { ok: errors.length === 0, errors, balance, count: pairs.length };
}
export const pairsJsonl = (pairs) => pairs.map((p) => JSON.stringify(p)).join('\n') + '\n';
export const datasetHash = (pairs) => hash(pairsJsonl(pairs));
