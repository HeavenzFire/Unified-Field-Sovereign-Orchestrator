# Dual-provider, dual-account browser continuity

## Runtime topology

One logical browser slot is shared by ownMCP and TinyFish. ownMCP is the default provider. TinyFish calls require explicit opt-in and two separately authorized MCP session handles. The two TinyFish accounts are aliases only; no credentials or tokens are stored in this repository.

## Account assignment

For session key s, account index is:

\[i(s)=\operatorname{uint32}(\operatorname{SHA256}(s)[0:8]) \bmod 2\]

The selected account is sticky for the lifetime of the router. An unavailable selected account returns ABSTAIN; it does not silently change identity or fail over to the other account.

## One-tab invariant

Let A(t) be the number of in-flight browse calls at time t. The invariant is:

\[\forall t,\quad A(t)\in\{0,1\}\]

A call arriving while A(t)=1 is rejected with BROWSE_BUSY. Fetches within a provider route are sequential. This is an application-level concurrency invariant, not proof that a remote provider's internal browser UI exposes exactly one physical tab.

## Continuity and receipts

For receipt r_k, let H be SHA-256 over JSON serialization of the receipt body without its receipt field:

\[r_k.receipt=H(r_k\setminus\{receipt\})\]
\[r_k.prevReceipt=r_{k-1}.receipt,\quad r_0.prevReceipt=\varnothing\]

For a chain of n receipts, chainValid is true iff every receipt hash verifies and every predecessor pointer equals the preceding receipt hash. completionRate = completed/n for n>0, otherwise 1. continuity = 1 iff the chain is valid and every receipt completed; otherwise 0. Empty history is neutral (1), not evidence of completed work.

## Live activation gates

- ownMCP: requires a reachable local MCP bridge and successful real search/fetch calls.
- TinyFish: requires explicit owner opt-in and TinyFish OAuth authorization.
- Account A and Account B: each requires a separate independently authorized TinyFish OAuth MCP session. A single account session cannot be represented as two accounts.
- Muse: independent verifier must return an independently supported ternary verdict. Test doubles only prove interface behavior, not live verification.

CI tests deterministic math and failure paths with injected fake handles. They do not claim live TinyFish authentication, live two-account identity, paid provider execution, or independent live Muse verification.
