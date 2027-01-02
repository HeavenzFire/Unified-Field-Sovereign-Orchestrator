import { readFileSync } from 'node:fs';

const registryUrl = new URL('../integrations/google/registry.json', import.meta.url);
export const googleRegistry = JSON.parse(readFileSync(registryUrl, 'utf8'));

const APPROVED_COST_CLASSES = new Set([
  'local-open-source',
  'local-device',
  'no-cost-hosted-quota',
]);

export function validateGoogleRegistry(registry = googleRegistry) {
  const errors = [];
  const ids = new Set();
  const adopt = Array.isArray(registry?.adopt) ? registry.adopt : [];
  const replace = Array.isArray(registry?.replace) ? registry.replace : [];

  if (registry?.policy?.capitalBudgetUsd !== 0) errors.push('capital budget must be exactly zero');
  if (registry?.policy?.billingActivationAllowed !== false) errors.push('billing activation must be disabled');
  if (registry?.policy?.paidTrialsAllowed !== false) errors.push('paid trials must be disabled');
  if (!Array.isArray(registry?.adopt)) errors.push('adopt must be an array');
  if (!Array.isArray(registry?.replace)) errors.push('replace must be an array');

  for (const item of [...adopt, ...replace]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push('registry entries must be objects'); continue; }
    if (!item.id || ids.has(item.id)) errors.push('missing or duplicate id: ' + (item.id ?? '<missing>'));
    ids.add(item.id);
  }

  for (const item of adopt) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!APPROVED_COST_CLASSES.has(item.costClass)) errors.push('unrecognized or paid cost class: ' + item.id);
    if (item.requiresBilling !== false) errors.push('billing-required adoption blocked: ' + item.id);
    if (!item.license || !item.auth || !item.boundary) errors.push('incomplete adoption metadata: ' + item.id);
    if (!/^https:\/\//.test(item.source ?? '')) errors.push('source must be HTTPS: ' + item.id);
    if (item.costClass === 'no-cost-hosted-quota' && !(typeof item.freeAllowance === 'string' && item.freeAllowance.trim())) errors.push('hosted no-cost service needs quota disclosure: ' + item.id);
  }

  for (const item of replace) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!item.googleDependency || !item.customDirection || !item.priority) {
      errors.push('incomplete replacement blueprint: ' + item.id);
    }
  }

  return { ok: errors.length === 0, errors, adoptCount: adopt.length, replaceCount: replace.length };
}

export function zeroCapitalDecision(item, options = {}) {
  const capitalBudgetUsd = options.capitalBudgetUsd ?? 0;
  const billingEnabled = options.billingEnabled ?? false;
  if (capitalBudgetUsd !== 0) return { allow: false, reason: 'capital budget must remain zero' };
  if (billingEnabled) return { allow: false, reason: 'billing activation is prohibited' };
  if (item?.requiresBilling !== false) return { allow: false, reason: 'billing required or not explicitly ruled out' };
  if (!APPROVED_COST_CLASSES.has(item.costClass)) return { allow: false, reason: 'cost class is not approved' };
  if (!item.source || !item.license || !item.auth) return { allow: false, reason: 'source, license/terms and auth must be declared' };
  if (item.costClass === 'no-cost-hosted-quota' && !(typeof item.freeAllowance === 'string' && item.freeAllowance.trim())) return { allow: false, reason: 'no-cost allowance is not documented' };
  return { allow: true, reason: 'zero-capital policy satisfied' };
}

export function eligibleZeroCapitalItems(registry = googleRegistry) {
  if (!validateGoogleRegistry(registry).ok) return [];
  return registry.adopt.filter((item) => zeroCapitalDecision(item).allow);
}
