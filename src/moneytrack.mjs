// HeavenzFire Legion — public money tracking (lawful, public data only).
//
// Mission: track where war money verifiably goes and compare it against
// humanitarian spending, using only public sources (USAspending.gov API v2,
// no key required). No intrusion, no non-public systems, no secrets.
//
// Provenance rule: no record exists without source + retrievedAt + url.
// Every record can be hash-chained into the Legion evidence ledger so a
// snapshot cannot be quietly edited after the fact. See MONEYTRACK.md.
import { createLedger } from "./ledger.mjs";

export const USASPENDING_BASE = "https://api.usaspending.gov/api/v2";
export const MONEYTRACK_SOURCE = "USAspending.gov API v2 (public)";

/** Agencies tracked by default. Codes are USAspending toptier agency codes. */
export const TRACKED_AGENCIES = Object.freeze({
  DOD: Object.freeze({ key: "DOD", code: "097", name: "Department of Defense", kind: "war" }),
  USAID: Object.freeze({ key: "USAID", code: "072", name: "Agency for International Development", kind: "humanitarian" }),
  HHS: Object.freeze({ key: "HHS", code: "075", name: "Department of Health and Human Services", kind: "humanitarian" }),
  EDUCATION: Object.freeze({ key: "EDUCATION", code: "091", name: "Department of Education", kind: "education" }),
  // CDC is an HHS sub-agency; USAspending exposes it via agency/075/sub_agency/
  // (award-transaction obligations basis — see MONEYTRACK.md on basis differences).
  CDC: Object.freeze({ key: "CDC", code: "075", subAgency: "CDC", name: "Centers for Disease Control and Prevention", kind: "medical" }),
});

