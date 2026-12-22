// deploy-manifest.mjs — HeavenzFire Legion Lane 4
// SHA-256 manifest for a deploy package: hash every file before transfer,
// re-hash after transfer, and refuse anything that changed, went missing,
// or showed up unlisted. Zero dependencies (node:crypto/fs/path only).
//
// A manifest is plain JSON:
//   { version:1, algorithm:'sha256', count, totalBytes,
//     entries:[{path, bytes, sha256}...] sorted by path,
//     manifestSha256 }  // hash of the canonical entries list itself,
//                       // so editing an entry breaks the manifest hash too
// Paths are POSIX-style, relative to the package root, sorted — the same
// file set always produces byte-identical manifest JSON (no timestamps).

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MANIFEST_VERSION = 1;

/** SHA-256 hex digest of a string / Buffer / Uint8Array. */
export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function normalizeRelPath(p) {
  const posix = String(p).split(path.sep).join('/').replace(/^\.\//, '');
  if (!posix || posix.startsWith('/') || posix.split('/').includes('..')) {
    throw new TypeError(`path must be relative and stay inside the package root: ${p}`);
  }
  return posix;
}

function canonicalEntries(entries) {
  return [...entries]
    .map((e) => ({ path: normalizeRelPath(e.path), bytes: e.bytes, sha256: e.sha256 }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function assertNoDuplicates(entries) {
  const seen = new Set();
  for (const e of entries) {
    if (seen.has(e.path)) throw new TypeError(`duplicate path in manifest: ${e.path}`);
    seen.add(e.path);
  }
}

function finalize(entries) {
  const sorted = canonicalEntries(entries);
  assertNoDuplicates(sorted);
  const manifestSha256 = sha256Hex(
    sorted.map((e) => `${e.sha256}  ${e.bytes}  ${e.path}`).join('\n'),
  );
  return Object.freeze({
    version: MANIFEST_VERSION,
    algorithm: 'sha256',
    count: sorted.length,
    totalBytes: sorted.reduce((s, e) => s + e.bytes, 0),
    entries: Object.freeze(sorted.map((e) => Object.freeze(e))),
    manifestSha256,
  });
}

/**
 * Build a manifest from in-memory contents (pure, synchronous).
 * @param {Array<{path:string, content:string|Buffer|Uint8Array}>} items
 */
export function buildManifestFromContents(items) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array');
  return finalize(items.map(({ path: p, content }) => {
    const buf = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content);
    return { path: p, bytes: buf.length, sha256: sha256Hex(buf) };
  }));
}

/**
 * Build a manifest by reading files from disk.
 * @param {string[]} filePaths paths relative to `root` (or absolute under it)
 * @param {{root?:string}} [opts] package root, default process.cwd()
 */
export async function buildManifest(filePaths, { root = process.cwd() } = {}) {
  if (!Array.isArray(filePaths)) throw new TypeError('filePaths must be an array');
  const rootAbs = path.resolve(root);
  const items = [];
  for (const fp of filePaths) {
    const abs = path.resolve(rootAbs, fp);
    const rel = path.relative(rootAbs, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new TypeError(`file escapes package root: ${fp}`);
    }
    items.push({ path: rel, content: await readFile(abs) });
  }
  return buildManifestFromContents(items);
}

function checkManifestShape(manifest) {
  if (!manifest || manifest.algorithm !== 'sha256' || !Array.isArray(manifest.entries)) {
    throw new TypeError('not a sha256 deploy manifest');
  }
}

/** True if the manifest's own entries still hash to manifestSha256. */
export function manifestSelfConsistent(manifest) {
  checkManifestShape(manifest);
  try {
    return finalize(manifest.entries).manifestSha256 === manifest.manifestSha256;
  } catch {
    return false;
  }
}

function diffEntries(manifest, actualEntries) {
  const expected = new Map(canonicalEntries(manifest.entries).map((e) => [e.path, e]));
  const actual = new Map(canonicalEntries(actualEntries).map((e) => [e.path, e]));
  const missing = [];
  const mismatched = [];
  const extra = [];
  for (const [p, e] of expected) {
    const a = actual.get(p);
    if (!a) missing.push(p);
    else if (a.sha256 !== e.sha256 || a.bytes !== e.bytes) {
      mismatched.push({ path: p, expectedSha256: e.sha256, actualSha256: a.sha256, expectedBytes: e.bytes, actualBytes: a.bytes });
    }
  }
  for (const p of actual.keys()) if (!expected.has(p)) extra.push(p);
  const selfConsistent = manifestSelfConsistent(manifest);
  return Object.freeze({
    ok: selfConsistent && missing.length === 0 && mismatched.length === 0 && extra.length === 0,
    selfConsistent,
    checked: expected.size,
    missing: Object.freeze(missing.sort()),
    mismatched: Object.freeze(mismatched),
    extra: Object.freeze(extra.sort()),
  });
}

/**
 * Verify in-memory contents against a manifest (pure, synchronous).
 * Any tampered byte, missing file, or unlisted extra file => ok:false.
 */
export function verifyManifestContents(manifest, items) {
  checkManifestShape(manifest);
  const actual = buildManifestFromContents(items);
  return diffEntries(manifest, actual.entries);
}

/**
 * Verify files on disk against a manifest. With no filePaths, checks
 * exactly the paths the manifest lists (missing files are reported, not
 * thrown). Pass filePaths to also catch unlisted extra files.
 */
export async function verifyManifest(manifest, { root = process.cwd(), filePaths } = {}) {
  checkManifestShape(manifest);
  const rootAbs = path.resolve(root);
  const paths = filePaths ?? manifest.entries.map((e) => e.path);
  const items = [];
  const unreadable = [];
  for (const fp of paths) {
    const abs = path.resolve(rootAbs, fp);
    const rel = path.relative(rootAbs, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new TypeError(`file escapes package root: ${fp}`);
    }
    try {
      items.push({ path: rel, content: await readFile(abs) });
    } catch {
      unreadable.push(normalizeRelPath(rel));
    }
  }
  const result = diffEntries(manifest, buildManifestFromContents(items).entries);
  // Unreadable files are missing for deploy purposes; merge + dedupe.
  const missing = [...new Set([...result.missing, ...unreadable])].sort();
  return Object.freeze({
    ...result,
    ok: result.ok && missing.length === 0,
    missing: Object.freeze(missing),
  });
}

// CLI:
//   node deploy-manifest.mjs create <root> <file...>   > manifest.json
//   node deploy-manifest.mjs verify <root> <manifest.json> [file...]
// verify exits 0 only when ok:true, 1 otherwise.
async function main(argv) {
  const [cmd, root, ...rest] = argv;
  if (cmd === 'create' && root && rest.length > 0) {
    console.log(JSON.stringify(await buildManifest(rest, { root }), null, 2));
    return;
  }
  if (cmd === 'verify' && root && rest.length > 0) {
    const [manifestPath, ...filePaths] = rest;
    const manifest = JSON.parse(await readFile(path.resolve(manifestPath), 'utf8'));
    const result = await verifyManifest(manifest, {
      root,
      ...(filePaths.length ? { filePaths } : {}),
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  console.error('usage:\n  node deploy-manifest.mjs create <root> <file...>\n  node deploy-manifest.mjs verify <root> <manifest.json> [file...]');
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
