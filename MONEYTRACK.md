# MoneyTrack — follow the war money with public receipts

Mission (Zach, voice 2026-12-21): track where the money put on war actually
goes, and compare it against the humanitarian, education, and medical-care
spending it crowds out. **Public data only.** No intrusion, no non-public
systems, no secrets. Every number in this module carries its source, its
retrieval date, and its URL — a record without provenance is refused in code
(`assertRecordProvenance`), and snapshots are hash-chained into the Legion
evidence ledger so they cannot be quietly edited after the fact.

Code: `src/moneytrack.mjs` (zero-dependency USAspending.gov API v2 client,
injectable `fetch` for tests). Tests: `test/moneytrack.test.mjs` (mocked
fixtures, no live network). Live snapshot:
`data/usaspending-snapshot-fy2025-20261221.json`, retrieved
2026-12-21T10:06:25Z from https://api.usaspending.gov (no key required).

Run a fresh snapshot any time:

```sh
node src/moneytrack.mjs snapshot 2025 25   # fiscal year, top-N recipients
```

## The live snapshot (FY2025, retrieved 2026-12-21)

Agency totals, budgetary-resources basis (obligated / outlayed):

| Agency | Code | Obligated | Outlayed |
|---|---|---:|---:|
| Department of Defense | 097 | $1,451.32B | $1,342.21B |
| Dept. of Health & Human Services | 075 | $2,794.35B | $2,722.17B |
| Department of Education | 091 | $179.69B | $187.97B |
| USAID | 072 | $15.84B | $21.69B |
| CDC (HHS sub-agency, award obligations*) | 075/CDC | $9.87B | — |

\* CDC comes from the `agency/075/sub_agency/` endpoint: award-transaction
obligations, a different basis from the budgetary-resources totals above.
Ratios using it mix bases and are labeled that way wherever shown.

War-vs-comparator ratios on obligated amounts (same snapshot):

- **DoD : USAID = 91.6 : 1** — for every $1 obligated to foreign aid, $91.60
  was obligated to defense. Redirecting just 1% of DoD obligations
  ($14.5B) would nearly equal USAID's entire year (0.92×).
- **DoD : Education = 8.08 : 1**
- **DoD : CDC ≈ 147 : 1** (mixed basis, see above)
- **DoD : HHS = 0.52 : 1** — honest counterweight: HHS is *bigger* than DoD,
  because Medicare/Medicaid run through it. Medical care in aggregate is not
  small; **public health (CDC), foreign aid (USAID), and education are the
  small lines next to defense.** Any honest framing has to say both.

Top DoD recipients FY2025 (obligated, parent-name rollup of the top-25
sample, $164.5B sampled): Lockheed Martin $53.11B, Electric Boat
(General Dynamics submarine arm) $21.37B, Boeing $15.33B, Raytheon $14.51B,
Huntington Ingalls $8.96B, AmerisourceBergen Drug $7.44B, RTX $7.28B,
Humana Government Business $6.51B. Within that top sample, the top 5 hold
68.9% (HHI 1507 on the sample — concentration over the sample only, not the
whole DoD universe; the code reports coverage explicitly).

## Where the money verifiably goes

