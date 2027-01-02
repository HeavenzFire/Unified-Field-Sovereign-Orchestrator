# Dual-provider browser contract

- Branch: `feat/browse-dual-provider-20270102` (never main).
- One active browser task/tab; concurrent calls fail closed with `BROWSE_BUSY`.
- ownMCP is the default search/fetch provider. TinyFish is a secondary MCP provider and is disabled unless the caller explicitly opts in.
- TinyFish MCP tools used when enabled: `search` and `fetch_content`. TinyFish MCP usage is billable; no calls are made by tests or default configuration.
- No login, form submission, purchase, async background run, or polling.
- Muse is a mandatory independent verifier. Missing/invalid independent verification yields `ABSTAIN`, never a success-shaped result.
- The capability floor is search + fetch + citations + independent verification + hash receipts. Receipts chain with `prevReceipt` and preserve provider provenance.
- Authentication is configured by the owner through TinyFish OAuth/MCP connection. No credentials are committed or copied into manifests.

## Evidence boundary

Unit tests use fake provider transports. They verify routing, the one-tab lock, opt-in, abstention, and receipt integrity. They do not prove that a live TinyFish account is connected, that a real TinyFish call succeeds, or that provider usage is free.
