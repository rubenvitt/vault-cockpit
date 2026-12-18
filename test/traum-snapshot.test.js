import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSnapshots } from '../src/traum/snapshot.js';

const RUN = '2026-12-18-0300';

function setup(opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'traum-snap-'));
  const vault = join(root, 'vault');
  const dir = join(root, 'snaps');
  mkdirSync(join(vault, 'wiki'), { recursive: true });
  const restored = [];
  const snaps = createSnapshots({ dir, vaultPath: vault, onRestore: (p) => restored.push(p), ...opts });
  const put = (rel, text) => writeFileSync(join(vault, rel), text);
  const get = (rel) => readFileSync(join(vault, rel), 'utf8');
  return { root, vault, dir, snaps, put, get, restored };
}

test('restores edited file', () => {
  const { snaps, put, get, restored } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu');
  snaps.seal(RUN);
  const r = snaps.restore(RUN);
  assert.deepEqual(r, { restored: ['wiki/a.md'], removed: [], skipped: [] });
  assert.equal(get('wiki/a.md'), 'alt');
  assert.deepEqual(restored, ['wiki/a.md']);
});

test('removes file created by run', () => {
  const { snaps, put, vault, restored } = setup();
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/neu.md');
  put('wiki/neu.md', 'x');
  snaps.seal(RUN);
  const r = snaps.restore(RUN);
  assert.deepEqual(r.removed, ['wiki/neu.md']);
  assert.equal(existsSync(join(vault, 'wiki/neu.md')), false);
  assert.deepEqual(restored, ['wiki/neu.md']);
});

test('created file already gone is a silent no-op', () => {
  const { snaps, put, vault } = setup();
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/neu.md');
  put('wiki/neu.md', 'x');
  snaps.seal(RUN);
  rmSyncSafe(join(vault, 'wiki/neu.md'));
  assert.deepEqual(snaps.restore(RUN), { restored: [], removed: [], skipped: [] });
});

test('skips file changed after the run', () => {
  const { snaps, put, get } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'traum');
  snaps.seal(RUN);
  put('wiki/a.md', 'ruben war hier');
  const r = snaps.restore(RUN);
  assert.deepEqual(r.skipped, [{ path: 'wiki/a.md', reason: 'seitdem geändert' }]);
  assert.equal(get('wiki/a.md'), 'ruben war hier');
});

test('before twice keeps first content', () => {
  const { snaps, put, get } = setup();
  put('wiki/a.md', 'erste');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'zweite');
  snaps.before(RUN, 'wiki/a.md');
  snaps.seal(RUN);
  snaps.restore(RUN);
  assert.equal(get('wiki/a.md'), 'erste');
});

test('purge drops runs older than 90 days', () => {
  let t = new Date('2026-01-01T00:00:00Z');
  const { snaps } = setup({ now: () => t });
  snaps.begin('2026-01-01-0300');
  t = new Date('2026-05-01T00:00:00Z');
  snaps.begin('2026-05-01-0300');
  snaps.purge();
  assert.deepEqual(snaps.list().map((r) => r.runId), ['2026-05-01-0300']);
});

test('rejects path traversal and bad runId', () => {
  const { snaps, root } = setup();
  assert.throws(() => snaps.begin('../evil'), /Lauf-ID/);
  assert.throws(() => snaps.begin('2026-12-18-03000'), /Lauf-ID/);
  snaps.begin(RUN);
  for (const p of ['../x.md', 'wiki/../../x.md', '/etc/passwd', '']) {
    assert.throws(() => snaps.before(RUN, p), /Pfad/, p);
  }
  assert.equal(existsSync(join(root, 'x.md')), false);
});

test('unsealed run skips files without after hash', () => {
  const { snaps, put, get } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu');
  const r = snaps.restore(RUN);
  assert.deepEqual(r.skipped, [{ path: 'wiki/a.md', reason: 'Lauf nicht abgeschlossen, Stand unklar' }]);
  assert.equal(get('wiki/a.md'), 'neu');
});

test('second restore is a no-op', () => {
  const { snaps, put, get } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu');
  snaps.seal(RUN);
  snaps.restore(RUN);
  put('wiki/a.md', 'später');
  const r = snaps.restore(RUN);
  assert.deepEqual(r, { restored: [], removed: [], skipped: [{ path: 'wiki/a.md', reason: 'bereits rückgängig gemacht' }] });
  assert.equal(get('wiki/a.md'), 'später');
  const [run] = snaps.list();
  assert.equal(run.files, 1);
  assert.ok(run.restoredAt && run.sealedAt);
});

import { rmSync } from 'node:fs';
function rmSyncSafe(p) { rmSync(p, { force: true }); }
