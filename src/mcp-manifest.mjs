import { readFileSync } from 'node:fs';
import { SILOS, hash, canonical } from './mcp-bridge-silos.mjs';
export const loadJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
const freezeDeep = (v) => { if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.values(v).forEach(freezeDeep); Object.freeze(v); } return v; };
export const manifest = freezeDeep(loadJson(new URL('../mcp/manifest.json', import.meta.url)));
export const permissions = freezeDeep(loadJson(new URL('../mcp/permissions.json', import.meta.url)));
export const manifestHash = hash(canonical(manifest));
export const permissionsHash = hash(canonical(permissions));
const quotaUse = new Map();
const writes = new Set(['memory.store','tools.invoke','action.execute','learning.adapt','learning.distill']);
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export function validateManifest(m = manifest, p = permissions) {
 const errors = [];
 if (!record(m) || !Array.isArray(m.tools)) return { ok:false, errors:['manifest.tools must be an array'], tools:0 };
 if (!record(p) || !record(p.roles)) return { ok:false, errors:['permissions.roles must be an object'], tools:m.tools.length };
 const expected = SILOS.flatMap(s => s.abilities.map(a => s.id + '.' + a));
 const names = m.tools.filter(record).map(t => t.name);
 if (names.length !== m.tools.length) errors.push('tool entries must be objects');
 if (new Set(names).size !== names.length) errors.push('duplicate tool');
 for (const e of expected) if (!names.includes(e)) errors.push('missing tool ' + e);
 for (const n of names) if (typeof n !== 'string' || !expected.includes(n)) errors.push('unknown tool ' + n);
 for (const t of m.tools) { if (!record(t)) continue; if (t.name !== t.silo + '.' + t.ability) errors.push('name mismatch ' + t.name); if (!Number.isSafeInteger(t.quota) || t.quota <= 0) errors.push('bad quota ' + t.name); }
 if (m.routing?.via !== 'mcp-bridge' || m.routing?.bridgeOnly !== true) errors.push('bridge-only routing required');
 if (p.default !== 'deny') errors.push('default must be deny');
 for (const [role, tools] of Object.entries(p.roles)) { if (!Array.isArray(tools)) { errors.push(role + ' tools must be an array'); continue; } for (const t of tools) if (!names.includes(t)) errors.push(role + ' references unknown tool ' + t); }
 if (!Array.isArray(p.branchGuard?.writeBranchesNot)) errors.push('branchGuard.writeBranchesNot must be an array');
 return { ok:errors.length === 0, errors, tools:names.length };
}
// Bridge provenance, branch, veto and chi are trusted adapter context, never caller tool arguments.
export function authorize(role, tool, args = {}, context = {}) {
 const deny = (reason, extra = {}) => ({ allow:false, reason, ...extra });
 if (!record(args) || !record(context)) return deny('malformed authorization input');
 if (context.vetoed === true) return deny('safety.veto');
 if (!manifest.tools.some(t => t.name === tool)) return deny('unknown tool');
 if (!Object.hasOwn(permissions.roles, role) || !permissions.roles[role].includes(tool)) return deny('default deny');
 if (context.via !== 'mcp-bridge') return deny('bridge only');
 if (writes.has(tool)) { if (typeof context.branch !== 'string' || !context.branch.trim()) return deny('branch context required'); if (permissions.branchGuard.writeBranchesNot.includes(context.branch) || context.branch.startsWith('refs/heads/main')) return deny('protected branch'); }
 if (args.drift !== undefined && !(Number.isFinite(args.drift) && args.drift >= 0)) return deny('bad drift');
 if (args.weights !== undefined) { if (!Array.isArray(args.weights) || args.weights.some(w => !Number.isFinite(w) || w < 0)) return deny('bad weights'); const scale = Math.max(1, ...args.weights); const sum = args.weights.reduce((a,w) => a + w / scale, 0); if (Math.abs(sum - 1 / scale) > 1e-9) return deny('Sigma weights != 1'); }
 if (context.chi !== undefined && !(Number.isFinite(context.chi) && context.chi >= 0)) return deny('bad chi');
 if (context.chi > 3) return deny('ESCALATE unseen', { escalate:true });
 const quota = manifest.tools.find(t => t.name === tool).quota, used = quotaUse.get(tool) || 0;
 if (used >= quota) return deny('tool quota exhausted', { quota, used });
 quotaUse.set(tool, used + 1); return { allow:true, reason:'ok', quota, used:used + 1 };
}
export function resetAuthorizationQuotasForTests() { quotaUse.clear(); }
