# Google zero-capital adoption and sovereign replacement

Status: Initial machine-readable adoption policy. This is an inventory and policy gate, not proof that any Google service is connected or that an external quota is available to a particular account.

## Capital policy

- Capital budget: USD 0.
- Billing activation: prohibited.
- Paid trials: prohibited.
- Hosted Google services: optional bridges only.
- A hosted service is adoptable only when billing is explicitly not required and the no-cost allowance/limits are documented.
- If a service requires billing, paid-tier enrollment, a credit card, or an undocumented allowance, exclude it and use a custom replacement.
- Credentials are never embedded in source code.

## Adopt without capital

The registry captures three candidate classes:

1. Local open-source software: Google MCP local server collection, Firebase CLI/MCP, MCP Toolbox, Genkit, Chrome DevTools MCP, Flutter and Angular.
2. Local device capabilities: Chrome built-in AI APIs, Android ML Kit GenAI and Gemini Nano on supported hardware.
3. Hosted no-cost allowances: Workspace MCP Standard Tier, BigQuery Sandbox and Firebase Spark, subject to documented quotas and product restrictions.

License metadata was checked against upstream GitHub repository metadata on 2027-01-02: Google MCP Apache-2.0; Firebase Tools MIT; MCP Toolbox and Genkit Apache-2.0; Chrome DevTools MCP and Flutter BSD-3-Clause; Angular MIT. Google MCP explicitly states that the repository is not an officially supported Google product.

## Workspace cost and policy deadlines

Google Workspace release notes describe the no-cost Standard Tier as up to 5,000 requests per day per project per product for applicable MCP services. Some MCP tools consume multiple underlying API requests.

- February 1, 2027: external AI agents accessing Workspace APIs must use Workspace MCP or the Workspace CLI (gwscli) under the announced AI Tools Addendum.
- April 1, 2027: Scaled Tier MCP requests become billable from the first request and the Scaled Tier removes free MCP allowances.
- Keep Workspace integrations on Standard Tier; do not enroll in Scaled Tier under this zero-capital policy.

Verify current service-specific quotas before activation. The 5,000 figure is not a universal guarantee for every Workspace product or tool.

## Sovereign replacements

The registry lists replacement directions for mail, file storage, documents/spreadsheets, calendar, conferencing, analytics, relational/document/vector databases, events, compute, workflows, maps, search, YouTube and mobile notifications/configuration.

Replacement priorities are engineering directions, not claims that those alternatives have already been implemented.

## Security and operational requirements

- Default-deny tool authorization.
- Separate read, write and administrative scopes.
- Explicit user approval for destructive actions and external data transfers.
- No automatic paid fallback, cloud billing activation or silent provider substitution.
- Record provider, operation, data classification, quota result, cost class and outcome in tamper-evident receipts.
- Preserve offline behavior and make cloud providers removable without breaking core services.
- Never treat a local MCP server as proof that its backend service is local.
- Never treat a no-cost tier as proof of zero telemetry, zero data retention or sovereign operation.

## Verification

Run: node --test test/*.test.mjs

The new tests check registry completeness, zero-capital eligibility, billing denial and replacement separation. CI must independently execute the tests before the work is considered verified.

## Implemented sovereign search increment

The cloud-database and search-grounding replacement directions now have a bounded local v1 implementation in docs/HEAVENZFIRE_LOCAL_SOVEREIGN_SEARCH.md: content-addressed local storage, deterministic BM25 retrieval, provenance metadata, MCP stdio tools, and SHA-256 chained receipts. This is a local corpus search foundation, not a web crawler, vector database or full PostgreSQL replacement.