export class MoneyTrackError extends Error {
  constructor(message, { status = null, url = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "MoneyTrackError";
    this.status = status;
    this.url = url;
  }
}

/** Resolve "DOD" | "097" | {code,name} to a tracked-agency descriptor. */
export function resolveAgency(agency) {
  if (agency && typeof agency === "object" && agency.code && agency.name) return agency;
  const byKey = TRACKED_AGENCIES[String(agency).toUpperCase()];
  if (byKey) return byKey;
  const byCode = Object.values(TRACKED_AGENCIES).find((a) => a.code === String(agency));
  if (byCode) return byCode;
  throw new TypeError(`unknown agency: ${agency} (use DOD/USAID/HHS, a toptier code, or {code,name})`);
}

/** Federal fiscal year FY2025 = 2024-10-01 .. 2025-09-30. */
export function fiscalYearPeriod(fiscalYear) {
  const fy = Number(fiscalYear);
  if (!Number.isInteger(fy) || fy < 2008 || fy > 2100) {
    throw new TypeError(`fiscalYear must be an integer >= 2008, got ${fiscalYear}`);
  }
  return Object.freeze({
    fiscalYear: fy,
    startDate: `${fy - 1}-10-01`,
    endDate: `${fy}-09-30`,
    label: `FY${fy}`,
  });
}

/**
 * Provenance gate. A record without source, retrieval date, and URL is not
 * evidence and is refused everywhere (normalizers, ledger append).
 */
export function assertRecordProvenance(record) {
  if (!record || typeof record !== "object") throw new TypeError("record must be an object");
  for (const field of ["source", "agency", "period", "retrievedAt", "url"]) {
    if (typeof record[field] !== "string" || !record[field]) {
      throw new TypeError(`record missing provenance field: ${field}`);
    }
  }
  if (Number.isNaN(Date.parse(record.retrievedAt))) {
    throw new TypeError(`record retrievedAt is not a date: ${record.retrievedAt}`);
  }
  if (!Number.isFinite(record.amount)) throw new TypeError("record amount must be a finite number");
  return record;
}

function baseRecord({ agency, period, retrievedAt, url }) {
  return {
    source: MONEYTRACK_SOURCE,
    agency: agency.name,
    agencyCode: agency.code,
    agencyKind: agency.kind ?? "other",
    period: period.label,
    retrievedAt,
    url,
  };
}

/** Normalize a spending_by_category/recipient payload into ledger-ready records. */
export function normalizeRecipientResults(payload, { agency, period, retrievedAt, url } = {}) {
  const ag = resolveAgency(agency);
  if (!payload || !Array.isArray(payload.results)) {
    throw new MoneyTrackError("recipient payload missing results array", { url });
  }
  return payload.results.map((r) => {
    if (!r || typeof r.name !== "string" || !Number.isFinite(r.amount)) {
      throw new MoneyTrackError(`malformed recipient row: ${JSON.stringify(r)?.slice(0, 120)}`, { url });
    }
    return assertRecordProvenance({
      ...baseRecord({ agency: ag, period, retrievedAt, url }),
      kind: "recipient_obligations",
      recipient: r.name,
      recipientId: r.recipient_id ?? null,
      uei: r.uei ?? null,
      amount: r.amount,
    });
  });
}

/** Normalize an agency budgetary_resources payload (one fiscal year) into records. */
export function normalizeAgencyTotals(payload, { agency, fiscalYear, retrievedAt, url } = {}) {
  const ag = resolveAgency(agency);
  const period = fiscalYearPeriod(fiscalYear);
  const years = payload?.agency_data_by_year;
  if (!Array.isArray(years)) throw new MoneyTrackError("totals payload missing agency_data_by_year", { url });
  const row = years.find((y) => y.fiscal_year === period.fiscalYear);
  if (!row) throw new MoneyTrackError(`no agency totals for ${period.label}`, { url });
  const fields = [
    ["agency_total_obligated", "total_obligated"],
    ["agency_total_outlayed", "total_outlayed"],
    ["agency_budgetary_resources", "budgetary_resources"],
  ];
  const records = [];
  for (const [field, kind] of fields) {
    if (!Number.isFinite(row[field])) continue; // API returns null for future years
    records.push(assertRecordProvenance({
      ...baseRecord({ agency: ag, period, retrievedAt, url }),
      kind,
      recipient: `${ag.name} (${kind.replaceAll("_", " ")})`,
      amount: row[field],
    }));
  }
  if (!records.length) throw new MoneyTrackError(`agency totals for ${period.label} are all null`, { url });
  return records;
}

/** Normalize an agency sub_agency payload, picking one sub-agency by abbreviation. */
export function normalizeSubAgencyTotals(payload, { agency, fiscalYear, retrievedAt, url } = {}) {
  const ag = resolveAgency(agency);
  if (!ag.subAgency) throw new TypeError(`${ag.name} is not a sub-agency descriptor`);
  const period = fiscalYearPeriod(fiscalYear);
  if (!payload || !Array.isArray(payload.results)) {
    throw new MoneyTrackError("sub_agency payload missing results array", { url });
  }
  const row = payload.results.find((r) => r.abbreviation === ag.subAgency);
  if (!row || !Number.isFinite(row.total_obligations)) {
    throw new MoneyTrackError(`sub-agency ${ag.subAgency} not found for ${period.label}`, { url });
  }
  return [assertRecordProvenance({
    ...baseRecord({ agency: ag, period, retrievedAt, url }),
    kind: "subagency_award_obligations",
    recipient: `${ag.name} (sub-agency award obligations)`,
    amount: row.total_obligations,
    basis: "award transactions (sub_agency endpoint); not budgetary-resources basis",
  })];
}

/**
 * Illustrative redirect scenarios — NOT a forecast.
 * Assumes a fixed fraction of a stated annual war amount is redirected every
 * year, optionally growing at `growthRate`, optionally applied to debt where
 * each redirected dollar also avoids `debtInterestRate` per year thereafter.
 * No behavioral, economic, or political response is modeled.
 */
export function redirectScenarios({
  annualWarAmount,
  fractions = [0.1, 0.25, 0.5],
  years = [10, 25],
  growthRate = 0,
  debtInterestRate = 0,
} = {}) {
  if (!Number.isFinite(annualWarAmount) || annualWarAmount <= 0) {
    throw new TypeError("annualWarAmount must be a positive number");
  }
  for (const f of fractions) {
    if (!Number.isFinite(f) || f <= 0 || f > 1) throw new TypeError(`fraction must be in (0,1], got ${f}`);
  }
  const scenarios = [];
  for (const fraction of fractions) {
    for (const horizon of years) {
      if (!Number.isInteger(horizon) || horizon < 1) throw new TypeError(`years must be positive integers, got ${horizon}`);
      let redirected = 0;
      let interestAvoided = 0;
      let balance = 0; // cumulative redirected principal (debt-paydown framing)
      for (let y = 0; y < horizon; y++) {
        interestAvoided += balance * debtInterestRate;
        const amount = annualWarAmount * fraction * Math.pow(1 + growthRate, y);
        redirected += amount;
        balance += amount;
      }
      scenarios.push({
        fraction, years: horizon,
        annualRedirectYear1: annualWarAmount * fraction,
        cumulativeRedirected: redirected,
        cumulativeInterestAvoided: interestAvoided,
        totalFiscalEffect: redirected + interestAvoided,
      });
    }
  }
  return {
    model: "illustrative, not a forecast",
    assumptions: { annualWarAmount, growthRate, debtInterestRate,
      note: "Constant fraction redirected annually; no economic/political response modeled." },
    scenarios,
  };
}

/** Merge recipient records that share a normalized name (parent-company rollup). */
export function mergeRecipientsByName(records) {
  const byName = new Map();
  for (const r of records) {
    assertRecordProvenance(r);
    const key = r.recipient.trim().toUpperCase().replace(/\s+/g, " ");
    const prev = byName.get(key);
    if (prev) {
      prev.amount += r.amount;
      prev.mergedCount += 1;
      prev.ueis.push(r.uei ?? null);
    } else {
      byName.set(key, { ...r, recipient: key, mergedCount: 1, ueis: [r.uei ?? null] });
    }
  }
  return [...byName.values()].sort((a, b) => b.amount - a.amount);
}

/**
 * Concentration analysis over recipient amounts.
 * HHI: sum of squared shares, reported on 0..1 and the antitrust 0..10000 scale.
 * Note: computed over the records given — if they are only the top N of a
 * larger universe, pass `universeTotal` so shares are honest.
 */
export function concentration(records, { topN = 5, universeTotal = null } = {}) {
  if (!Array.isArray(records) || !records.length) throw new TypeError("records must be a non-empty array");
  const amounts = records.map((r) => {
    const a = typeof r === "number" ? r : r.amount;
    if (!Number.isFinite(a) || a < 0) throw new TypeError(`bad amount in concentration input: ${a}`);
    return a;
  }).sort((a, b) => b - a);
  const sampledTotal = amounts.reduce((s, a) => s + a, 0);
  const total = universeTotal ?? sampledTotal;
  if (!(total > 0)) throw new TypeError("concentration total must be > 0");
  const shares = amounts.map((a) => a / total);
  const hhi = shares.reduce((s, x) => s + x * x, 0);
  const n = Math.min(topN, amounts.length);
  return {
    count: amounts.length,
    sampledTotal,
    universeTotal: total,
    coverage: sampledTotal / total,
    topN: n,
    topNShare: shares.slice(0, n).reduce((s, x) => s + x, 0),
    top1Share: shares[0],
    hhi,
    hhi10000: hhi * 10000,
    effectiveRecipients: hhi > 0 ? 1 / hhi : Infinity,
    shares,
  };
}

function amountOf(value, label) {
  const a = typeof value === "number" ? value
    : Array.isArray(value) ? value.reduce((s, r) => s + r.amount, 0)
    : value?.amount;
  if (!Number.isFinite(a) || a < 0) throw new TypeError(`${label} amount must be a non-negative number`);
  return a;
}

/** War-vs-humanitarian comparison. Accepts amounts, records, or record arrays. */
export function warVsHumanitarian({ war, humanitarian } = {}) {
  const warAmount = amountOf(war, "war");
  const humanitarianAmount = amountOf(humanitarian, "humanitarian");
  if (humanitarianAmount === 0) throw new TypeError("humanitarian amount must be > 0 to form a ratio");
  const combined = warAmount + humanitarianAmount;
  return {
    warAmount,
    humanitarianAmount,
    combined,
    ratio: warAmount / humanitarianAmount, // war dollars per humanitarian dollar
    humanitarianShareOfCombined: humanitarianAmount / combined,
    warShareOfCombined: warAmount / combined,
    // What redirecting 1% / 10% of the war amount would add to humanitarian:
    redirect1PctOfWar: warAmount * 0.01,
    redirect1PctMultipleOfHumanitarian: (warAmount * 0.01) / humanitarianAmount,
  };
}

/** Append records to a Legion hash-chained ledger (provenance enforced). */
export function recordToLedger(ledger, records) {
  if (!ledger || typeof ledger.append !== "function") throw new TypeError("ledger with append() required");
  return records.map((r) => ledger.append({ type: "moneytrack.record", data: assertRecordProvenance(r) }));
}

export function createMoneyTrack({
  fetchImpl = globalThis.fetch,
  baseUrl = USASPENDING_BASE,
  now = () => new Date(),
  ledger = null,
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
  const retrievedAt = () => {
    const t = now();
    return (t instanceof Date ? t : new Date(t)).toISOString();
  };

  async function request(url, { method = "GET", body } = {}) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new MoneyTrackError(`network failure for ${url}: ${err.message}`, { url, cause: err });
    }
    if (!res || typeof res.status !== "number") {
      throw new MoneyTrackError(`malformed response for ${url}`, { url });
    }
    if (res.status < 200 || res.status >= 300) {
      throw new MoneyTrackError(`USAspending HTTP ${res.status} for ${url}`, { status: res.status, url });
    }
    try {
      return await res.json();
    } catch (err) {
      throw new MoneyTrackError(`invalid JSON from ${url}`, { status: res.status, url, cause: err });
    }
  }

