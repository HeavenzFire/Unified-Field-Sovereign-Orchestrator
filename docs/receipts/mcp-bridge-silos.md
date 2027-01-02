# Receipts: silos -> swarm -> ecosystem (compound)

Branch: `feat/mcp-bridge-silos` (branch != main; CI refuses main).
Receipt: `receipt = h(hash(R \\ h))` — SHA-256 twice over canonical JSON of the record without its receipt field. Records chain via `prevReceipt`, so Sigma receipts compound: tampering with any earlier record breaks every later receipt.

## Layers

1. Psi_UF silos (`src/mcp-bridge-silos.mjs`, 28 tests): 9 domain silos + 1 outlier MCP bridge; silos communicate only via bridge; chi outlier |x-mean|/sd; Delta drift RMS, minimized by shrinking to baseline; Sigma(all AI) max consensus; abilities -> next.
2. Psi_swarm (`src/swarm.mjs`, 12 tests): Sigma(inference engines) -> 1 (weights normalized to sum 1, one decision); chi_unseen novelty vs seen distribution; 100gate = 100 seeded trials, opens only at 100/100; abilities -> impossible? No: unregistered abilities refused with nearest + escalation, never faked.
3. Psi_ecosystem (`src/ecosystem.mjs`, 10 tests): all 10 silos as 1 field; continuous build/refine until drift -> 0 (epsilon); coherence 1/(1+Delta); quota lawful (hard budget, capped exponential backoff, no evasion); ecosystem 100gate; receipt chain.

chi_outlier -> seed: current implementation exposes outlier flags only; automatic refinement-round seeding is planned, not implemented.

## Verification

CI (`.github/workflows/mcp-bridge-silos.yml`) runs `node --test test/*.test.mjs` across all test files, then runs both seeded 100gates, validates the manifest and paired dataset, seals JSONL, and prints one r4 receipt. The receipt records the actual tested branch and `GITHUB_SHA`. Its JSONL anchor is retained separately by the sealing process; deriving an anchor from an untrusted file does not authenticate that file. CI logs identify the run and commit; they are not a hardware-backed signature.

## Next abilities

- mcp-wire-protocol (real MCP server transport)
- persistent-audit-log
- async-abilities
- unseen-escalation wiring into ecosystemStep
