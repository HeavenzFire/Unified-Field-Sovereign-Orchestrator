# Lane 4 Deploy Notes — HeavenzFire Legion prototype

QA / benchmark / governor / deploy package. Zero-dependency Node ESM
(Node >= 18; developed on v24). Nothing here is deployed yet — these notes
are the runbook for when ZDH is back. Do not claim "deployed" until the
hash-verify step below passes **on ZDH** and the output is seen.

## Files

| File | Purpose |
|---|---|
| `governor.mjs` | Pure RAM governor: free >1.5GiB → concurrency 2; 700MiB–1.5GiB → 1; 350–700MiB → 1 with heavy deferred; <350MiB → paused (0). No I/O. |
| `bench.mjs` | Classical baseline: sequential vs capability-routed dispatch simulation over N tasks. No quantum claims. `node bench.mjs [N] [workers] [seed]` |
| `deploy-manifest.mjs` | SHA-256 manifest create/verify (library + CLI). |
| `lane4.test.mjs` | `node --test lane4.test.mjs` |
| `DEPLOY-NOTES.md` | This file. |

## 1. Package + hash (source side, before transfer)

From the lane directory, list every file being shipped explicitly —
the manifest is the contract; anything not listed is not part of the deploy.

```sh
cd ~/workspace/heavenzfire-legion/lanes/lane4
node --test lane4.test.mjs            # must be all-pass before packaging
node deploy-manifest.mjs create . governor.mjs bench.mjs deploy-manifest.mjs lane4.test.mjs DEPLOY-NOTES.md > manifest.json
cat manifest.json                      # record manifestSha256 out-of-band
```

Record `manifestSha256` somewhere the transfer itself cannot rewrite
(e.g. paste it in chat / commit it). A manifest that travels with the
files and is never compared to an independent copy proves only internal
consistency, not that these are the intended files.

## 2. Transfer to ZDH (when it is back)

