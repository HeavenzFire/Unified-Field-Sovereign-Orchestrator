// Unified Field MCP manifest: validator + default-deny authorize. Math only.
import { readFileSync } from 'node:fs';
import { SILOS, hash, canonical } from './mcp-bridge-silos.mjs';

export const loadJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
export const manifest = loadJson(new URL('../mcp/manifest.json', import.meta.url));
export const permissions = loadJson(new URL('../mcp/permissions.json', import.meta.url));
export const manifestHash = hash(canonical(manifest));
export const permissionsHash = hash(canonical(permissions));

export function validateManifest(m = manifest, p = permissions) {
  const errors = [];
  const expected = SILOS.flatMap((s) => s.abilities.map((a) => `${s.id}.${a}`));
  const names = m.tools.map((t) => t.name);
  if (new Set(names).size !== names.length) errors.push('duplicate tool');
  for (const e of expected) if (!names.includes(e)) errors.push(`missing tool ${e}`);
  for (const n of names) if (!expected.includes(n)) errors.push(`unknown tool ${n}`);
  for (const t of m.tools) {
    if (t.name !== `${t.silo}.${t.ability}`) errors.push(`name mismatch ${t.name}`);
    if (!Number.isFinite(t.quota) || t.quota <= 0) errors.push(`bad quota ${t.name}`);
  }
  if (m.routing?.via !== 'mcp-bridge' || m.routing?.bridgeOnly !== true) errors.push('bridge-only routing required');
  if (p.default !== 'deny') errors.push('default must be deny');
  for (const [role, tools] of Object.entries(p.roles)) {
    for (const t of tools) if (!names.includes(t)) errors.push(`${role} references unknown tool ${t}`);
  }
  return { ok: errors.length === 0, errors, tools: names.length };
}

// Default deny. safety.veto precedence: vetoed=true denies any allow.
// Math checks: via=mcp-bridge, drift/chi finite >=0, Sigma weights = 1.
export function authorize(role, tool, args = {}, { vetoed = false } = {}) {
  const deny = (reason) => ({ allow: false, reason });
  if (vetoed) return deny('safety.veto');
  if (!manifest.tools.some((t) => t.name === tool)) return deny('unknown tool');
  if (!permissions.roles[role]?.includes(tool)) return deny('default deny');
  if (args.via !== 'mcp-bridge') return deny('bridge only');
  for (const k of ['drift', 'chi']) {
    if (args[k] !== undefined && !(Number.isFinite(args[k]) && args[k] >= 0)) return deny(`bad ${k}`);
  }
  if (args.weights !== undefined) {
    const sum = args.weights.reduce((a, b) => a + b, 0);
    if (!args.weights.every((w) => Number.isFinite(w) && w >= 0) || Math.abs(sum - 1) > 1e-9) return deny('Sigma weights != 1');
  }
  if (args.chi !== undefined && args.chi > 3) return { allow: false, reason: 'ESCALATE unseen', escalate: true };
  return { allow: true, reason: 'ok' };
}
