// HeavenzFire Legion — peacekeeper de-escalation module (simulation, lawful only).
//
// HARD BOUNDARY: this module never accesses, intrudes into, jams, or interferes
// with military/weapon systems, drones, bombs, or any system the operator does
// not own or have explicit consent to operate. It works only on public or
// consented feeds, alerts civilians, archives attributed evidence, routes aid,
// and relays proposals/messages between consenting parties. See PEACEKEEPER.md.
import { createLedger } from "./ledger.mjs";
import { createApprovalStore, hashPayload } from "./approval.mjs";

/** Peacekeeper service-worker roles, in Legion registry style. */
export const PEACEKEEPER_ROLES = Object.freeze([
  { id: "peacekeeper-ceasefire-monitor", kind: "cloud",
    capabilities: ["ceasefire-monitor"],
    mandate: "Watch public/consented feeds only; flag possible ceasefire violations for quorum verification." },
  { id: "peacekeeper-civilian-alert", kind: "cloud",
    capabilities: ["civilian-alert"],
    mandate: "Issue coarse-region civilian safety alerts only after multi-source verification." },
  { id: "peacekeeper-corridor-router", kind: "cloud",
    capabilities: ["humanitarian-corridor-router"],
    mandate: "Propose humanitarian corridor windows/routes to consenting parties; never directs military movement." },
  { id: "peacekeeper-evidence-archiver", kind: "offline",
    capabilities: ["evidence-archiver"],
    mandate: "Hash-chained, tamper-evident archive of reported violations with source attribution and uncertainty labels." },
  { id: "peacekeeper-negotiation-support", kind: "cloud",
    capabilities: ["negotiation-support"],
    mandate: "Draft de-escalation proposals, translate, relay messages only between consenting parties." },
  { id: "peacekeeper-aid-logistics", kind: "offline",
    capabilities: ["aid-logistics"],
    mandate: "Track civilian aid needs, supplies, and delivery confirmations for consenting relief orgs." },
]);

/** Register the peacekeeper roles on a Legion (registerAgent) or a Registry (register). */
export function registerPeacekeeperAgents(target) {
  const register = target?.registerAgent?.bind(target) ?? target?.register?.bind(target);
  if (!register) throw new TypeError("target must be a Legion or Registry");
  return PEACEKEEPER_ROLES.map((r) =>
    register({ id: r.id, kind: r.kind, capabilities: [...r.capabilities],
               metadata: { mandate: r.mandate, lawfulOnly: true } }));
}

const SOURCE_KINDS = new Set(["public", "consented"]); // anything else is out of bounds
const UNCERTAINTY = new Set(["reported", "corroborated", "verified", "disputed"]);

