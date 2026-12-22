import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createMoneyTrack, fiscalYearPeriod, resolveAgency, assertRecordProvenance,
  normalizeRecipientResults, normalizeAgencyTotals, normalizeSubAgencyTotals, mergeRecipientsByName,
  concentration, warVsHumanitarian, redirectScenarios, recordToLedger, MoneyTrackError, TRACKED_AGENCIES,
} from "../src/moneytrack.mjs";
import { createLedger } from "../src/ledger.mjs";

// Fixtures mirror the real USAspending API v2 shapes (amounts are test values,
// no live network in tests).
const RECIPIENT_PAYLOAD = {
  category: "recipient",
  page_metadata: { page: 1, hasNext: true },
  results: [
    { amount: 600, recipient_id: "a-C", name: "ACME ARMS CORP", code: "001", uei: "UEI1" },
    { amount: 300, recipient_id: "b-C", name: "ACME ARMS CORP", code: "002", uei: "UEI2" },
    { amount: 100, recipient_id: "c-C", name: "BETA SYSTEMS INC", code: "003", uei: "UEI3" },
  ],
};
const totalsPayload = (obligated, outlayed) => ({
  toptier_code: "097",
  agency_data_by_year: [
    { fiscal_year: 2026, agency_budgetary_resources: null, agency_total_obligated: null, agency_total_outlayed: null },
    { fiscal_year: 2025, agency_budgetary_resources: obligated * 1.5, agency_total_obligated: obligated, agency_total_outlayed: outlayed },
  ],
});
const FIXED_NOW = () => new Date("2026-12-21T04:03:20Z");

function mockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    for (const [match, handler] of routes) {
      if (url.includes(match)) return handler(url, opts);
    }
    return { status: 404, json: async () => ({ detail: "not found" }) };
  };
  return { fetchImpl, calls };
}
const ok = (payload) => ({ status: 200, json: async () => payload });

test("fiscal year period and agency resolution", () => {
  assert.deepEqual({ ...fiscalYearPeriod(2025) },
    { fiscalYear: 2025, startDate: "2024-10-01", endDate: "2025-09-30", label: "FY2025" });
  assert.throws(() => fiscalYearPeriod(1990), /fiscalYear/);
  assert.equal(resolveAgency("DOD").code, "097");
  assert.equal(resolveAgency("072").name, "Agency for International Development");
  assert.equal(resolveAgency("hhs").code, "075");
  assert.throws(() => resolveAgency("CIA"), /unknown agency/);
  assert.equal(TRACKED_AGENCIES.DOD.kind, "war");
  assert.equal(resolveAgency("EDUCATION").code, "091");
  assert.equal(resolveAgency("091").kind, "education");
  assert.equal(resolveAgency("CDC").subAgency, "CDC");
  assert.equal(resolveAgency("075").key, "HHS"); // toptier code still resolves to HHS, not CDC
});

test("topRecipients normalizes with full provenance and correct request shape", async () => {
  const { fetchImpl, calls } = mockFetch([["spending_by_category/recipient", () => ok(RECIPIENT_PAYLOAD)]]);
  const mt = createMoneyTrack({ fetchImpl, now: FIXED_NOW });
  const records = await mt.topRecipients({ agency: "DOD", fiscalYear: 2025, limit: 3 });
  assert.equal(records.length, 3);
  const r = records[0];
  assert.equal(r.recipient, "ACME ARMS CORP");
  assert.equal(r.amount, 600);
  assert.equal(r.agency, "Department of Defense");
  assert.equal(r.agencyCode, "097");
  assert.equal(r.period, "FY2025");
  assert.equal(r.retrievedAt, "2026-12-21T04:03:20.000Z");
  assert.match(r.source, /USAspending/);
  assert.match(r.url, /api\.usaspending\.gov\/api\/v2\/search\/spending_by_category\/recipient\//);
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.filters.agencies[0].name, "Department of Defense");
  assert.deepEqual(body.filters.time_period[0], { start_date: "2024-10-01", end_date: "2025-09-30" });
  assert.equal(body.limit, 3);
});

test("provenance gate: no record without source + date + url", () => {
  const good = { source: "s", agency: "a", period: "FY2025", retrievedAt: "2026-12-21T00:00:00Z", url: "u", amount: 1 };
  assert.equal(assertRecordProvenance(good), good);
  for (const field of ["source", "agency", "period", "retrievedAt", "url"]) {
    assert.throws(() => assertRecordProvenance({ ...good, [field]: "" }), new RegExp(field));
    const missing = { ...good }; delete missing[field];
    assert.throws(() => assertRecordProvenance(missing), new RegExp(field));
  }
  assert.throws(() => assertRecordProvenance({ ...good, retrievedAt: "not-a-date" }), /retrievedAt/);
  assert.throws(() => assertRecordProvenance({ ...good, amount: NaN }), /amount/);
  const ledger = createLedger();
  assert.throws(() => recordToLedger(ledger, [{ ...good, source: "" }]), /source/);
  assert.equal(ledger.entries().length, 0); // refused record never lands
});

