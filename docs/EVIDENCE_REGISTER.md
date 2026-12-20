# Evidence Register

Status: Seed register. Entries are historical reports awaiting source-level reproduction.

## Evidence labels
- Observed: visible in a connected application or repository.
- Reported: an application or prior project record states a result.
- Implemented: source code exists and has been inspected.
- Tested: a test or benchmark was executed and its output retained.
- Reproduced: an independent run repeated the result under documented conditions.
- Proposed: a target, design, or planned capability only.

## Initial entries
| ID | Claim or artifact | Classification | Source / limitations | Next verification |
|---|---|---|---|---|
| EV-001 | AI Studio Sovereign Orchestrator has 26 pending changed files | Observed | GitHub sync panel; file diff not yet inspected | Inspect every changed file and compare with GitHub |
| EV-002 | Continuous R&D workbench and pipeline were added | Reported | AI Studio action history; runtime/source not independently inspected | Export source, inspect harness, run locally |
| EV-003 | Revised benchmark uses 5 warmups, 20 alternating pairs, output equivalence, 95% confidence intervals, and negative controls | Reported | AI Studio conversation output | Inspect implementation and raw run artifacts |
| EV-004 | Direct template serialization reported 54.9% mean and 61.6% median speedup | Reported | One generated receipt; CPU model reported unknown; Linux x64/Node v22.23.5; CI half-width reported 19 percentage points | Reproduce on pinned environment and Windows target |
| EV-005 | 24-slot model registry | Proposed | Architecture explicitly says target slots, not installed models | Inventory installed models and implement capability discovery |
| EV-006 | 16-role orchestration | Reported / partial | Existing design and historical local test summaries; no current end-to-end execution captured here | Run all roles with bounded resources and retain traces |
| EV-007 | AEGIS/Elysium integrity and provenance | Reported / partial | Architecture and prior implementation history | Verify hash/signature semantics, tamper tests, replay and source binding |
| EV-008 | Compression benchmark records | Reported | Historical experiment notes; raw datasets and files not attached here | Recover datasets, codecs, scripts, hashes, and round-trip tests |

## Benchmark reporting requirements
Every performance claim includes:
- Exact source commit and working-tree state.
- Machine model/CPU/GPU, RAM, OS, runtime and dependency versions.
- Workload definition, dataset digest, input size and operation count.
- Warm-up policy, sample count, randomization/interleaving method.
- Raw per-sample timings and outlier policy.
- Mean, median, spread, confidence interval and baseline.
- Output-equivalence or correctness result.
- Negative-control outcomes.
- Reproduction command and exit code.
- Full receipt and artifact hashes.

## Wording policy
Do not use "verified optimization", "quantum speedup", "production ready", "autonomous deployment", or "fully integrated" unless relevant acceptance criteria are satisfied and evidence is linked. Use precise labels such as "benchmark gate passed in reported environment" when independent reproduction is absent.
