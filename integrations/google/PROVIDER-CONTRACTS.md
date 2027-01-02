# Google MCP provider contracts

Status: launch contracts only. These files do not install packages, start processes, authenticate accounts, contact Google, or prove a live MCP session.

## Providers

| Provider | Contract | Pin | Runtime status |
|---|---|---|---|
| Google MCP | Catalog only; select a concrete server/extension before launch | Source repository | Not launchable as one universal executable |
| Firebase MCP | Local stdio via `npx --yes firebase-tools@16.0.0 mcp` | `firebase-tools@16.0.0` | Not installed or launched |
| MCP Toolbox | Local HTTP service via `npx --yes @toolbox-sdk/server@1.21.0 --config <tools.yaml>`; MCP endpoint `http://127.0.0.1:5000/mcp` | `@toolbox-sdk/server@1.21.0` | Not installed or launched |

## Safety boundaries

- Provider selection is explicit; there is no default enablement.
- Package versions are pinned. Do not silently replace them with `latest`.
- The launch-contract builder does not execute commands.
- No credentials or environment values are serialized into generated configuration.
- Toolbox requires an explicitly supplied configuration path. Database secrets belong in an external secret manager or process environment, never in this repository.
- Firebase's local MCP process can still call hosted Firebase services using the local CLI identity.
- Google MCP is a collection/catalog of multiple server implementations and Gemini CLI extensions, not one universal local executable.
- Toolbox's documented `--config tools.yaml` invocation exposes a local HTTP MCP endpoint; it is not labeled stdio.
- A configured command is not an installed process, successful handshake, available tool, authenticated account, or completed task.

## Verification

Run `node --test test/*.test.mjs` from the repository root. The provider tests validate deterministic config generation, explicit selection, pinned package versions, catalog-only behavior, missing Toolbox configuration, transport/endpoint selection, duplicate rejection, and absence of serialized credentials.

## Upstream references

- Google MCP catalog: https://github.com/google/mcp
- Firebase MCP server setup: https://firebase.google.com/docs/ai-assistance/mcp-server
- Firebase CLI release: https://github.com/firebase/firebase-tools/releases
- MCP Toolbox package and CLI: https://www.npmjs.com/package/@toolbox-sdk/server
- MCP Toolbox repository and run instructions: https://github.com/googleapis/mcp-toolbox