  /** Top recipients (by obligated amount) for an agency in a fiscal year. */
  async function topRecipients({ agency = "DOD", fiscalYear, limit = 25 } = {}) {
    const ag = resolveAgency(agency);
    const period = fiscalYearPeriod(fiscalYear);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("limit must be an integer 1..100");
    }
    const url = `${baseUrl}/search/spending_by_category/recipient/`;
    const payload = await request(url, {
      method: "POST",
      body: {
        filters: {
          agencies: [{ type: "awarding", tier: "toptier", name: ag.name }],
          time_period: [{ start_date: period.startDate, end_date: period.endDate }],
        },
        limit,
        page: 1,
      },
    });
    const records = normalizeRecipientResults(payload, { agency: ag, period, retrievedAt: retrievedAt(), url });
    if (ledger) recordToLedger(ledger, records);
    return records;
  }

  /** Agency totals (obligated / outlayed / budgetary resources) for a fiscal year. */
  async function agencyTotals({ agency = "DOD", fiscalYear } = {}) {
    const ag = resolveAgency(agency);
    const period = fiscalYearPeriod(fiscalYear);
    if (ag.subAgency) {
      const url = `${baseUrl}/agency/${ag.code}/sub_agency/?fiscal_year=${period.fiscalYear}&limit=50`;
      const payload = await request(url);
      const records = normalizeSubAgencyTotals(payload, {
        agency: ag, fiscalYear: period.fiscalYear, retrievedAt: retrievedAt(), url,
      });
      if (ledger) recordToLedger(ledger, records);
      return records;
    }
    const url = `${baseUrl}/agency/${ag.code}/budgetary_resources/?fiscal_year=${period.fiscalYear}`;
    const payload = await request(url);
    const records = normalizeAgencyTotals(payload, {
      agency: ag, fiscalYear: period.fiscalYear, retrievedAt: retrievedAt(), url,
    });
    if (ledger) recordToLedger(ledger, records);
    return records;
  }

  /**
   * One dated snapshot: DoD top recipients + DoD/USAID/HHS totals + analysis,
   * hash-chained into a ledger whose head commits to every record.
   */
  async function snapshot({ fiscalYear, limit = 25 } = {}) {
    const period = fiscalYearPeriod(fiscalYear);
    const snapLedger = ledger ?? createLedger();
    const recipients = await topRecipients({ agency: "DOD", fiscalYear: period.fiscalYear, limit });
    const totals = {};
    for (const key of ["DOD", "USAID", "HHS", "EDUCATION", "CDC"]) {
      totals[key] = await agencyTotals({ agency: key, fiscalYear: period.fiscalYear });
    }
    if (!ledger) { // topRecipients/agencyTotals only log when a ledger was injected
      recordToLedger(snapLedger, [...recipients, ...Object.values(totals).flat()]);
    }
    const obligated = (key) => totals[key].find((r) => r.kind === "total_obligated")?.amount;
    const merged = mergeRecipientsByName(recipients);
    return {
      source: MONEYTRACK_SOURCE,
      retrievedAt: retrievedAt(),
      period: period.label,
      fiscalYear: period.fiscalYear,
      dodTopRecipients: recipients,
      dodTopRecipientsMergedByName: merged,
      agencyTotals: totals,
      analysis: {
        dodRecipientConcentrationTopSample: concentration(merged, { topN: 5 }),
        warVsUsaidObligated: warVsHumanitarian({ war: obligated("DOD"), humanitarian: obligated("USAID") }),
        warVsHhsObligated: warVsHumanitarian({ war: obligated("DOD"), humanitarian: obligated("HHS") }),
        warVsEducationObligated: warVsHumanitarian({ war: obligated("DOD"), humanitarian: obligated("EDUCATION") }),
        // CDC figure is award-transaction obligations (sub_agency basis), so this
        // ratio mixes bases and is labeled as such wherever it is shown.
        warVsCdcAwardObligations: warVsHumanitarian({
          war: obligated("DOD"),
          humanitarian: totals.CDC[0].amount,
        }),
        redirectScenariosIllustrative: redirectScenarios({
          annualWarAmount: obligated("DOD"),
          fractions: [0.1, 0.25, 0.5],
          years: [10, 25],
          growthRate: 0,
          debtInterestRate: 0.035,
        }),
      },
      ledger: { entries: snapLedger.entries().length, head: snapLedger.head(), verify: snapLedger.verify() },
      notes: [
        "Recipient amounts are obligated amounts from USAspending transactions; DoD contract data carries a 90-day publication delay.",
        "Agency totals are budgetary-resources-basis obligations/outlays and are not directly comparable to recipient transaction sums; definitions in MONEYTRACK.md.",
        "Concentration is over the top-recipient sample only (coverage < 1 of all DoD obligations).",
      ],
    };
  }

  return { topRecipients, agencyTotals, snapshot, request };
}

