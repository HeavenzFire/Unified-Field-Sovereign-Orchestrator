// Durable stores: ledger, approvals, and outbox survive a crash/restart.
// Zero-dependency, append-only JSONL with fsync before any success returns,
// so a crash can lose at most the operation that never reported success.
// A torn final line (crash mid-append) is ignored on load; corruption
// anywhere else, or a ledger that fails hash verify, refuses to open.
import { appendFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, closeSync, ftruncateSync, writeSync } from "node:fs";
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

// Recover an interrupted final append before the file is used again.
// Without this repair, the next append would be concatenated to the torn
// bytes and turn an otherwise recoverable crash into permanent corruption.
export function repairJsonlTail(file) {
  if (!existsSync(file)) return { repaired: false, reason: "missing" };
  const bytes = readFileSync(file);
  if (!bytes.length || bytes[bytes.length - 1] === 0x0a)
    return { repaired: false, reason: "terminated" };

  const lastNewline = bytes.lastIndexOf(0x0a);
  const tail = bytes.subarray(lastNewline + 1).toString("utf8").trim();
  let validRecord = false;
  try { JSON.parse(tail); validRecord = true; } catch { /* interrupted record */ }

  const fd = openSync(file, "r+");
  try {
    if (validRecord) {
      // Preserve a complete final JSON record and delimit the next append.
      writeSync(fd, Buffer.from("\n"), 0, 1, bytes.length);
    } else {
      // Discard only the unterminated final fragment; prior records survive.
      ftruncateSync(fd, lastNewline + 1);
    }
    fsyncSync(fd);
  } finally { closeSync(fd); }

  return { repaired: true, action: validRecord ? "terminated" : "truncated" };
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
      // Complete malformed lines are corruption, even when they are last.
      // Unterminated crash fragments are handled by repairJsonlTail first.
      throw new Error(`corrupt JSONL at ${file}:${i + 1}`);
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

  // Repair only an unterminated final record before any subsequent append.
  repairJsonlTail(ledgerFile);
  repairJsonlTail(approvalsFile);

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
