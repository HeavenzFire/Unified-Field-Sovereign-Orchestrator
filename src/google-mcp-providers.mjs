// Zero-capital Google MCP provider launch contracts.
// This module builds launch descriptors only; it never installs, launches,
// authenticates, or contacts a provider.
const PROVIDERS = Object.freeze({
  "google-mcp-catalog": Object.freeze({
    id: "google-mcp-catalog",
    name: "Google MCP open-source server catalog",
    source: "https://github.com/google/mcp",
    license: "Apache-2.0",
    mode: "catalog-only",
    operational: false,
    reason: "The repository aggregates multiple server implementations and Gemini CLI extensions; it is not one universal executable.",
  }),
  "firebase-mcp": Object.freeze({
    id: "firebase-mcp",
    name: "Firebase MCP server",
    source: "https://github.com/firebase/firebase-tools",
    license: "MIT",
    mode: "stdio",
    operational: false,
    package: "firebase-tools@16.0.0",
    command: "npx",
    args: ["--yes", "firebase-tools@16.0.0", "mcp"],
    transport: "stdio",
    authBoundary: "Uses the local Firebase CLI identity when authenticated; project operations may call hosted Firebase services.",
  }),
  "mcp-toolbox": Object.freeze({
    id: "mcp-toolbox",
    name: "MCP Toolbox for Databases",
    source: "https://github.com/googleapis/mcp-toolbox",
    license: "Apache-2.0",
    mode: "http",
    operational: false,
    package: "@toolbox-sdk/server@1.21.0",
    command: "npx",
    argsPrefix: ["--yes", "@toolbox-sdk/server@1.21.0", "--config"],
    transport: "http",
    endpoint: "http://127.0.0.1:5000/mcp",
    authBoundary: "Database access is determined by tools.yaml and its data-source credentials; prefer local PostgreSQL and environment-injected secrets.",
  }),
});

const PACKAGE_SPEC = /^(?:firebase-tools|@toolbox-sdk\/server)@\d+\.\d+\.\d+$/;
const SAFE_COMMANDS = new Set(["npx"]);

export function listGoogleMcpProviders() {
  return Object.values(PROVIDERS).map((provider) => ({
    ...provider,
    args: provider.args && [...provider.args],
    argsPrefix: provider.argsPrefix && [...provider.argsPrefix],
  }));
}

export function getGoogleMcpProvider(providerId) {
  const provider = PROVIDERS[providerId];
  return provider ? {
    ...provider,
    args: provider.args && [...provider.args],
    argsPrefix: provider.argsPrefix && [...provider.argsPrefix],
  } : null;
}

export function buildGoogleMcpServerConfig(providerId, options = {}) {
  const provider = PROVIDERS[providerId];
  if (!provider) throw new Error("unknown Google MCP provider: " + providerId);
  if (provider.mode === "catalog-only" || !provider.command) {
    throw new Error("provider is catalog-only; select a concrete server implementation");
  }
  if (!SAFE_COMMANDS.has(provider.command)) throw new Error("command is not allowlisted");
  if (!PACKAGE_SPEC.test(provider.package ?? "")) throw new Error("provider package must be exactly version-pinned");

  let args;
  if (provider.id === "mcp-toolbox") {
    const configPath = options.toolboxConfigPath;
    if (typeof configPath !== "string" || configPath.trim() === "") {
      throw new Error("toolboxConfigPath is required; no database configuration is generated implicitly");
    }
    args = [...provider.argsPrefix, configPath];
  } else {
    args = [...provider.args];
  }

  return Object.freeze({
    command: provider.command,
    args: Object.freeze(args),
    transport: provider.transport,
    ...(provider.endpoint ? { endpoint: provider.endpoint } : {}),
    // No env values are copied into configuration. Callers may inject secrets
    // through their own secret manager at launch time, never into source files.
  });
}

export function buildGoogleMcpServersConfig(providerIds, options = {}) {
  if (!Array.isArray(providerIds) || providerIds.length === 0) {
    throw new Error("explicit providerIds are required; no provider is enabled by default");
  }
  const mcpServers = {};
  for (const providerId of providerIds) {
    if (Object.hasOwn(mcpServers, providerId)) throw new Error("duplicate provider: " + providerId);
    mcpServers[providerId] = buildGoogleMcpServerConfig(providerId, options[providerId] ?? {});
  }
  return { mcpServers };
}
