import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, unlinkSync, utimesSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSyncJournal } from '../src/sync/server/journal.js';

const quiet = { info() {}, warn() {}, error() {} };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000;

/** Journal auf einem frischen Vault mit einstellbarer Uhr. */
function setup({ files = {} } = {}) {
  const vault = mkdtempSync(join(tmpdir(), 'verlauf-vault-'));
  const data = mkdtempSync(join(tmpdir(), 'verlauf-data-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(vault, p, '..'), { recursive: true });
    writeFileSync(join(vault, p), c);
  }
  const clock = { t: Date.parse('2026-01-01T10:00:00Z') };
  const open = () => createSyncJournal({ vaultPath: vault, dbPath: join(data, 'sync.db'), blobDir: join(data, 'blobs'), logger: quiet, now: () => clock.t });
  const journal = open();
  journal.scan();
  const ctx = {
    vault,
    data,
    clock,
    journal,
    open,
    /** Schreibt auf die Platte (wie Obsidian oder das Cockpit) und gleicht ab. */
    edit(p, c) {
      clock.t += 60_000;
      mkdirSync(join(vault, p, '..'), { recursive: true });
      writeFileSync(join(vault, p), c);
      ctx.journal.scan();
    },
    drop(p) {
      clock.t += 60_000;
      unlinkSync(join(vault, p));
      ctx.journal.scan();
    },
    done() {
      ctx.journal.close();
      rmSync(vault, { recursive: true, force: true });
      rmSync(data, { recursive: true, force: true });
    },
  };
  return ctx;
}

test('Verlauf: jede Fassung einer Datei, neueste zuerst, mit Gerät und aktuellem Stand', () => {
  const s = setup({ files: { 'a.md': 'eins\n' } });
  s.edit('a.md', 'zwei\n');
  s.journal.seen({ id: 'tok1', name: 'iPhone' });
  s.clock.t += 60_000;
  const put = s.journal.put('a.md', Buffer.from('drei\n'), { base: sha('zwei\n'), device: 'tok1', deviceName: 'iPhone' });
  assert.equal(put.ok, true);

  const h = s.journal.history('a.md');
  assert.deepEqual(h.map((v) => v.hash), [sha('drei\n'), sha('zwei\n'), sha('eins\n')]);
  assert.deepEqual(h.map((v) => v.current), [true, false, false]);
  assert.equal(h[0].device, 'iPhone');
  assert.equal(h[1].device, null);
  assert.ok(h.every((v) => v.available));
  assert.ok(h[0].at > h[1].at);
  s.done();
});

test('Verlauf: eine überschriebene Notiz kommt zurück, ihr Stand davor bleibt im Verlauf', () => {
  const s = setup({ files: { 'a.md': 'wichtig\n' } });
  s.edit('a.md', 'versehentlich überschrieben\n');
  const r = s.journal.restore('a.md', sha('wichtig\n'));
  assert.equal(r.ok, true);
  assert.equal(r.path, 'a.md');
  assert.equal(readFileSync(join(s.vault, 'a.md'), 'utf8'), 'wichtig\n');
  const h = s.journal.history('a.md');
  assert.deepEqual(h.map((v) => v.hash), [sha('wichtig\n'), sha('versehentlich überschrieben\n'), sha('wichtig\n')]);
  // Geräte sehen das Zurückholen wie jede Änderung.
  assert.equal(s.journal.changes(0).changes.find((c) => c.path === 'a.md').hash, sha('wichtig\n'));
  // Noch einmal: nichts zu tun.
  assert.equal(s.journal.restore('a.md', sha('wichtig\n')).unchanged, true);
  s.done();
});

test('Papierkorb: gelöschte Dateien mit Zeitpunkt, zurückholen bringt die letzte Fassung', () => {
  const s = setup({ files: { 'ordner/weg.md': 'erste\n', 'bleibt.md': 'x\n' } });
  s.edit('ordner/weg.md', 'letzte\n');
  s.drop('ordner/weg.md');
  const trash = s.journal.trash();
  assert.equal(trash.length, 1);
  assert.equal(trash[0].path, 'ordner/weg.md');
  assert.equal(trash[0].hash, sha('letzte\n'));
  assert.equal(trash[0].deletedAt, new Date(s.clock.t).toISOString());
  assert.equal(s.journal.history('ordner/weg.md')[0].hash, null);

  const r = s.journal.restore('ordner/weg.md', trash[0].hash, { keep: true });
  assert.equal(r.ok, true);
  assert.equal(r.renamed, false);
  assert.equal(readFileSync(join(s.vault, 'ordner/weg.md'), 'utf8'), 'letzte\n');
  assert.deepEqual(s.journal.trash(), []);
  s.done();
});

test('Papierkorb: liegt am Ort inzwischen eine andere Datei, kommt die Fassung daneben', () => {
  const s = setup({ files: { 'n.md': 'alt\n' } });
  s.drop('n.md');
  const [entry] = s.journal.trash();
  // Noch nicht abgeglichen: restore sieht die Platte neu an und überschreibt die neue Datei nicht.
  writeFileSync(join(s.vault, 'n.md'), 'neu angelegt\n');
  const r = s.journal.restore('n.md', entry.hash, { keep: true });
  assert.equal(r.ok, true);
  assert.equal(r.renamed, true);
  assert.equal(r.path, 'n (wiederhergestellt).md');
  assert.equal(readFileSync(join(s.vault, 'n.md'), 'utf8'), 'neu angelegt\n');
  assert.equal(readFileSync(join(s.vault, 'n (wiederhergestellt).md'), 'utf8'), 'alt\n');
  s.done();
});

test('Papierkorb: neue Datei in anderer Schreibweise am Ort, die alte kommt unter freiem Namen', () => {
  const s = setup({ files: { 'Notiz.md': 'alt\n' } });
  s.drop('Notiz.md');
  const [entry] = s.journal.trash();
  s.edit('notiz.md', 'klein\n');
  const r = s.journal.restore('Notiz.md', entry.hash, { keep: true });
  assert.equal(r.ok, true);
  assert.equal(r.renamed, true);
  assert.equal(r.path, 'Notiz (wiederhergestellt).md');
  assert.equal(readFileSync(join(s.vault, 'Notiz (wiederhergestellt).md'), 'utf8'), 'alt\n');
  s.done();
});

test('Zurückholen nur mit einer Fassung dieser Datei', () => {
  const s = setup({ files: { 'a.md': 'a\n', 'b.md': 'geheim\n' } });
  s.edit('a.md', 'a2\n');
  assert.deepEqual(s.journal.restore('a.md', sha('geheim\n')), { ok: false, reason: 'unknown' });
  assert.deepEqual(s.journal.restore('a.md', 'nichts'), { ok: false, reason: 'unknown' });
  assert.throws(() => s.journal.restore('../x.md', sha('a\n')));
  s.done();
});

test('Aufbewahrung: alte Fassungen gehen, die aktuelle bleibt, verwaiste Blobs werden gelöscht', () => {
  const s = setup({ files: { 'a.md': 'v1\n', 'weg.md': 'tot\n' } });
  s.edit('a.md', 'v2\n');
  s.drop('weg.md');
  s.clock.t += 400 * DAY;
  s.edit('a.md', 'v3\n');
  // Blobs von heute wären in der Schonfrist: Dateien künstlich altern lassen.
  const old = new Date(s.clock.t - 2 * DAY);
  for (const d of readdirSync(join(s.data, 'blobs'))) for (const f of readdirSync(join(s.data, 'blobs', d))) utimesSync(join(s.data, 'blobs', d, f), old, old);

  const r = s.journal.prune({ before: s.clock.t - 365 * DAY });
  assert.equal(r.versions, 3); // v1, v2 und die letzte Fassung von weg.md
  assert.equal(r.blobs, 3);
  assert.deepEqual(s.journal.history('a.md').map((v) => v.hash), [sha('v3\n')]);
  assert.deepEqual(s.journal.trash(), []);
  assert.ok(s.journal.blob(sha('v3\n')));
  assert.equal(s.journal.blob(sha('v1\n')), null);
  // Der Grabstein bleibt, damit Geräte das Löschen weiter mitbekommen.
  assert.equal(s.journal.history('weg.md')[0].hash, null);
  s.done();
});

test('Aufbewahrung: frische Blobs ohne Verweis bleiben in der Schonfrist', () => {
  const s = setup({ files: { 'a.md': 'v1\n' } });
  s.edit('a.md', 'v2\n');
  s.clock.t += 2 * DAY;
  // Verlauf für a.md vergessen, Blobs sind aber frisch (mtime jetzt, Uhr der Platte).
  const r = s.journal.prune({ before: s.clock.t, graceMs: DAY });
  assert.equal(r.versions, 1);
  assert.equal(r.blobs, 0);
  s.done();
});

test('Verlauf: bestehendes Journal ohne Versionen bekommt den Stand jetzt als Anfang', () => {
  const s = setup({ files: { 'a.md': 'a\n' } });
  s.journal.close();
  // Wie vor VCP-124: Tabelle leer, keine Markierung.
  const db = new DatabaseSync(join(s.data, 'sync.db'));
  db.exec("DELETE FROM versions; DELETE FROM meta WHERE key = 'versions'");
  db.close();
  s.journal = s.open();
  const h = s.journal.history('a.md');
  assert.equal(h.length, 1);
  assert.equal(h[0].hash, sha('a\n'));
  assert.equal(h[0].current, true);
  // Beim nächsten Öffnen nicht noch einmal.
  s.journal.close();
  s.journal = s.open();
  assert.equal(s.journal.history('a.md').length, 1);
  assert.ok(existsSync(join(s.data, 'sync.db')));
  s.done();
});

test('Einstellungen: Aufbewahrung des Verlaufs, Standard ein Jahr, 0 heißt immer', async () => {
  const { createSettingsStore, SettingsError } = await import('../src/cockpit/settings.js');
  const store = createSettingsStore({ logger: quiet });
  assert.equal(store.get().sync.historyDays, 365);
  store.save({ ...store.stored(), sync: { ...store.stored().sync, historyDays: '30' } });
  assert.equal(store.get().sync.historyDays, 30);
  store.save({ ...store.stored(), sync: { ...store.stored().sync, historyDays: 0 } });
  assert.equal(store.get().sync.historyDays, 0);
  assert.throws(() => store.save({ ...store.stored(), sync: { ...store.stored().sync, historyDays: -1 } }), SettingsError);
  assert.throws(() => store.save({ ...store.stored(), sync: { ...store.stored().sync, historyDays: 'ein Jahr' } }), SettingsError);
});

test('Notizseite verlinkt den Verlauf nur, wenn es ihn gibt', async () => {
  const { renderNote } = await import('../src/web/note-render.js');
  const note = { path: 'a/B.md', title: 'B', body: 'x', tags: [], folder: 'a', frontmatter: {} };
  assert.match(renderNote(note, { history: true }), /href="\/verlauf\?pfad=a%2FB\.md">Verlauf<\/a>/);
  assert.doesNotMatch(renderNote(note), /Verlauf/);
});

test('Ausgeschlossenes (Einstellungen → Sync) erscheint nicht im Papierkorb und lässt sich nicht zurückholen', () => {
  const s = setup({ files: { 'cache/x.pyc': 'bytes', 'a.md': 'a\n' } });
  s.journal.setExclude(['cache/']);
  s.journal.scan();
  // Der Scan macht die ausgeschlossene Datei zum Grabstein, auf der Platte liegt sie noch.
  assert.deepEqual(s.journal.trash(), []);
  assert.throws(() => s.journal.history('cache/x.pyc'), /ausgeschlossen/);
  assert.throws(() => s.journal.restore('cache/x.pyc', sha('bytes'), { keep: true }), /ausgeschlossen/);
  s.done();
});