// CLI: node src/moneytrack.mjs snapshot [fiscalYear] [limit]
// Writes data/usaspending-snapshot-fy<fy>-<yyyymmdd>.json (public data only).
if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, fyArg, limitArg] = process.argv.slice(2);
  if (cmd !== "snapshot") {
    console.error("usage: node src/moneytrack.mjs snapshot [fiscalYear] [limit]");
    process.exit(2);
  }
  const fiscalYear = fyArg ? Number(fyArg) : new Date().getUTCFullYear() - 1;
  const limit = limitArg ? Number(limitArg) : 25;
  const mt = createMoneyTrack();
  const snap = await mt.snapshot({ fiscalYear, limit });
  const { mkdir, writeFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const day = snap.retrievedAt.slice(0, 10).replaceAll("-", "");
  const file = path.join(root, "data", `usaspending-snapshot-fy${fiscalYear}-${day}.json`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(snap, null, 2) + "\n");
  const r = snap.analysis.warVsUsaidObligated;
  console.log(`snapshot ${file}`);
  console.log(`period=${snap.period} retrievedAt=${snap.retrievedAt} recipients=${snap.dodTopRecipients.length}`);
  console.log(`top1=${snap.dodTopRecipientsMergedByName[0].recipient} $${snap.dodTopRecipientsMergedByName[0].amount.toLocaleString("en-US")}`);
  console.log(`warVsUsaidObligated ratio=${r.ratio.toFixed(2)} war=$${r.warAmount.toLocaleString("en-US")} usaid=$${r.humanitarianAmount.toLocaleString("en-US")}`);
  console.log(`ledger entries=${snap.ledger.entries} head=${snap.ledger.head} verify=${snap.ledger.verify.ok}`);
}
