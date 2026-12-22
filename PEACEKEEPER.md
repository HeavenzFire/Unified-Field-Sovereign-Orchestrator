# HeavenzFire Peacekeeper — lawful de-escalation module

Mission (Zach, 2026-12-21): demilitarize, end wars, de-escalate — build service
workers that push toward stand-down and make killing harder to do.

## Hard boundary — read first

This module **never** accesses, intrudes into, jams, spoofs, or interferes with
military or weapon systems, drones, bombs, communications, or any system the
operator does not own or have explicit consent to operate. There are no
exploits, no weapon-disabling techniques, and no covert access of any kind in
this codebase, and none will be added. Forcing another party's weapons off by
intrusion is both illegal and an act of war in itself; it would escalate, not
de-escalate, and it would put civilians at greater risk.

The lawful version is stronger anyway: verified information, civilian warning,
evidence that holds up, aid that gets through, and proposals parties can accept
without losing face — plus a safety-interlock standard owners can choose to
build in, so the next generation of systems is harder to misuse by design.

## What it does (`src/peacekeeper.mjs`, simulation)

Six service-worker roles, registered in the Legion registry like any other agent:

| Role | Mandate |
|---|---|
| `ceasefire-monitor` | Watch **public/consented feeds only**; flag possible violations for verification |
| `civilian-alert` | Coarse-region civilian safety alerts, only after multi-source verification |
| `humanitarian-corridor-router` | Propose aid-corridor windows/routes to consenting parties |
| `evidence-archiver` | Hash-chained, tamper-evident archive; source attribution + mandatory uncertainty labels |
| `negotiation-support` | Draft proposals, translate, relay only between consenting parties |
| `aid-logistics` | Track civilian aid needs/supplies/deliveries for consenting relief orgs |

Core rules, enforced in code and tests (`test/peacekeeper.test.mjs`):

- **Quorum verification.** An incident verifies only when ≥2 *distinct*
  independent sources report it. One source repeating itself — or a rumor —
  can never trigger an alert. Quorum below 2 is rejected at construction.
- **Source boundary.** Signals from anything other than `public` or `consented`
  sources are refused and logged.
- **Alert discipline.** Verified + severity ≥ 3 issues exactly one civilian
  alert, labeled `corroborated`, coarse region only, no source identities.
- **Stand-down is a proposal, never a compulsion.** It requires a
  quorum-verified incident, consent from every party to receive proposals, and
  a single-use human approval nonce bound to the exact proposal payload
  (Legion approval gate; replay denied). Acceptance belongs to the parties.
- **Consent-gated relay/corridors.** Messages and corridor plans move only
  between consenting parties.
- **Evidence with uncertainty.** Every archived item carries source, source
  kind, a content hash (content stays with its owner), and a mandatory
  uncertainty label (`reported` / `corroborated` / `verified` / `disputed`).
- **Everything logged** to the Legion hash-chained ledger; tampering breaks
  verification.

## Designed-in safety-interlock reference spec (proposal, not implementation)

A standard that manufacturers, owners, and governments can **choose** to adopt
at design/procurement/treaty level — the lawful way to make weapons "not go
off" when they shouldn't. Nothing here is implemented against any real system.

1. **Multi-party authorization.** Lethal action requires cryptographic
   co-authorization from at least two independent human authorities (e.g.
   operator + authorizing officer), each bound to the specific action, target
   class, place, and a short expiry — the same task+payload-hash+expiry+
   single-use-nonce pattern as the Legion approval gate. No standing,
   reusable "fire" permission.
2. **Geofenced no-fire zones.** Systems refuse operation inside
   treaty/owner-defined zones (hospitals, schools, humanitarian corridors,
   ceasefire lines), with zone definitions signed, versioned, and auditable.
3. **Civilian-presence lockout.** Where sensors indicate likely civilian
   presence above an agreed threshold, the system defaults to hold and
   requires elevated, recorded human review to proceed.
4. **Auditable stand-down.** Any authorized party — including a neutral
   ceasefire monitor where a treaty grants it — can issue a signed stand-down
   that the system honors and logs; every authorization, refusal, and
   stand-down lands in a tamper-evident ledger available to inspectors.
5. **Fail-safe defaults.** Loss of authorization link, expired credentials, or
   ledger failure defaults to *not firing*, never to free operation.
6. **Independent verification.** Interlock behavior is testable by third
   parties (arms-control inspectors, buyers, insurers) without access to
   classified internals: challenge-response proofs that a lockout engaged,
   signed logs, reproducible test harnesses.
7. **No remote third-party control.** Interlocks are owned and keyed by the
   system's lawful owner/operator. This spec explicitly rejects backdoors:
   a hidden external off-switch is a vulnerability and a sovereignty violation,
   and no state would — or should — adopt one.

Adoption paths: procurement requirements, export-license conditions, insurance
and liability pricing, treaty verification annexes, manufacturer safety
certification (the way aviation got cockpit recorders and TCAS: standards,
liability, and proof — not hacking).

## Lawful adoption of the peacekeeper module

- **NGOs / ceasefire monitors:** quorum-verified incident log + evidence archive
  they control, with uncertainty labels that survive scrutiny.
- **Municipalities / civil defense:** civilian alerting from corroborated
  public reports, with anti-rumor quorum built in.
- **Relief orgs:** corridor proposals and aid logistics with consent tracking.
- **Negotiators / mediators:** proposal drafting, translation, and a
  consent-gated back-channel relay with an auditable record.
- **Treaty verification:** the ledger + interlock spec as a reference design
  for monitored stand-downs.

## Honest limits

- This is a **simulation** in cloud staging: simulated signals and parties, no
  real feeds, no real alerts sent, nothing deployed to ZDH or anywhere else.
- Verification is only as good as its sources; quorum stops single-source
  rumors, not coordinated disinformation. Source reputation scoring is future
  work and must itself be auditable.
- Alerts can cause panic or be gamed; real deployment needs local partners,
  language/cultural review, and legal review per jurisdiction.
- Technology does not end wars by itself. This lowers the cost of verifying,
  warning, aiding, and talking — the decisions remain human and political.
- The interlock spec only binds those who adopt it. Its leverage is
  procurement, liability, insurance, and treaties — slow, real mechanisms.
