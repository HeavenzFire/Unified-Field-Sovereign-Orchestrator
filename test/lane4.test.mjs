// lane4.test.mjs — node --test lane4.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  MB, governorForFreeMB, governorForFreeBytes, canAdmit, planQueue,
} from '../src/governor.mjs';
import { runBench, generateTasks, simulateRouted } from '../src/bench.mjs';
import {
  sha256Hex, buildManifest, buildManifestFromContents,
  verifyManifest, verifyManifestContents, manifestSelfConsistent,
} from '../src/deploy-manifest.mjs';

// --- Governor tiers -------------------------------------------------------

test('governor: >1.5GiB free => concurrency 2, heavy allowed', () => {
  for (const freeMB of [1537, 2048, 8192]) {
    const d = governorForFreeMB(freeMB);
    assert.equal(d.tier, 'healthy');
    assert.equal(d.concurrency, 2);
    assert.equal(d.paused, false);
    assert.equal(d.heavyDeferred, false);
    assert.equal(d.allowHeavy, true);
  }
});

test('governor: ~1GiB band [700MiB, 1.5GiB] => concurrency 1', () => {
  for (const freeMB of [700, 1024, 1536]) {
    const d = governorForFreeMB(freeMB);
    assert.equal(d.tier, 'constrained', `freeMB=${freeMB}`);
    assert.equal(d.concurrency, 1);
    assert.equal(d.paused, false);
    assert.equal(d.heavyDeferred, false);
  }
});

test('governor: 350..700MiB => concurrency 1, heavy deferred', () => {
  for (const freeMB of [350, 500, 699]) {
    const d = governorForFreeMB(freeMB);
    assert.equal(d.tier, 'low', `freeMB=${freeMB}`);
    assert.equal(d.concurrency, 1);
    assert.equal(d.paused, false);
    assert.equal(d.heavyDeferred, true);
    assert.equal(d.allowHeavy, false);
  }
});

test('governor: <350MiB => paused, concurrency 0', () => {
  for (const freeMB of [0, 100, 349]) {
    const d = governorForFreeMB(freeMB);
    assert.equal(d.tier, 'critical', `freeMB=${freeMB}`);
    assert.equal(d.concurrency, 0);
    assert.equal(d.paused, true);
    assert.equal(d.heavyDeferred, true);
  }
});

test('governor: byte entry point agrees with MiB entry point', () => {
  assert.equal(governorForFreeBytes(2 * 1024 * MB).concurrency, 2);
  assert.equal(governorForFreeBytes(1024 * MB).concurrency, 1);
  assert.equal(governorForFreeBytes(200 * MB).paused, true);
});

test('governor: rejects invalid input', () => {
  assert.throws(() => governorForFreeMB(-1), TypeError);
  assert.throws(() => governorForFreeMB(NaN), TypeError);
  assert.throws(() => governorForFreeBytes('lots'), TypeError);
});

test('canAdmit: slots, heavy deferral, and pause are enforced', () => {
  assert.equal(canAdmit({ freeMB: 4096, running: 1, heavy: true }).admit, true);
  assert.equal(canAdmit({ freeMB: 4096, running: 2 }).admit, false); // full
  assert.equal(canAdmit({ freeMB: 1024, running: 0, heavy: true }).admit, true);
  assert.equal(canAdmit({ freeMB: 500, running: 0, heavy: true }).admit, false); // deferred
  assert.equal(canAdmit({ freeMB: 500, running: 0, heavy: false }).admit, true);
  assert.equal(canAdmit({ freeMB: 100, running: 0, heavy: false }).admit, false); // paused
});

test('planQueue: low RAM runs light work, defers heavy, preserves order', () => {
  const tasks = [
    { id: 'heavy-1', heavy: true },
    { id: 'light-1' },
    { id: 'light-2' },
  ];
  const low = planQueue(tasks, 500);
  assert.deepEqual(low.runnable.map((t) => t.id), ['light-1']);
  assert.deepEqual(low.deferred.map((t) => t.id), ['heavy-1', 'light-2']);

  const healthy = planQueue(tasks, 4096);
  assert.deepEqual(healthy.runnable.map((t) => t.id), ['heavy-1', 'light-1']);
  assert.deepEqual(healthy.deferred.map((t) => t.id), ['light-2']);

  const critical = planQueue(tasks, 100);
  assert.equal(critical.runnable.length, 0);
  assert.equal(critical.deferred.length, 3);
});

// --- Bench (classical baseline) -------------------------------------------

test('bench: routed completes all routable tasks, makespan <= sequential', () => {
  const r = runBench({ n: 500, seed: 42 });
  assert.equal(r.kind, 'classical-baseline');
  assert.equal(r.quantumClaim, 'none');
  assert.equal(r.sequential.completed, 500);
  assert.equal(r.routed.completed + r.routed.unroutable, 500);
  assert.equal(r.routed.unroutable, 0);
  assert.ok(r.routed.makespanMs <= r.sequential.makespanMs);
  assert.ok(r.speedup >= 1 && r.speedup <= r.workerCount);
  assert.equal(
    r.routed.perWorker.reduce((s, w) => s + w.tasks, 0),
    r.routed.completed,
  );
});

