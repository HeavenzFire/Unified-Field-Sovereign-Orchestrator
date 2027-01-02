# Google MCP provider contracts

Status: configuration contracts only. These files do not install packages, start processes, authenticate accounts, contact Google, or prove a live MCP session.

## Providers

| Provider | Contract | Pin | Runtime status |
|---|---|---|---|
| Google MCP | Catalog only; select a concrete server/extension before launch | Source repository | Not launchable as one universal server |
| Firebase MCP | Local stdio via `npx --yes firebase-tools@16.0.0 mcp` | `firebase-tools@16.0.0` | Not installed or launched |
| MCP Toolbox | Local stdio via `npx --yes @toolbox-sdk/server@1.21.0 --config <tools.yaml>` | `@toolbox-sdk/server@1.21.0` | Not installed or launched |

## Safety boundaries

- Provider selection is explicit; there is no default enablement.
- Package versions are pinned. Do not silently replace them with `latest`.
- No command is run by the configuration builder.
- No credentials or environment values are serialized into generated configuration.
- Toolbox requires an explicitly supplied configuration path. Database secrets belong in an external secret manager or process environment, never in this repository.
- Firebase's local MCP process can still call hosted Firebase services using the local CLI identity.
- Google MCP is a collection/catalog of multiple server implementations and Gemini CLI extensions, not one universal local executable.
- A configured command is not an installed process, successful handshake, available tool, authenticated account, or completed task.

## Verification

Run `node --test test/*.test.mjs` from the repository root. The provider tests validate deterministic config generation, explicit selection, pinned package versions, catalog-only behavior, missing Toolbox configuration, duplicate rejection, and absence of serialized credentials.

## Upstream references

- Google MCP catalog: https://github.com/google/mcp
- Firebase MCP server setup: https://firebase.google.com/docs/ai-assistance/mcp-server
- Firebase CLI release: https://github.com/firebase/firebase-tools/releases
- MCP Toolbox package and CLI: https://www.npmjs.com/package/@toolbox-sdk/server
- MCP Toolbox repository and run instructions: https://github.com/googleapis/mcp-toolbox
