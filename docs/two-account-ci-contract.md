# Browser two-account CI scope

This branch requires the mcp-bridge-silos workflow to execute both `test/browse-router.test.mjs` and `test/two-account-router.test.mjs`. The integration contract is: TinyFish opt-in is rejected unless exactly two independent account session handles and a session key are supplied; both TinyFish search and fetch_content are routed through the same sticky account; account receipts are embedded by hash in the outer browse receipt; all provider calls share one in-flight task lock.