test('bench: deterministic for a seed; unroutable counted, not dropped', () => {
  assert.deepEqual(generateTasks(50, { seed: 7 }), generateTasks(50, { seed: 7 }));
  const routed = simulateRouted(
    [{ id: 0, capability: 'gpu', costMs: 10 }, { id: 1, capability: 'cpu', costMs: 5 }],
    [{ id: 'only-cpu', capabilities: ['cpu'] }],
  );
  assert.equal(routed.completed, 1);
  assert.equal(routed.unroutable, 1);
  assert.equal(routed.makespanMs, 5);
});

// --- Deploy manifest -------------------------------------------------------

const FILES = [
  { path: 'governor.mjs', content: 'export const a = 1;\n' },
  { path: 'sub/bench.mjs', content: 'export const b = 2;\n' },
  { path: 'notes.md', content: '# notes\n' },
];

test('manifest: known SHA-256 vector and deterministic ordering', () => {
  // SHA-256("abc") — FIPS 180-4 example vector.
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  const a = buildManifestFromContents(FILES);
  const b = buildManifestFromContents([...FILES].reverse());
  assert.deepEqual(a, b); // input order does not matter
  assert.equal(a.count, 3);
  assert.deepEqual(a.entries.map((e) => e.path), ['governor.mjs', 'notes.md', 'sub/bench.mjs']);
  assert.equal(manifestSelfConsistent(a), true);
});

test('manifest: clean contents verify ok', () => {
  const manifest = buildManifestFromContents(FILES);
  const result = verifyManifestContents(manifest, FILES);
  assert.equal(result.ok, true);
  assert.equal(result.checked, 3);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.mismatched, []);
  assert.deepEqual(result.extra, []);
});

test('manifest: one tampered byte fails verification', () => {
  const manifest = buildManifestFromContents(FILES);
  const tampered = FILES.map((f) =>
    f.path === 'governor.mjs' ? { ...f, content: 'export const a = 2;\n' } : f);
  const result = verifyManifestContents(manifest, tampered);
  assert.equal(result.ok, false);
  assert.equal(result.mismatched.length, 1);
  assert.equal(result.mismatched[0].path, 'governor.mjs');
  assert.notEqual(result.mismatched[0].actualSha256, result.mismatched[0].expectedSha256);
});

test('manifest: missing and extra files fail verification', () => {
  const manifest = buildManifestFromContents(FILES);
  const missing = verifyManifestContents(manifest, FILES.slice(0, 2));
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ['notes.md']);

  const extra = verifyManifestContents(manifest, [
    ...FILES, { path: 'sneaky.mjs', content: 'x' },
  ]);
  assert.equal(extra.ok, false);
  assert.deepEqual(extra.extra, ['sneaky.mjs']);
});

test('manifest: editing a manifest entry breaks self-consistency', () => {
  const manifest = buildManifestFromContents(FILES);
  const forged = {
    ...manifest,
    entries: manifest.entries.map((e) =>
      e.path === 'governor.mjs' ? { ...e, sha256: sha256Hex('forged') } : e),
  };
  assert.equal(manifestSelfConsistent(forged), false);
  assert.equal(verifyManifestContents(forged, FILES).ok, false);
});

test('manifest: disk round-trip, then on-disk tamper is caught', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lane4-'));
  try {
    await writeFile(path.join(root, 'a.txt'), 'alpha\n');
    await writeFile(path.join(root, 'b.txt'), 'beta\n');
    const manifest = await buildManifest(['a.txt', 'b.txt'], { root });
    assert.equal((await verifyManifest(manifest, { root })).ok, true);

    await writeFile(path.join(root, 'b.txt'), 'BETA-TAMPERED\n');
    const after = await verifyManifest(manifest, { root });
    assert.equal(after.ok, false);
    assert.deepEqual(after.mismatched.map((m) => m.path), ['b.txt']);

    await rm(path.join(root, 'a.txt'));
    const gone = await verifyManifest(manifest, { root });
    assert.equal(gone.ok, false);
    assert.deepEqual(gone.missing, ['a.txt']);
    // sanity: untouched file still reads back
    assert.equal(await readFile(path.join(root, 'b.txt'), 'utf8'), 'BETA-TAMPERED\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('manifest: paths escaping the root are rejected', async () => {
  assert.throws(
    () => buildManifestFromContents([{ path: '../evil.mjs', content: 'x' }]),
    TypeError,
  );
  await assert.rejects(buildManifest(['../evil.mjs'], { root: tmpdir() }), TypeError);
});
