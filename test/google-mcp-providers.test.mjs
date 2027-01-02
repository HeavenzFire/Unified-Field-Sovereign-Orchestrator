import test from "node:test";
import assert from "node:assert/strict";
import {
  listGoogleMcpProviders,
  getGoogleMcpProvider,
  buildGoogleMcpServerConfig,
  buildGoogleMcpServersConfig,
} from "../src/google-mcp-providers.mjs";

test("provider catalog identifies the three Google integration sources", () => {
  const ids = listGoogleMcpProviders().map((provider) => provider.id);
  assert.deepEqual(ids, ["google-mcp-catalog", "firebase-mcp", "mcp-toolbox"]);
});

test("Google MCP repository remains a catalog, not a fabricated universal server", () => {
  const provider = getGoogleMcpProvider("google-mcp-catalog");
  assert.equal(provider.mode, "catalog-only");
  assert.equal(provider.operational, false);
  assert.throws(
    () => buildGoogleMcpServerConfig("google-mcp-catalog"),
    /catalog-only/,
  );
});

test("Firebase MCP uses the documented local stdio command and a pinned version", () => {
  const config = buildGoogleMcpServerConfig("firebase-mcp");
  assert.deepEqual(config, {
    command: "npx",
    args: ["--yes", "firebase-tools@16.0.0", "mcp"],
    transport: "stdio",
  });
});

test("MCP Toolbox requires an explicit tools.yaml path and uses HTTP transport", () => {
  assert.throws(
    () => buildGoogleMcpServerConfig("mcp-toolbox"),
    /toolboxConfigPath is required/,
  );
  const config = buildGoogleMcpServerConfig("mcp-toolbox", {
    toolboxConfigPath: "integrations/google/toolbox/tools.yaml",
  });
  assert.deepEqual(config, {
    command: "npx",
    args: ["--yes", "@toolbox-sdk/server@1.21.0", "--config", "integrations/google/toolbox/tools.yaml"],
    transport: "http",
    endpoint: "http://127.0.0.1:5000/mcp",
  });
});

test("unknown providers fail closed", () => {
  assert.throws(() => buildGoogleMcpServerConfig("not-a-provider"), /unknown Google MCP provider/);
});

test("server config requires an explicit non-empty allowlist", () => {
  assert.throws(() => buildGoogleMcpServersConfig([]), /explicit providerIds/);
  assert.throws(() => buildGoogleMcpServersConfig(null), /explicit providerIds/);
});

test("multi-provider config contains only explicitly selected providers", () => {
  const config = buildGoogleMcpServersConfig(["firebase-mcp", "mcp-toolbox"], {
    "mcp-toolbox": { toolboxConfigPath: "integrations/google/toolbox/tools.yaml" },
  });
  assert.deepEqual(Object.keys(config.mcpServers), ["firebase-mcp", "mcp-toolbox"]);
  assert.equal(Object.hasOwn(config.mcpServers, "google-mcp-catalog"), false);
});

test("no credentials or environment values are emitted in generated config", () => {
  const config = buildGoogleMcpServersConfig(["firebase-mcp"]);
  assert.equal(Object.hasOwn(config.mcpServers["firebase-mcp"], "env"), false);
  assert.doesNotMatch(JSON.stringify(config), /token|password|secret|AIza/i);
});

test("duplicate provider selections are rejected", () => {
  assert.throws(
    () => buildGoogleMcpServersConfig(["firebase-mcp", "firebase-mcp"]),
    /duplicate provider/,
  );
});