test("agencyTotals picks the requested year and skips null fields", async () => {
  const { fetchImpl, calls } = mockFetch([["agency/072/budgetary_resources", () => ok(totalsPayload(16e9, 22e9))]]);
  const mt = createMoneyTrack({ fetchImpl, now: FIXED_NOW });
  const records = await mt.agencyTotals({ agency: "USAID", fiscalYear: 2025 });
  assert.deepEqual(records.map((r) => r.kind), ["total_obligated", "total_outlayed", "budgetary_resources"]);
  assert.equal(records[0].amount, 16e9);
  assert.equal(records[0].agencyKind, "humanitarian");
  assert.match(calls[0].url, /agency\/072\/budgetary_resources\/\?fiscal_year=2025/);
  await assert.rejects(() => mt.agencyTotals({ agency: "USAID", fiscalYear: 2026 }), MoneyTrackError); // all null
});

test("normalizers reject malformed payloads instead of fabricating records", () => {
  const ctx = { agency: "DOD", period: fiscalYearPeriod(2025), retrievedAt: "2026-12-21T00:00:00Z", url: "u" };
  assert.throws(() => normalizeRecipientResults({}, ctx), MoneyTrackError);
  assert.throws(() => normalizeRecipientResults({ results: [{ name: "X" }] }, ctx), /malformed/);
  assert.throws(() => normalizeAgencyTotals({ agency_data_by_year: [] },
    { agency: "DOD", fiscalYear: 2025, retrievedAt: ctx.retrievedAt, url: "u" }), /no agency totals/);
});

test("concentration math: shares, top-N, HHI, honest universe coverage", () => {
  // 900/100 split after merge -> shares .9/.1, HHI .82
  const records = normalizeRecipientResults(RECIPIENT_PAYLOAD,
    { agency: "DOD", period: fiscalYearPeriod(2025), retrievedAt: "2026-12-21T00:00:00Z", url: "u" });
  const merged = mergeRecipientsByName(records);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].amount, 900);
  assert.equal(merged[0].mergedCount, 2);
  const c = concentration(merged, { topN: 1 });
  assert.equal(c.sampledTotal, 1000);
  assert.equal(c.top1Share, 0.9);
  assert.equal(c.topNShare, 0.9);
  assert.ok(Math.abs(c.hhi - 0.82) < 1e-12);
  assert.equal(c.hhi10000, 8200);
  assert.ok(Math.abs(c.effectiveRecipients - 1 / 0.82) < 1e-9);
  // With a larger universe, shares shrink and coverage is explicit:
  const c2 = concentration(merged, { topN: 2, universeTotal: 10000 });
  assert.equal(c2.coverage, 0.1);
  assert.ok(Math.abs(c2.topNShare - 0.1) < 1e-12);
  assert.throws(() => concentration([]), /non-empty/);
  assert.throws(() => concentration([{ amount: -5 }]), /bad amount/);
});

test("war-vs-humanitarian ratio calculator", () => {
  const r = warVsHumanitarian({ war: 1451e9, humanitarian: 16e9 });
  assert.ok(Math.abs(r.ratio - 90.6875) < 1e-9);
  assert.ok(Math.abs(r.humanitarianShareOfCombined - 16 / 1467) < 1e-12);
  assert.ok(Math.abs(r.redirect1PctMultipleOfHumanitarian - 0.906875) < 1e-9);
  // Accepts records / arrays too:
  const r2 = warVsHumanitarian({ war: [{ amount: 60 }, { amount: 40 }], humanitarian: { amount: 25 } });
  assert.equal(r2.ratio, 4);
  assert.throws(() => warVsHumanitarian({ war: 100, humanitarian: 0 }), /> 0/);
  assert.throws(() => warVsHumanitarian({ war: -1, humanitarian: 1 }), /non-negative/);
});

test("error handling: HTTP error, network failure, invalid JSON", async () => {
  const http = createMoneyTrack({ fetchImpl: async () => ({ status: 503, json: async () => ({}) }), now: FIXED_NOW });
  await assert.rejects(() => http.topRecipients({ fiscalYear: 2025 }),
    (e) => e instanceof MoneyTrackError && e.status === 503);
  const net = createMoneyTrack({ fetchImpl: async () => { throw new Error("socket hangup"); }, now: FIXED_NOW });
  await assert.rejects(() => net.agencyTotals({ agency: "DOD", fiscalYear: 2025 }),
    (e) => e instanceof MoneyTrackError && /network failure/.test(e.message));
  const badJson = createMoneyTrack({
    fetchImpl: async () => ({ status: 200, json: async () => { throw new Error("bad json"); } }),
    now: FIXED_NOW,
  });
  await assert.rejects(() => badJson.topRecipients({ fiscalYear: 2025 }), /invalid JSON/);
});

