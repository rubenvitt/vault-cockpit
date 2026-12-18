import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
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

function rmSyncSafe(p) { rmSync(p, { force: true }); }

test('second seal throws and keeps after hashes', () => {
  const { snaps, put, get } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu');
  snaps.seal(RUN);
  put('wiki/a.md', 'ruben');
  assert.throws(() => snaps.seal(RUN), /abgeschlossen/);
  assert.equal(snaps.restore(RUN).skipped[0].reason, 'seitdem geändert');
  assert.equal(get('wiki/a.md'), 'ruben');
});

test('restore continues past a broken entry', () => {
  const { snaps, put, get, vault } = setup();
  put('wiki/a.md', 'a-alt');
  put('wiki/b.md', 'b-alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  snaps.before(RUN, 'wiki/b.md');
  put('wiki/a.md', 'a-neu');
  put('wiki/b.md', 'b-neu');
  snaps.seal(RUN);
  // a.md wird nach dem Lauf zu einem Ordner
  rmSync(join(vault, 'wiki/a.md'));
  mkdirSync(join(vault, 'wiki/a.md'));
  const r = snaps.restore(RUN);
  assert.deepEqual(r.restored, ['wiki/b.md']);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /^Fehler: /);
  assert.equal(get('wiki/b.md'), 'b-alt');
  assert.equal(snaps.list()[0].restoredAt, undefined, 'ein Fehler lässt den Lauf wiederholbar');
});

test('restore reports thrown errors as skipped', () => {
  const { snaps, put, vault } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu');
  snaps.seal(RUN);
  rmSync(join(vault, 'wiki/a.md'));
  mkdirSync(join(vault, 'wiki/a.md'));
  // Ordner statt Datei: Hash 'null'-Pfad existiert, readFileSync wirft EISDIR
  const r = snaps.restore(RUN);
  assert.match(r.skipped[0].reason, /^Fehler: /);
});

test('purge ignores manifest runId and corrupt manifests', () => {
  let t = new Date('2026-01-01T00:00:00Z');
  const { snaps, dir } = setup({ now: () => t });
  snaps.begin('2026-01-01-0300');
  mkdirSync(join(dir, '2026-02-02-0300'));
  writeFileSync(join(dir, '2026-02-02-0300/manifest.json'), '{kaputt');
  const m = join(dir, '2026-01-01-0300/manifest.json');
  writeFileSync(m, readFileSync(m, 'utf8').replace('"runId": "2026-01-01-0300"', '"runId": "../../x"'));
  t = new Date('2026-06-01T00:00:00Z');
  snaps.purge();
  assert.equal(existsSync(join(dir, '2026-01-01-0300')), false);
  assert.equal(existsSync(join(dir, '2026-02-02-0300')), true);
  assert.deepEqual(snaps.list(), []);
});

test('before rejects symlinks and directories', () => {
  const { snaps, vault, root } = setup();
  snaps.begin(RUN);
  symlinkSync(join(root, 'nirgendwo'), join(vault, 'wiki/dangling.md'));
  writeFileSync(join(root, 'ziel.md'), 'x');
  symlinkSync(join(root, 'ziel.md'), join(vault, 'wiki/link.md'));
  mkdirSync(join(vault, 'wiki/ordner'));
  for (const p of ['wiki/dangling.md', 'wiki/link.md', 'wiki/ordner']) {
    assert.throws(() => snaps.before(RUN, p), /Symlink|Ordner|Pfad/, p);
  }
});

test('path aliases share one key', () => {
  const { snaps, put, get } = setup();
  put('wiki/a.md', 'erste');
  snaps.begin(RUN);
  snaps.before(RUN, './wiki/a.md');
  put('wiki/a.md', 'zweite');
  snaps.before(RUN, 'wiki//./a.md');
  snaps.seal(RUN);
  assert.equal(snaps.list()[0].files, 1);
  snaps.restore(RUN);
  assert.equal(get('wiki/a.md'), 'erste');
});

test('revertFile restores one file before seal', () => {
  const { snaps, put, get, vault, restored } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  snaps.before(RUN, 'wiki/neu.md');
  put('wiki/a.md', 'neu');
  put('wiki/neu.md', 'x');
  assert.equal(snaps.revertFile(RUN, 'wiki/a.md'), 'restored');
  assert.equal(snaps.revertFile(RUN, 'wiki/neu.md'), 'removed');
  assert.equal(snaps.revertFile(RUN, 'wiki/a.md'), 'unchanged');
  assert.equal(get('wiki/a.md'), 'alt');
  assert.equal(existsSync(join(vault, 'wiki/neu.md')), false);
  assert.deepEqual(restored, ['wiki/a.md', 'wiki/neu.md']);
  assert.equal(snaps.list()[0].files, 0);
});

