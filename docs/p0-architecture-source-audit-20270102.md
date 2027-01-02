# P0 Architecture and Dependency Source Audit — 2027-01-02

## Scope and method

Read-only source inspection of the default-branch README/package metadata for the 11 initial core/support repositories, plus selected implementation files. This is a source-level audit, not a local build, runtime test, security assessment, or full dependency graph. No source code was modified.

Repository metadata and branch-name inventory were queried through the connected GitHub integration. The branch listing for HeavenzFire is capped at 100 results in this pass; it is not a complete branch inventory. Default branch names are verified from repository metadata. Exact default-branch HEAD SHAs were not returned by the metadata call and must be fetched separately before any branch-specific implementation.

## Source findings

| Repository | Verified source observation | Engineering interpretation / next action |
|---|---|---|
| HeavenzFire | Default branch `main`; README describes evidence-first historical/remembrance commitments. No `package.json` at repository root. | **INFERRED** primary product/system repo from project structure and prior context. Need inspect actual directory tree and service entrypoints before assigning system-of-record ownership. |
| Unified-Field-Sovereign-Orchestrator | Default branch `main`; root README is an AI Studio starter page. Root package declares Node >=20, zero runtime dependencies, scripts `test: node --test test/*.test.mjs`, `demo`, `bench`, `manifest`. Feature branch contains current MCP/browser work, but default-branch root has no `mcp/manifest.json` at queried path. | The repository's README is materially stale relative to the feature branch architecture. Update docs only after checking branch-specific tree and actual entrypoints. Do not infer main contains feature-branch MCP files. |
| HeavenzFire-Swarm-Engine | README describes a dedicated swarm runtime, Gemini inference admission, durable execution evidence and 16-role Avatar Body. README explicitly says it does not certify the pre-existing 10k runner, UI, federation or registered workers as live inference. Root package has build/lint scripts and `test:research`, but no generic `test` script. Safety gate allows only bounded `emulate_move`; physical actuation denied; voice requires transcript review and explicit user confirmation. | Candidate authoritative execution/inference engine, but production readiness is unproven. P0: establish one canonical CI test command covering all safety, API, inference, WAL, receipt and integration suites; verify real inference separately from registered worker counts. |
| Spirit_Engine | README documents allowlisted snapshot planning, SHA-256 verification, tamper/path traversal checks, S3-compatible upload with bucket versioning, staged restore without overwriting live projects, loopback-only guardian API and CI tests. README explicitly says real bucket and end-to-end restore have not been validated. | Strong candidate recovery subsystem. P0: run tests and perform an authorized isolated local restore test; keep remote bucket use gated until explicit authorization. |
| Quantum-Interplay | README describes Batch 8 as classical CPU simulation, 4x4x4 tight-binding toy lattice; reported 9/9 numerical checks. Explicitly disclaims quantum advantage, physical gyroid material and topological protection. Batch 9 is planned, not complete. License selection pending. | Keep as research/benchmark repository, not a runtime inference dependency. Preserve null/failed results; resolve licensing before reuse or redistribution. |
| NexusHub | Default branch `main`; root README not found. Package identifies a React 18 / react-scripts starter named `synerga`, only `start` script, no test/build/lint scripts declared. | Role remains unknown; currently insufficient evidence for a critical dependency. Classify as candidate UI prototype and inspect source before integration. |
| HeavenzFire-The-Awakening- | README identifies an AI Studio app; local setup requires Node and `GEMINI_API_KEY`. Package uses React 19, Vite, `@google/genai`; scripts dev/build/preview only. | Candidate user-facing app. P0: identify key handling, network destinations, persistence, auth, and add tests; avoid treating API key requirement as a secure integration design. |
| EntangledMultimodalSystem | Root README contains claims about consciousness fields, cosmic frequencies, encryption-breaking and interdimensional warfare, without a reproducible technical specification in the inspected excerpt. | **QUARANTINE FROM PRODUCTION DEPENDENCY GRAPH** pending scientific/engineering substantiation. Treat these claims as unsupported, not as measured capabilities. Inspect code separately before any reuse. |
| own-ai | README describes an upstream own-ai assistant platform, self-hosting, Docker and optional hosted account. Package metadata identifies AGPL-3.0-or-later, Next.js/Prisma and several hosted model provider SDKs (Anthropic, Google, Mistral, OpenAI). | This is an upstream-derived application, not automatically a zero-telemetry or extraction-free component. Audit telemetry, hosted account paths, model SDKs, storage and AGPL obligations before fork adoption. |
| ollama | README is the upstream Ollama product documentation; HeavenzFire fork has only `main` and `feature/heavenzfire-agentic-bodies-v0.1` in returned branch listing. | Treat as an upstream runtime fork. Need fork divergence and diff analysis before modifying or claiming custom runtime behavior. |
| llama.cpp | README describes C/C++ inference runtime; default branch `master`, branch listing only `master`. Python metadata identifies helper scripts and upstream ggml references. | Treat as upstream inference engine/fork. Use as a provider runtime behind the dedicated inference mesh; assess GPU/VRAM and license separately. |

