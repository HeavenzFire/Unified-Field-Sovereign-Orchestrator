// Build deploy/manifest.json (SHA-256 per file) for transfer to ZDH.
// Verify on ZDH with: node src/deploy-manifest.mjs verify . deploy/manifest.json
// (see deploy/DEPLOY-NOTES.md — never regenerate the manifest at destination)
import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest } from "../src/deploy-manifest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
async function walk(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === "lanes" || e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.name !== "manifest.json") out.push(p);
  }
  return out;
}
const files = (await walk(root)).sort();
const manifest = await buildManifest(files, { root });
await writeFile(path.join(root, "deploy", "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`manifest files=${manifest.entries?.length ?? files.length} sha256=${manifest.manifestSha256}`);
