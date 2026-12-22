# HeavenzFire Legion — staged code (2026-12-22)

This tree is the tested Legion orchestrator code prepared for the
`Unified-Field-Sovereign-Orchestrator` repository. It is **local staging
only** — nothing has been pushed.

Layout decision: the repository was README + `docs/` only (6 files, no
code, verified 2026-12-21). Legion therefore lands at the repo **root**
(`src/`, `test/`, `demo.mjs`, `package.json`, `deploy/`) so the repo name
matches its contents, while the existing `README.md` and `docs/` are
preserved untouched. The Legion README is included as `LEGION-README.md`
to avoid overwriting the repo's own README; merge the two deliberately
when landing.

- Zero dependencies, Node >= 20. Run: `npm test` (91 tests), `npm run demo`.
- `PEACEKEEPER.md` — lawful peacekeeper module spec (simulation only).
- `MONEYTRACK.md` — public-money tracking module and snapshot notes.
- Authenticated HTTP API is fail-closed: no token, no start. Provision
  `LEGION_API_TOKEN` from a secret store at deploy time; never commit it.
- Simulated executors, single-process stores: this is a tested prototype,
  not a deployed cloud service.
