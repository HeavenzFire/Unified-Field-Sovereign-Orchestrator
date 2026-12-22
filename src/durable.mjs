// Durable stores: ledger, approvals, and outbox survive a crash/restart.
// Zero-dependency, append-only JSONL with fsync before any success returns,
// so a crash can lose at most the operation that never reported success.
// A torn final line (crash mid-append) is ignored on load; corruption
// anywhere else, or a ledger that fails hash verify, refuses to open.
import { appendFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, closeSync } from "node:fs";
import path from "node:path";
import { createLedger, verifyLedger } from "./ledger.mjs";
import { createApprovalStore } from "./approval.mjs";
import { Outbox } from "./outbox.mjs";

export function appendJsonlSync(file, record) {
  const fd = openSync(file, "a");
  try {
    appendFileSync(fd, JSON.stringify(record) + "\n");
    fsyncSync(fd); // durable before the caller hears success
  } finally { closeSync(fd); }
}

export function readJsonl(file) {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try { out.push(JSON.parse(line)); }
    catch {
      const rest = lines.slice(i + 1).join("").trim();
      if (rest) throw new Error(`corrupt JSONL at ${file}:${i + 1} (not the final line)`);
      break; // torn final append from a crash: that op never reported success
    }
  }
  return out;
}

// Atomic snapshot: write temp, fsync, rename over the target.
export function writeJsonAtomicSync(file, value) {
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = openSync(tmp, "w");
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
}
export function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, "utf8"));
}

// Open (or create) a durable legion state directory:
//   ledger.jsonl    hash-chained evidence, verified on open
//   approvals.jsonl issue/consume records; a burned nonce stays burned
//   outbox.json     queued + applied + conflicts snapshot, rewritten atomically
export function openDurableState(dir, { now } = {}) {
  mkdirSync(dir, { recursive: true });
  const ledgerFile = path.join(dir, "ledger.jsonl");
  const approvalsFile = path.join(dir, "approvals.jsonl");
  const outboxFile = path.join(dir, "outbox.json");

  const ledgerEntries = readJsonl(ledgerFile);
  const check = verifyLedger(ledgerEntries);
  if (!check.ok) throw new Error(`ledger on disk fails verify: ${check.reason} at ${check.at} — refusing to open`);
  const innerLedger = createLedger({ now, initial: ledgerEntries });
  const ledger = {
    append(input) {
      const entry = innerLedger.append(input);
      appendJsonlSync(ledgerFile, entry); // durable before success returns
      return entry;
    },
    entries: () => innerLedger.entries(),
    head: () => innerLedger.head(),
    verify: () => innerLedger.verify(),
  };

  const approvals = createApprovalStore({
    now,
    initial: readJsonl(approvalsFile),
    onChange: (record) => appendJsonlSync(approvalsFile, record),
  });

  const outbox = Outbox.restore(readJson(outboxFile, null), {
    onChange: (snapshot) => writeJsonAtomicSync(outboxFile, snapshot),
  });

  return { dir, ledger, approvals, outbox, files: { ledgerFile, approvalsFile, outboxFile } };
}