## Confirmed cross-repository risks

1. **Test discoverability gap:** Swarm Engine declares `test:research` but no root `test` script. CI may cover other tests, but a contributor cannot rely on a conventional `npm test` entrypoint.
2. **Documentation drift:** Unified Field Orchestrator default-branch README describes an AI Studio starter, while its feature branch carries the active orchestrator/MCP/browser system.
3. **Scientific-claim contamination:** EntangledMultimodalSystem's inspected README contains claims without testable operational definitions. Keep it out of production acceptance claims until independently substantiated.
4. **Licensing uncertainty:** Quantum-Interplay README says license selection is pending. own-ai declares AGPL-3.0-or-later. Ollama and llama.cpp require upstream license and fork-diff review before packaging.
5. **Hosted-provider coupling:** own-ai package includes multiple hosted model SDKs; self-hosting capability does not by itself prove zero telemetry or absence of external service dependencies.
6. **Recovery claims bounded:** Spirit Engine documents meaningful safety controls but explicitly disclaims real cloud-bucket and end-to-end restore validation.
7. **Hardware constraints:** inference engine selection must be benchmarked on target hardware; no throughput/VRAM claim was established by this source audit.

## Provisional capability ownership map

| Capability | Provisional system of record | Confidence | Required validation |
|---|---|---|---|
| Product/control plane | HeavenzFire | Low / inferred | Tree, service entrypoints, API contracts, tests |
| Orchestration and MCP | Unified-Field-Sovereign-Orchestrator | Medium | Exact branch tree, live MCP integration, contract tests |
| Swarm execution and Gemini admission | HeavenzFire-Swarm-Engine | Medium | Real inference receipts, complete CI, worker isolation |
| Backup and recovery | Spirit_Engine | High for documented scope | Local isolated restore, failure injection |
| Local inference runtime | Ollama and llama.cpp forks | High for upstream capability; low for HeavenzFire-specific changes | Fork diff, local runtime, hardware benchmark |
| User-facing AI Studio app | HeavenzFire-The-Awakening- | Medium | Security review, auth, key handling, tests |
| ownAI app framework | own-ai | High | License, telemetry, hosted provider and storage audit |
| Research experiments | Quantum-Interplay | High for stated toy model | Reproduce reports, independent review, licensing |
| NexusHub | Unknown | Low | Inspect tree and establish purpose |
| EntangledMultimodalSystem | Research / unverified | Low | Formal definitions, reproducible code and independent evidence |

## P0 action plan

1. **Test contract normalization (Swarm Engine):** add a single documented test entrypoint only after enumerating existing test files and workflows; ensure it runs all relevant suites, not only research tests.
2. **Orchestrator documentation and contract map:** inspect the active feature branch tree and map actual entrypoints, manifest, permissions, receipt schema and CI. Keep main untouched.
3. **Recovery verification:** run Spirit Engine's existing CI/test suite and design an isolated restore fixture that proves no overwrite and hash verification.
4. **Inference provider mesh:** compare the HeavenzFire Ollama fork and llama.cpp fork against upstream; avoid duplicated runtime modifications. Route both through one versioned provider contract.
5. **Security and extraction audit:** inspect own-ai and Awakening for outbound destinations, telemetry, secrets, auth, persistence and hosted account requirements.
6. **Research quarantine:** classify claims in EntangledMultimodalSystem and Quantum-Interplay as measured, theoretical, unsupported or planned; no unsupported claim may enter product capability manifests.
7. **Repository tree inventory:** collect exact default branch HEADs, top-level trees, CI workflows, branch protections and current CI per core repository before selecting any code changes.

## Evidence boundaries

- Source files were read from GitHub default branches unless stated otherwise.
- Branch names are not branch HEAD SHAs.
- No local worktree status was inspected.
- No CI was run by this audit.
- No real inference, browser, restore, cloud bucket, account, or provider call was performed.
- No claim of zero egress, zero telemetry, live swarm execution, quantum advantage, or production readiness is made.