test('revertFile after seal throws', () => {
  const { snaps, put } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  snaps.seal(RUN);
  assert.throws(() => snaps.revertFile(RUN, 'wiki/a.md'), /abgeschlossen/);
});

test('failed restore can be retried', () => {
  const { snaps, put, get, dir } = setup();
  put('wiki/a.md', 'a-alt');
  put('wiki/b.md', 'b-alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  snaps.before(RUN, 'wiki/b.md');
  snaps.before(RUN, 'wiki/neu.md');
  put('wiki/a.md', 'a-neu');
  put('wiki/b.md', 'b-neu');
  put('wiki/neu.md', 'neu');
  snaps.seal(RUN);
  const saved = join(dir, RUN, 'vorher', 'wiki/a.md');
  rmSync(saved);
  const first = snaps.restore(RUN);
  assert.deepEqual(first.restored, ['wiki/b.md']);
  assert.deepEqual(first.removed, ['wiki/neu.md']);
  assert.match(first.skipped[0].reason, /^Fehler: /);
  assert.equal(snaps.list()[0].restoredAt, undefined);
  writeFileSync(saved, 'a-alt');
  const second = snaps.restore(RUN);
  assert.deepEqual(second, { restored: ['wiki/a.md'], removed: [], skipped: [] }, 'schon Zurückgesetztes zählt nicht als geändert');
  assert.equal(get('wiki/a.md'), 'a-alt');
  assert.equal(get('wiki/b.md'), 'b-alt');
  assert.ok(snaps.list()[0].restoredAt);
  assert.equal(snaps.restore(RUN).skipped[0].reason, 'bereits rückgängig gemacht');
});

test('restore with only changed-since skips counts as decided', () => {
  const { snaps, put } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu');
  snaps.seal(RUN);
  put('wiki/a.md', 'von Hand');
  assert.equal(snaps.restore(RUN).skipped[0].reason, 'seitdem geändert');
  assert.ok(snaps.list()[0].restoredAt);
});

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

test('fileOf liefert Vorher-Text und after-Hash', () => {
  const { snaps, put } = setup();
  put('wiki/a.md', 'alt\n');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu\n');
  snaps.seal(RUN);
  const f = snaps.fileOf(RUN, 'wiki/a.md');
  assert.equal(f.existed, true);
  assert.equal(f.before, 'alt\n');
  assert.equal(f.after, sha256('neu\n'));
  assert.equal(f.now, 'neu\n');
  assert.equal(f.restored, false);
});

test('fileOf: neue Datei hat before null', () => {
  const { snaps, put } = setup();
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/neu.md');
  put('wiki/neu.md', 'x');
  snaps.seal(RUN);
  const f = snaps.fileOf(RUN, './wiki/neu.md');
  assert.equal(f.existed, false);
  assert.equal(f.before, null);
  assert.equal(f.now, 'x');
});

test('fileOf: unbekannte Datei oder unbekannter Lauf → null', () => {
  const { snaps, put } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  snaps.seal(RUN);
  assert.equal(snaps.fileOf(RUN, 'wiki/b.md'), null);
  assert.equal(snaps.fileOf('2026-12-17-0300', 'wiki/a.md'), null);
  assert.equal(snaps.fileOf('kaputt', 'wiki/a.md'), null);
  assert.equal(snaps.fileOf(RUN, '../draussen.md'), null);
});

test('fileOf: rückgängig gemacht → restored, gelöschte Datei → now null', () => {
  const { snaps, put, vault } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  put('wiki/a.md', 'neu');
  snaps.seal(RUN);
  rmSyncSafe(join(vault, 'wiki/a.md'));
  assert.equal(snaps.fileOf(RUN, 'wiki/a.md').now, null);
  put('wiki/a.md', 'neu');
  snaps.restore(RUN);
  assert.equal(snaps.fileOf(RUN, 'wiki/a.md').restored, true);
});

test('paths nennt die Dateien des Laufs, unbekannter Lauf → leer', () => {
  const { snaps, put } = setup();
  put('wiki/a.md', 'alt');
  snaps.begin(RUN);
  snaps.before(RUN, 'wiki/a.md');
  snaps.before(RUN, 'wiki/neu.md');
  assert.deepEqual(snaps.paths(RUN).sort(), ['wiki/a.md', 'wiki/neu.md']);
  assert.deepEqual(snaps.paths('2026-01-01-0000'), []);
  assert.deepEqual(snaps.paths('kaputt'), []);
});
