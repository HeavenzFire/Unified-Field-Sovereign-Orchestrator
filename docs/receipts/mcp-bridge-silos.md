# Receipts: silos -> swarm -> ecosystem (compound)

Branch: `feat/mcp-bridge-silos` (branch != main; CI refuses main).
Receipt: `receipt = h(hash(R \\ h))` — SHA-256 twice over canonical JSON of the record without its receipt field. Records chain via `prevReceipt`, so Sigma receipts compound: tampering with any earlier record breaks every later receipt.

## Layers

1. Psi_UF silos (`src/mcp-bridge-silos.mjs`, 28 tests): 9 domain silos + 1 outlier MCP bridge; silos communicate only via bridge; chi outlier |x-mean|/sd; Delta drift RMS, minimized by shrinking to baseline; Sigma(all AI) max consensus; abilities -> next.
2. Psi_swarm (`src/swarm.mjs`, 12 tests): Sigma(inference engines) -> 1 (weights normalized to sum 1, one decision); chi_unseen novelty vs seen distribution; 100gate = 100 seeded trials, opens only at 100/100; abilities -> impossible? No: unregistered abilities refused with nearest + escalation, never faked.
3. Psi_ecosystem (`src/ecosystem.mjs`, 10 tests): all 10 silos as 1 field; continuous build/refine until drift -> 0 (epsilon); coherence 1/(1+Delta); quota lawful (hard budget, capped exponential backoff, no evasion); ecosystem 100gate; receipt chain.

chi_outlier -> seed: outliers seed the next refinement round (flagged, escalated, never silently absorbed).

## Verification

CI (`.github/workflows/mcp-bridge-silos.yml`) runs 28+12+10 tests, both 100gates, drift->0 convergence, and prints the compound receipt chain r1 -> r2 -> r3. The printed hashes in the CI log are the authoritative receipts for that commit.

## Next abilities

- mcp-wire-protocol (real MCP server transport)
- persistent-audit-log
- async-abilities
- unseen-escalation wiring into ecosystemStep