1. **Contractors take roughly half or more.** In FY2024 DoD obligated
   $445B on contracts — more than all other federal agencies combined
   ($310B) — and five companies (Lockheed Martin, RTX, Boeing, Northrop
   Grumman, General Dynamics) received 30% of it
   ([CRS Defense Primer](https://www.congress.gov/crs_external_products/IF/PDF/IF10600/IF10600.19.pdf)).
   In FY2023, DoD reported about $431B, 71% of total defense spending,
   going to contracts
   ([House Oversight hearing record](https://oversight.house.gov/release/sessions-opens-hearing-on-the-department-of-defenses-fraud-risk-management/)).
2. **Operations, people, and weapons.** The rest is the standard
   appropriation titles: operation & maintenance (fuel, bases, training,
   contractor logistics), military personnel (pay, housing, health care —
   note Humana and AmerisourceBergen in the top recipients: military health
   care is itself a contractor river), procurement (ships, aircraft,
   missiles), research & development, and construction.
3. **Cost overruns are documented, program by program.** GAO's 2025 Weapon
   Systems Annual Assessment covers 106 of the costliest programs, nearly
   $2.4T in planned investment; cost estimates for 30 continuing major
   programs rose $49.3B in a single year, with the Sentinel ICBM alone
   accounting for over $36B (73%) of the increase, and average time to
   initial capability stretching to almost 12 years
   ([GAO-25-107569](https://www.gao.gov/products/gao-25-107569)).
4. **Confirmed fraud is a floor, not a total.** DoD reported about
   **$10.8B in confirmed fraud FY2017–FY2024**, mostly dollars recovered;
   GAO: "The full extent of fraud affecting DOD is not known but is
   potentially significant," and in 2025 GAO expanded DoD's high-risk
   designation to include fraud risk management itself
   ([GAO-25-108191](https://www.gao.gov/assets/gao-25-108191-highlights.pdf)).
5. **Unaccounted property and unverifiable books.** DoD is about half of
   federal discretionary spending and ~82% of reported federal physical
   assets, yet as of FY2024 remained "the only major federal agency that
   has never achieved an unmodified ('clean') audit opinion"
   ([GAO-25-107427](https://www.gao.gov/assets/890/888639.pdf)). Full-scope
   audits began FY2018; every one since has ended in a disclaimer of
   opinion — auditors could not obtain sufficient evidence to form an
   opinion at all — through the ninth straight failure reported in
   November 2026
   ([Reuters](https://www.reuters.com/business/aerospace-defense/pentagon-fails-ninth-straight-audit-despite-progress-organizing-finances-2026-11-16/)).
   GAO has flagged DoD financial management as high-risk since 1995.
   Congress now requires a clean opinion by **December 31, 2028**.

### The honest distinction

**A failed audit is proof the books cannot be verified. It is not, by
itself, proof of a specific theft.** "Misappropriated" has to be earned
case by case: confirmed fraud ($10.8B floor, above), cost growth
($49.3B in one year on 30 programs), improper payments, unaccounted
inventory, and contract terms that pay for failure are each documented
separately. Conflating them into one giant stolen number makes the claim
easy to dismiss; keeping them separate, sourced, and dated makes it
undeniable. That discipline is the whole point of this module.

## How to track it yourself (all public)

- **USAspending.gov API** — this module's source. Agency totals,
  recipient rankings, award search. Endpoint list:
  https://api.usaspending.gov/docs/endpoints . Note: DoD contract data is
  published on a **90-day delay** for national security.
- **FPDS** (Federal Procurement Data System) — contract-action level
  detail behind USAspending: who signed, what vehicle, competition or
  sole-source.
- **SAM.gov** — entity registrations, exclusions, top-100 contractor
  reports (the CRS table above is built from these).
- **GAO** — bid-protest decisions, Weapon Systems Annual Assessment,
  high-risk list, audit remediation reports. Every claim in this file
  traces to a GAO or CRS document or a dated API pull.
- **DoD Inspector General** — audit reports, fraud investigations,
  material-weakness lists (17 scope-limiting weaknesses per GAO's 2025
  testimony).
- **FOIA / Texas PIA requests** — the same records discipline Zach already
  runs at state level, aimed at federal contract files, IG working
  papers (where releasable), and agency correspondence. Log every request
  and response in the evidence ledger with dates; non-responses are
  evidence too.
- **Lobbying and campaign-finance disclosures** — connect contract
  concentration to political spending, with the same provenance rules.

## Future scenarios (illustrative model, not a forecast)

`redirectScenarios()` in `src/moneytrack.mjs` models redirecting a fixed
fraction of a stated annual defense amount to education/health/debt.
**Assumptions, stated plainly:** constant fraction every year, no growth
unless specified, no economic or political response, no transition costs,
no change in security outcomes. It is arithmetic for scale, not a
prediction. Using a round $1.00T annual defense base:

| Redirect | Per year | 10 years | 25 years |
|---:|---:|---:|---:|
| 10% | $100B | $1.00T | $2.50T |
| 25% | $250B | $2.50T | $6.25T |
| 50% | $500B | $5.00T | $12.50T |

Scale check against the snapshot: 10% of defense ($100B/yr) is ~6.3×
USAID's FY2025 obligations, ~10× CDC's award obligations, and ~56% of the
entire Department of Education's obligated year — every year. If the
redirect instead paid down debt at an assumed 3.5% interest rate, the
snapshot's model (on the $1.45T obligated base) estimates a further
~$229B of avoided interest over 10 years at the 10% fraction. Change the
assumptions and the numbers move; the code returns its assumptions with
every result so nobody has to take them on faith.

Status quo is also a scenario, and it is the expensive one: ~$1T/yr
defense plus ~$970B/yr interest on past borrowing (FY2025), with debt
held by the public projected by CBO to rise from ~100% to ~120% of GDP
by 2036. Life over profit is, among other things, an accounting identity:
every war dollar borrowed is a humanitarian dollar taxed later, with
interest.

## Limits

- **Bases differ.** Budgetary-resources obligations ($1.45T DoD FY2025)
  include multi-year money and exceed the ~$0.9–1.0T annual appropriation;
  award-transaction sums ($502B DoD FY2025 obligations across 4.52M
  transactions) exclude personnel and much else. Never compare across
  bases without labeling — the code labels, and so must we.
- **Parent rollup is by name**, not ultimate parent; "LOCKHEED MARTIN
  CORPORATION" and "LOCKHEED MARTIN CORP" are separate rows until a human
  merges them. UEIs are preserved on every record for exactly this.
- **Classified spending** is visible only in aggregate; USAspending
  cannot show what is not published, and the 90-day DoD delay means the
  freshest quarter is always missing.
- **Obligated ≠ spent ≠ delivered.** Deobligations, terminations, and
  cost growth after award all move the real number; track outlays and
  GAO program assessments alongside.
- A snapshot is a dated pull, not ground truth forever. Re-run it, diff
  it, ledger-chain it. That is the workflow this module exists to make
  routine.