export function createPeacekeeper({
  now = () => Date.now(),
  quorum = 2,               // distinct independent sources required to verify
  alertSeverity = 3,        // verified incidents at/above this issue a civilian alert
  ledger = createLedger({ now }),
  approvals = createApprovalStore({ now }),
} = {}) {
  if (!(Number.isInteger(quorum) && quorum >= 2)) {
    throw new TypeError("quorum must be an integer >= 2 (a single report can never verify)");
  }
  const incidents = new Map(); // key -> incident
  const alerts = [];
  const log = (type, data) => ledger.append({ type, data });

  const keyOf = (s) => `${s.region}|${s.kind}`;

  /**
   * Ingest one simulated escalation signal from a public/consented source.
   * Returns {status: 'rejected'|'unverified'|'verified'|'alert_issued', ...}.
   * One source — however many times it repeats — can never trigger an alert.
   */
  function reportSignal(signal = {}) {
    const reject = (reason) => {
      log("peacekeeper.signal_rejected", { reason, sourceId: signal.sourceId ?? null });
      return { status: "rejected", reason };
    };
    if (!SOURCE_KINDS.has(signal.sourceKind)) return reject("source_not_public_or_consented");
    if (typeof signal.sourceId !== "string" || !signal.sourceId) return reject("source_id_required");
    if (typeof signal.region !== "string" || !signal.region) return reject("region_required");
    if (typeof signal.kind !== "string" || !signal.kind) return reject("kind_required");
    if (!(signal.severity >= 1 && signal.severity <= 5)) return reject("severity_1_to_5");

    const key = keyOf(signal);
    let inc = incidents.get(key);
    if (!inc) {
      inc = {
        id: `incident-${incidents.size + 1}`, key, region: signal.region, kind: signal.kind,
        severity: signal.severity, sources: new Map(), // sourceId -> first report
        status: "unverified", alertIssued: false, firstSeenAt: now(),
      };
      incidents.set(key, inc);
    }
    const isNewSource = !inc.sources.has(signal.sourceId);
    if (isNewSource) {
      inc.sources.set(signal.sourceId, {
        sourceKind: signal.sourceKind, severity: signal.severity,
        observedAt: signal.observedAt ?? now(),
        descriptionHash: hashPayload(signal.description ?? ""),
      });
    }
    inc.severity = Math.max(inc.severity, signal.severity);
    log("peacekeeper.signal", {
      incident: inc.id, region: inc.region, kind: inc.kind,
      sourceId: signal.sourceId, sourceKind: signal.sourceKind,
      distinctSources: inc.sources.size, newSource: isNewSource,
    });

    if (inc.sources.size < quorum) {
      return { status: "unverified", incidentId: inc.id,
               distinctSources: inc.sources.size, quorum };
    }
    if (inc.status !== "verified") {
      inc.status = "verified";
      log("peacekeeper.verified", { incident: inc.id, distinctSources: inc.sources.size, quorum });
    }
    if (inc.severity >= alertSeverity && !inc.alertIssued) {
      inc.alertIssued = true;
      const alert = {
        id: `alert-${alerts.length + 1}`, incidentId: inc.id, region: inc.region,
        kind: inc.kind, severity: inc.severity, issuedAt: now(),
        uncertainty: "corroborated",
        guidance: "Verified reports of escalation in your area. Follow local authorities and relief-org guidance; avoid the affected area if you can do so safely.",
      };
      alerts.push(alert);
      log("peacekeeper.civilian_alert", { alert: alert.id, incident: inc.id, region: inc.region });
      return { status: "alert_issued", incidentId: inc.id, alert,
               distinctSources: inc.sources.size, quorum };
    }
    return { status: "verified", incidentId: inc.id,
             distinctSources: inc.sources.size, quorum };
  }

  function getIncident(incidentId) {
    for (const inc of incidents.values()) {
      if (inc.id === incidentId) {
        return { id: inc.id, region: inc.region, kind: inc.kind, severity: inc.severity,
                 status: inc.status, alertIssued: inc.alertIssued,
                 distinctSources: inc.sources.size, sources: [...inc.sources.keys()] };
      }
    }
    return null;
  }

  /** Archive attributed evidence. Uncertainty label is mandatory — no silent certainty. */
  function archiveEvidence({ incidentId, sourceId, sourceKind, description, uncertainty } = {}) {
    if (!SOURCE_KINDS.has(sourceKind)) return { status: "rejected", reason: "source_not_public_or_consented" };
    if (!UNCERTAINTY.has(uncertainty)) return { status: "rejected", reason: "uncertainty_label_required" };
    if (!getIncident(incidentId)) return { status: "rejected", reason: "unknown_incident" };
    const entry = log("peacekeeper.evidence", {
      incidentId, sourceId, sourceKind, uncertainty,
      descriptionHash: hashPayload(description ?? ""), // content stays with its owner; hash anchors it
    });
    return { status: "archived", ledgerSeq: entry.seq, hash: entry.hash };
  }

  const proposalPayload = (p) => ({
    incidentId: p.incidentId, terms: p.terms,
    parties: (p.parties ?? []).map((x) => x.id).sort(),
  });

  /** Human approver issues a single-use nonce bound to this exact stand-down proposal. */
  function approveStandDown(proposal, ttlMs = 3_600_000) {
    const a = approvals.issue({
      task_id: `stand-down:${proposal.proposalId}`,
      payload: proposalPayload(proposal), ttlMs,
    });
    log("peacekeeper.stand_down_approved", { proposalId: proposal.proposalId, expires_at: a.expires_at });
    return a; // nonce handed to caller, never logged
  }

  /**
   * Propose a stand-down to simulated parties. Every party must have consented
   * to receive proposals, the incident must be quorum-verified, and a valid
   * single-use approval nonce is required. This sends a proposal — it cannot
   * compel, disable, or interfere with anything.
   */
  function proposeStandDown(proposal = {}) {
    const deny = (reason) => {
      log("peacekeeper.stand_down_denied", { proposalId: proposal.proposalId ?? null, reason });
      return { status: "denied", reason };
    };
    const inc = getIncident(proposal.incidentId);
    if (!inc) return deny("unknown_incident");
    if (inc.status !== "verified") return deny("incident_not_verified");
    if (!Array.isArray(proposal.parties) || proposal.parties.length < 2) return deny("two_parties_required");
    if (proposal.parties.some((p) => p?.consent !== true)) return deny("party_consent_required");
    const verdict = approvals.consume({
      task_id: `stand-down:${proposal.proposalId}`,
      payload: proposalPayload(proposal), nonce: proposal.approvalNonce,
    });
    if (!verdict.ok) return deny(`approval_${verdict.reason}`);
    log("peacekeeper.stand_down_proposed", {
      proposalId: proposal.proposalId, incidentId: proposal.incidentId,
      parties: proposal.parties.map((p) => p.id),
    });
    return { status: "proposed", proposalId: proposal.proposalId,
             parties: proposal.parties.map((p) => p.id),
             note: "Proposal delivered to consenting parties. Acceptance is theirs alone." };
  }

  /** Relay a message only between consenting parties (back-channel support). */
  function relayMessage({ from, to, body } = {}) {
    if (from?.consent !== true || to?.consent !== true) {
      log("peacekeeper.relay_denied", { from: from?.id ?? null, to: to?.id ?? null });
      return { status: "denied", reason: "party_consent_required" };
    }
    log("peacekeeper.relay", { from: from.id, to: to.id, bodyHash: hashPayload(body ?? "") });
    return { status: "relayed", from: from.id, to: to.id };
  }

  /** Propose a humanitarian corridor window to consenting parties. Proposal only. */
  function planCorridor({ corridorId, fromRegion, toRegion, window, parties } = {}) {
    if (!Array.isArray(parties) || parties.some((p) => p?.consent !== true)) {
      log("peacekeeper.corridor_denied", { corridorId: corridorId ?? null });
      return { status: "denied", reason: "party_consent_required" };
    }
    log("peacekeeper.corridor_proposed", { corridorId, fromRegion, toRegion, window });
    return { status: "proposed", corridorId, fromRegion, toRegion, window,
             note: "Civilian aid corridor proposal for consenting parties and relief orgs." };
  }

  return {
    reportSignal, getIncident, archiveEvidence,
    approveStandDown, proposeStandDown, relayMessage, planCorridor,
    alerts: () => alerts.map((a) => ({ ...a })),
    incidents: () => [...incidents.values()].map((i) => getIncident(i.id)),
    ledger, approvals,
    verifyLedger: () => ledger.verify(),
  };
}
