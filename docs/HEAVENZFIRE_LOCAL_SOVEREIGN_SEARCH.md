# HeavenzFire Local Sovereign Search MCP

Status: implemented local-only lexical retrieval service. It is not a web search engine, hosted search replacement, vector database, or external-source crawler.

## Capabilities
- Explicit owner-selected absolute data directory; no implicit data path.
- Content-addressed text objects using SHA-256 and a local JSON metadata index.
- Deterministic BM25 lexical ranking with provenance-preserving source URLs.
- MCP stdio tools: ingest_text, search_documents, get_document, list_documents, verify_store.
- Append-only JSONL receipts chained by SHA-256; startup rejects a corrupt chain.
- Content hashes are rechecked during search and retrieval.
- No network access, API keys, billing, external fetch, telemetry, or package dependencies.
- Duplicate content is deduplicated. The initial corpus is bounded to 2,000 documents and 64 MiB total; each document is capped at 512 KiB. There is intentionally no delete tool in this first version.
- Search holds only per-document term-frequency metadata in memory, then rereads the top results for snippets; it does not retain the full corpus in RAM.

## Run
Use Node.js 20 or newer. Choose a local absolute path outside the repository.
Windows example: C:\Users\<you>\AppData\Local\HeavenzFire\search
Linux example: /var/lib/heavenzfire/search

Start: node src/sovereign-search-mcp.mjs --data-dir <absolute-path>

The MCP launch descriptor uses providerId heavenzfire-local-search, an absolute Node executable, the absolute server script, and the absolute data directory. The existing stdio bridge launches it with shell disabled. The data directory is not created until the server is explicitly started.

## Search model
Version one uses lexical BM25 over locally ingested text. It preserves title, source URI, content hash, byte count, token count and ingest time. It does not claim semantic/vector retrieval. Search re-hashes every stored object before scoring; this favors integrity over scale. It is suitable for a bounded local corpus, not yet a large-scale index.

## Security boundaries
- Source URLs are provenance labels only; the service never fetches them.
- HTTP(S) source URLs with embedded credentials are rejected.
- Files are stored with restrictive permissions where supported.
- All data stays under the explicit local data directory.
- No arbitrary filesystem path is accepted by MCP tools.
- No delete, execute, cloud fallback or paid service tool is exposed.