test("snapshot chains every record into the ledger; tamper breaks verify", async () => {
  const { fetchImpl } = mockFetch([
    ["spending_by_category/recipient", () => ok(RECIPIENT_PAYLOAD)],
    ["agency/097/budgetary_resources", () => ok(totalsPayload(1451e9, 1342e9))],
    ["agency/072/budgetary_resources", () => ok(totalsPayload(16e9, 22e9))],
    ["agency/075/budgetary_resources", () => ok(totalsPayload(1900e9, 1800e9))],
    ["agency/091/budgetary_resources", () => ok(totalsPayload(180e9, 188e9))],
    ["agency/075/sub_agency", () => ok({ results: [
      { abbreviation: "NIH", name: "National Institutes of Health", total_obligations: 41e9 },
      { abbreviation: "CDC", name: "Centers for Disease Control and Prevention", total_obligations: 10e9 },
    ] })],
  ]);
  const mt = createMoneyTrack({ fetchImpl, now: FIXED_NOW });
  const snap = await mt.snapshot({ fiscalYear: 2025, limit: 3 });
  assert.equal(snap.period, "FY2025");
  assert.equal(snap.dodTopRecipients.length, 3);
  assert.ok(Math.abs(snap.analysis.warVsUsaidObligated.ratio - 1451 / 16) < 1e-9);
  assert.ok(Math.abs(snap.analysis.warVsEducationObligated.ratio - 1451 / 180) < 1e-9);
  assert.ok(Math.abs(snap.analysis.warVsCdcAwardObligations.ratio - 1451 / 10) < 1e-9);
  assert.equal(snap.analysis.redirectScenariosIllustrative.scenarios.length, 6);
  assert.equal(snap.ledger.entries, 3 + 13); // 3 recipients + 3 totals x 4 agencies + 1 CDC sub-agency
  assert.equal(snap.ledger.verify.ok, true);
  assert.match(snap.ledger.head, /^[0-9a-f]{64}$/);
  // Same records through an injected ledger, then forge one: verify must fail.
  const ledger = createLedger();
  const mt2 = createMoneyTrack({ fetchImpl, now: FIXED_NOW, ledger });
  await mt2.topRecipients({ agency: "DOD", fiscalYear: 2025, limit: 3 });
  assert.equal(ledger.verify().ok, true);
  const entries = ledger.entries();
  entries[0].data.amount = 1; // quietly shrink a contractor's take
  assert.equal(ledger.verify(entries).ok, false);
});

test("CDC sub-agency totals via HHS sub_agency endpoint, basis labeled", async () => {
  const payload = { results: [
    { abbreviation: "CMS", name: "Centers for Medicare and Medicaid Services", total_obligations: 1876e9 },
    { abbreviation: "CDC", name: "Centers for Disease Control and Prevention", total_obligations: 9.87e9 },
  ] };
  const { fetchImpl, calls } = mockFetch([["agency/075/sub_agency", () => ok(payload)]]);
  const mt = createMoneyTrack({ fetchImpl, now: FIXED_NOW });
  const [cdc] = await mt.agencyTotals({ agency: "CDC", fiscalYear: 2025 });
  assert.equal(cdc.amount, 9.87e9);
  assert.equal(cdc.kind, "subagency_award_obligations");
  assert.equal(cdc.agencyKind, "medical");
  assert.match(cdc.basis, /not budgetary-resources/);
  assert.match(calls[0].url, /agency\/075\/sub_agency\/\?fiscal_year=2025/);
  assert.throws(() => normalizeSubAgencyTotals({ results: [] },
    { agency: "CDC", fiscalYear: 2025, retrievedAt: "2026-12-21T00:00:00Z", url: "u" }), /not found/);
  assert.throws(() => normalizeSubAgencyTotals(payload,
    { agency: "DOD", fiscalYear: 2025, retrievedAt: "2026-12-21T00:00:00Z", url: "u" }), /not a sub-agency/);
});

test("redirect scenarios: illustrative math with stated assumptions", () => {
  const out = redirectScenarios({ annualWarAmount: 1000, fractions: [0.1, 0.5], years: [10, 25] });
  assert.equal(out.model, "illustrative, not a forecast");
  const s = Object.fromEntries(out.scenarios.map((x) => [`${x.fraction}/${x.years}`, x]));
  assert.equal(s["0.1/10"].annualRedirectYear1, 100);
  assert.equal(s["0.1/10"].cumulativeRedirected, 1000);
  assert.equal(s["0.5/25"].cumulativeRedirected, 12500);
  assert.equal(s["0.5/25"].cumulativeInterestAvoided, 0); // no rate assumed by default
  // Growth + debt-interest framing: year2 redirect grows; interest accrues on prior balance.
  const g = redirectScenarios({ annualWarAmount: 1000, fractions: [0.1], years: [2], growthRate: 0.1, debtInterestRate: 0.05 });
  assert.ok(Math.abs(g.scenarios[0].cumulativeRedirected - 210) < 1e-9);
  assert.ok(Math.abs(g.scenarios[0].cumulativeInterestAvoided - 5) < 1e-9); // 100 * 5% in year 2
  assert.throws(() => redirectScenarios({ annualWarAmount: 0 }), /positive/);
  assert.throws(() => redirectScenarios({ annualWarAmount: 100, fractions: [1.5] }), /fraction/);
});