Preconditions: ZDH reachable, Desktop Commander / owned bridge up, owner
present. Transfer the five files **plus** `manifest.json` into a fresh
staging directory on ZDH (never overwrite a live directory in place),
e.g. `C:\Users\rucke\HeavenzFire\legion\lane4-staging\`. Use the existing
owned/approved channel (Desktop Commander file transfer, or tailnet copy
once Tailscale is joined) — no new public file-host upload, no emailing
the package around.

## 3. Hash-verify on ZDH (gate: no pass, no run)

On ZDH, in the staging directory:

```powershell
node --test lane4.test.mjs
node deploy-manifest.mjs verify . manifest.json governor.mjs bench.mjs deploy-manifest.mjs lane4.test.mjs DEPLOY-NOTES.md
echo $LASTEXITCODE   # must be 0; verify prints ok:true
```

Pass criteria, all required:

1. `ok: true`, `missing: []`, `mismatched: []`, `extra: []`.
2. `manifestSha256` inside `manifest.json` equals the value recorded
   out-of-band in step 1 (this is what catches a swapped package).
3. Tests all pass on ZDH's Node version, not just the source machine.

Any mismatch: stop, delete the staging directory, re-transfer. Never
"fix" a hash by regenerating the manifest on the destination — that
destroys the evidence the check exists to provide. Only after a pass,
move staging into its live location (rename swap, keep the previous
version until the new one is proven running).

## 4. Exposure: Tailscale Serve → 127.0.0.1:18803, tailnet-only

The HeavenzFire MCP service binds loopback only (`127.0.0.1:18803`).
Remote reachability, when wanted, is Tailscale Serve in front of that
loopback port — tailnet members only, authenticated by Tailscale
identity, encrypted end to end:

```powershell
# On ZDH, after ZDH has joined the tailnet and the service is verified
# listening on loopback only:
tailscale serve --bg http://127.0.0.1:18803
tailscale serve status        # confirm: tailnet-only, no public URL
```

Hard rules:

- **No port-forwarding** on the router. Ever. 18803 never faces the LAN
  or internet directly; the service stays bound to `127.0.0.1`.
- **No Tailscale Funnel.** Funnel publishes to the public internet;
  Serve (tailnet-only) is the only approved mode. If `tailscale serve
  status` shows a public/funnel endpoint, turn it off immediately:
  `tailscale funnel --https=443 off` / `tailscale serve reset`.
- Restrict with Tailscale ACLs so only the owner's devices/accounts can
  reach ZDH's served port; default-deny for anything else. The MCP
  bearer auth stays on as a second layer — Serve is transport, not a
  replacement for service auth.
- Verify from another tailnet device that the endpoint answers, and
  from off-tailnet (e.g. phone on cellular, Tailscale off) that it does
  not resolve/connect. Both results get reported; one without the other
  is not proof.

## 4b. Legion HTTP API auth (staging, added 2026-12-21)

`src/http-api.mjs` (`createLegionHttpApi`) puts bearer-token auth on the
orchestrator itself, closing the earlier "no auth of its own" gap:

- Token from the `token` option (string, or a function for rotation
  without restart) or `LEGION_API_TOKEN`; minimum 16 chars. No usable
  token = the API refuses to start (fail closed, no unauthenticated
  mode). Comparison is constant-time over SHA-256 digests; the token is
  never logged, echoed, or accepted in the query string.
- Binds `127.0.0.1` by default. Keep it that way: when deployed it sits
  behind Tailscale Serve (tailnet-only) + ACL exactly like §4. Bearer
  auth is a second layer, never a reason to port-forward or Funnel.
- `GET /health` is unauthenticated and returns only `{ok:true}` (no
  counts/names/version). All state routes are `/v1/*` and return 401
  without a valid token — including unknown `/v1/*` paths, so route
  existence can't be probed unauthenticated.
- Approvals cannot be minted over the API (no such route, by design):
  gated tasks still require an out-of-band single-use nonce issued by
  the owner in-process (`legion.approve`). API task submission runs the
  same approval/routing/governor/ledger path as in-process calls.
- Bodies are capped (64KiB default, enforced while streaming):
  malformed JSON 400, wrong content-type 415, oversized 413.

Owner steps at deploy time (not done yet): generate the real token on
ZDH and store it in DPAPI / the OS secret store — never in the repo,
manifest, chat, or a plain env file that ships with the package; wire
the executor to real ZDH services (the API requires an injected
executor and has no simulated default); verify unauthenticated
`/v1/status` returns 401 and `/health` returns only `{ok:true}` both
on-loopback and through Serve, plus the off-tailnet negative check
from §4. Rotation = issue new token, restart/reload, confirm the old
token gets 401.

## 5. Revoke / rollback

In order of escalating cut-off — each step is owner-runnable on ZDH:

1. **Stop exposure, keep service local:**
   `tailscale serve reset` (removes all Serve config). Confirm with
   `tailscale serve status` → no config. Loopback service unaffected.
2. **Cut tailnet access to ZDH:** remove/expire ZDH's device key in the
   Tailscale admin console, or `tailscale logout` on ZDH. ACL: remove
   the grant that allowed reaching 18803.
3. **Rotate service credentials:** issue a new MCP bearer token, revoke
   the old one; unauthenticated request must return 401 before and after.
   Same for the Legion API token (`LEGION_API_TOKEN`): new token in,
   old token must get 401 on `/v1/status`.
4. **Rollback the package:** rename the live lane directory back to the
   previous version kept in step 3; re-run manifest verify on the
   restored copy; re-run `node --test lane4.test.mjs`.
5. **Full stop:** stop the service process; confirm nothing listens on
   18803 (`netstat -ano | findstr 18803` shows no LISTENING). Report the
   observed state, not the intended one.

## Status honesty

As of writing: package built and tested off-ZDH only. ZDH transfer,
on-ZDH hash verify, Tailscale join/Serve, and ACL restriction are all
**not done yet** and stay that way until each step's output is seen.
