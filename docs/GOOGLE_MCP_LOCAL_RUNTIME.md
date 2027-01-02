# Google MCP local stdio runtime

This module is a transport adapter, not a claim that Firebase MCP is installed or connected. It accepts only the explicitly catalogued Firebase MCP stdio provider. The Google MCP repository remains catalog-only because it contains multiple servers/extensions, and MCP Toolbox remains HTTP transport.

## Runtime behavior
- Uses an absolute executable path supplied by the owner.
- Spawns with shell disabled and a minimal OS environment; secret-named environment variables are rejected.
- Performs MCP initialize, initialized notification, tools/list and tools/call over newline-delimited JSON-RPC.
- Caps response line size and request duration, reports process failure, and supports explicit shutdown.
- Does not install packages, invoke npx, authenticate accounts, download code, enable billing, or fall back to hosted providers.

## Usage
Install and review the pinned Firebase CLI package separately, authenticate through the approved local Firebase CLI flow, then supply the absolute path to the reviewed executable. Do not store credentials in this repository. Firebase operations may still call hosted Firebase services; local stdio is not a sovereign data plane.

The client API is createGoogleMcpClient(config, options), then start(), listTools(), callTool(name, arguments), and stop(). The runtime config requires providerId firebase-mcp and an absolute command path.

## Verification
node --test test/google-mcp-runtime.test.mjs starts a real child process fixture and exercises the JSON-RPC lifecycle. This validates the transport adapter, not compatibility with the upstream Firebase MCP release or a real authenticated Google project. Real-provider acceptance remains pending owner-provisioned installation and explicit authorization.

## MCP Toolbox HTTP transport

MCP Toolbox is a separate local HTTP transport, not stdio. The runtime includes createGoogleMcpHttpClient({ providerId: 'mcp-toolbox', endpoint }) with loopback-only URL validation, MCP initialize/session propagation, tools/list and tools/call. It does not launch the Toolbox process, install its package, generate tools.yaml, or supply database credentials. Configure the database source explicitly and use local PostgreSQL first. A real Toolbox acceptance test remains pending until its reviewed package is already installed and an owner-approved tools.yaml exists.
