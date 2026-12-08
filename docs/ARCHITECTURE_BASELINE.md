# Unified Architecture Baseline

Status: Proposed consolidation architecture; not a claim of completed integration.

## Design objective
One local-first, measurable intelligence platform composed of replaceable model backends, bounded agent orchestration, verifiable evidence, secure transport, and user-facing applications.

## Logical layers

### 1. Model fabric
- Registry of installed and externally reachable model adapters.
- Capability metadata: modality, context, quantization, memory requirements, supported operations, health, and measured performance.
- Common inference contract with timeout, cancellation, retries, structured errors, and resource admission.
- Lazy loading and bounded concurrency. Registry capacity is not equivalent to simultaneous runtime capacity.

### 2. Agent fabric
- Dependency-ordered 16-role DAG as an orchestration target.
- Explicit role contracts, input/output schemas, budgets, deadlines, and failure policies.
- Deterministic scheduling where applicable; model outputs remain probabilistic unless constrained and validated.
- Independent verifier and human approval gate for consequential changes.
- Parallelism must be measured against available CPU, RAM, GPU, and backend limits.

### 3. Trust and evidence fabric
- AEGIS: evidence records, validation results, and audit trail.
- Elysium: integrity/state hashes and consistency checks.
- Receipts bind source revision, exact inputs, environment, raw output, validator, and timestamp.
- Hash chains demonstrate tamper evidence after recording; they do not establish that source measurements were truthful.

### 4. Transport fabric
- PeerLink and authenticated peer communication.
- Explicit identity, authorization, replay protection, expiry, and key rotation.
- Tailscale may provide network reachability; application-level authorization remains required.

### 5. Runtime and operations
- Local inference gateway and model servers.
- Persistent state, structured logs, crash recovery, health checks, resource telemetry, and alerting.
- Reproducible Windows-first deployment and offline fallback.
- Every worker and service exposes readiness, liveness, version, and diagnostic context.

### 6. Product surfaces
- Selene/Sophia and digital-world interface.
- Research workbench and benchmark observatory.
- Developer/API surface and operator dashboard.

## Core contracts to standardize
- ModelAdapter: discover, health, capabilities, infer, cancel, unload.
- AgentTask: task ID, role, dependencies, schema, budget, deadline, provenance.
- EvidenceReceipt: revision, input digest, environment, raw measurements, result, validator, digest.
- PeerEnvelope: sender, recipient, message ID, expiry, nonce, payload digest, signature.
- RunRecord: correlation ID, start/end, status, resource use, errors, artifacts.

## Non-negotiable acceptance gates
1. Schema validation at every subsystem boundary.
2. Output-equivalence tests where an optimization claims semantic preservation.
3. Negative controls that must fail.
4. Deterministic replay for deterministic components.
5. Fault injection for timeout, process crash, unavailable backend, and corrupted state.
6. Resource-bound tests on the actual target machine.
7. No automatic source mutation or deployment without explicit policy and approval.
8. Independent reproduction before public performance claims.

## Integration order
1. Inventory and preserve existing code.
2. Establish model adapter and task/evidence schemas.
3. Connect one local backend end-to-end.
4. Connect the orchestrator with bounded concurrency and recovery.
5. Connect AEGIS/Elysium receipts to every run.
6. Connect PeerLink after identity and authorization tests.
7. Integrate dashboards and digital-world interfaces through stable APIs.
8. Add additional models and research modules only after core contracts pass.
