import { test } from "node:test";
import assert from "node:assert/strict";
import { createPeacekeeper, PEACEKEEPER_ROLES, registerPeacekeeperAgents } from "../src/peacekeeper.mjs";
import { createLegion } from "../src/legion.mjs";

const sig = (sourceId, extra = {}) => ({
  sourceId, sourceKind: "public", region: "region-a",
  kind: "shelling-reported", severity: 4, description: "simulated report", ...extra,
});
const parties = [{ id: "party-a", consent: true }, { id: "party-b", consent: true }];

function verifiedPk() {
  const pk = createPeacekeeper();
  pk.reportSignal(sig("ngo-1"));
  const r = pk.reportSignal(sig("press-1", { sourceKind: "consented" }));
  return { pk, incidentId: r.incidentId };
}

test("roles register into the Legion registry", () => {
  const legion = createLegion();
  const recs = registerPeacekeeperAgents(legion);
  assert.equal(recs.length, 6);
  assert.deepEqual(PEACEKEEPER_ROLES.map((r) => r.capabilities[0]), [
    "ceasefire-monitor", "civilian-alert", "humanitarian-corridor-router",
    "evidence-archiver", "negotiation-support", "aid-logistics",
  ]);
  assert.equal(legion.registry.findByCapability("civilian-alert").length, 1);
});

test("quorum required: a single unverified report cannot trigger an alert", () => {
  const pk = createPeacekeeper();
  const r = pk.reportSignal(sig("ngo-1"));
  assert.equal(r.status, "unverified");
  assert.equal(pk.alerts().length, 0);
  assert.throws(() => createPeacekeeper({ quorum: 1 }), /quorum/);
});

test("false/repeated report rejected: same source repeating never verifies; non-consented source refused", () => {
  const pk = createPeacekeeper();
  for (let i = 0; i < 5; i++) assert.equal(pk.reportSignal(sig("rumor-1")).status, "unverified");
  assert.equal(pk.alerts().length, 0);
  const bad = pk.reportSignal(sig("intruder", { sourceKind: "intercepted" }));
  assert.deepEqual([bad.status, bad.reason], ["rejected", "source_not_public_or_consented"]);
  assert.equal(pk.alerts().length, 0);
});

test("alert issued once on verified escalation (distinct sources meet quorum)", () => {
  const { pk } = verifiedPk();
  assert.equal(pk.alerts().length, 1);
  assert.equal(pk.alerts()[0].uncertainty, "corroborated");
  const again = pk.reportSignal(sig("ngo-2"));
  assert.equal(again.status, "verified");
  assert.equal(pk.alerts().length, 1); // no duplicate alert spam
});

test("low-severity verified incident does not alert civilians", () => {
  const pk = createPeacekeeper();
  pk.reportSignal(sig("a", { severity: 1 }));
  const r = pk.reportSignal(sig("b", { severity: 2 }));
  assert.equal(r.status, "verified");
  assert.equal(pk.alerts().length, 0);
});

test("stand-down proposal requires approval nonce; replay and non-consent denied", () => {
  const { pk, incidentId } = verifiedPk();
  const proposal = { proposalId: "p1", incidentId, parties, terms: "72h ceasefire, aid corridor open" };
  let r = pk.proposeStandDown(proposal);
  assert.deepEqual([r.status, r.reason], ["denied", "approval_not_found"]);
  const a = pk.approveStandDown(proposal);
  r = pk.proposeStandDown({ ...proposal, approvalNonce: a.nonce });
  assert.equal(r.status, "proposed");
  r = pk.proposeStandDown({ ...proposal, approvalNonce: a.nonce });
  assert.deepEqual([r.status, r.reason], ["denied", "approval_replay"]);
  const noConsent = { ...proposal, proposalId: "p2",
    parties: [{ id: "party-a", consent: true }, { id: "party-b", consent: false }] };
  const a2 = pk.approveStandDown(noConsent);
  r = pk.proposeStandDown({ ...noConsent, approvalNonce: a2.nonce });
  assert.deepEqual([r.status, r.reason], ["denied", "party_consent_required"]);
});

test("stand-down denied for unverified incident", () => {
  const pk = createPeacekeeper();
  const r0 = pk.reportSignal(sig("only-source"));
  const proposal = { proposalId: "p9", incidentId: r0.incidentId, parties, terms: "stand down" };
  const a = pk.approveStandDown(proposal);
  const r = pk.proposeStandDown({ ...proposal, approvalNonce: a.nonce });
  assert.deepEqual([r.status, r.reason], ["denied", "incident_not_verified"]);
});

test("relay and corridor only between consenting parties; evidence needs uncertainty label", () => {
  const { pk, incidentId } = verifiedPk();
  assert.equal(pk.relayMessage({ from: parties[0], to: parties[1], body: "talks?" }).status, "relayed");
  assert.equal(pk.relayMessage({ from: parties[0], to: { id: "x", consent: false }, body: "hi" }).status, "denied");
  assert.equal(pk.planCorridor({ corridorId: "c1", fromRegion: "region-a", toRegion: "region-b",
    window: "06:00-12:00Z", parties }).status, "proposed");
  assert.equal(pk.archiveEvidence({ incidentId, sourceId: "ngo-1", sourceKind: "public",
    description: "photo set", uncertainty: "reported" }).status, "archived");
  assert.equal(pk.archiveEvidence({ incidentId, sourceId: "ngo-1", sourceKind: "public",
    description: "photo set" }).reason, "uncertainty_label_required");
});

test("everything is logged; hash-chained ledger verifies and detects tamper", () => {
  const { pk, incidentId } = verifiedPk();
  const proposal = { proposalId: "p1", incidentId, parties, terms: "ceasefire" };
  pk.proposeStandDown({ ...proposal, approvalNonce: pk.approveStandDown(proposal).nonce });
  assert.equal(pk.verifyLedger().ok, true);
  const entries = pk.ledger.entries();
  assert.ok(entries.some((e) => e.type === "peacekeeper.civilian_alert"));
  assert.ok(entries.some((e) => e.type === "peacekeeper.stand_down_proposed"));
  entries[1].data = { forged: true };
  assert.equal(pk.ledger.verify(entries).ok, false);
});
