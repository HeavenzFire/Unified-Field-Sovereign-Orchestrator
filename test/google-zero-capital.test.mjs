import test from 'node:test';
import assert from 'node:assert/strict';
import {
  googleRegistry,
  validateGoogleRegistry,
  zeroCapitalDecision,
  eligibleZeroCapitalItems,
} from '../src/google-zero-capital.mjs';

test('Google zero-capital registry is structurally valid', () => {
  const result = validateGoogleRegistry();
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.equal(result.adoptCount, 13);
  assert.equal(result.replaceCount, 15);
});

test('all adopted items explicitly prohibit billing requirements', () => {
  for (const item of googleRegistry.adopt) {
    assert.equal(item.requiresBilling, false, item.id);
    assert.equal(zeroCapitalDecision(item).allow, true, item.id);
  }
});

test('billing activation and nonzero capital are always denied', () => {
  const item = googleRegistry.adopt[0];
  assert.deepEqual(zeroCapitalDecision(item, { billingEnabled: true }), {
    allow: false, reason: 'billing activation is prohibited',
  });
  assert.deepEqual(zeroCapitalDecision(item, { capitalBudgetUsd: 0.01 }), {
    allow: false, reason: 'capital budget must remain zero',
  });
});

test('unknown paid or billing-required services fail closed', () => {
  assert.equal(zeroCapitalDecision({
    source: 'https://example.invalid',
    license: 'Hosted terms',
    auth: 'OAuth',
    costClass: 'paid',
    requiresBilling: true,
  }).allow, false);
  assert.equal(zeroCapitalDecision({
    source: 'https://example.invalid',
    license: 'Hosted terms',
    auth: 'OAuth',
    costClass: 'no-cost-hosted-quota',
    requiresBilling: false,
  }).allow, false);
});

test('replacement blueprints remain separate from Google-hosted adoption', () => {
  assert.equal(googleRegistry.replace.some((item) => item.id === 'cloud-database'), true);
  assert.equal(googleRegistry.replace.some((item) => item.id === 'search-grounding'), true);
  assert.equal(googleRegistry.replace.some((item) => item.id === 'maps'), true);
  assert.equal(eligibleZeroCapitalItems().length, 13);
});
