import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { compileExclude, cleanExclude, ExcludeError, DEFAULT_SYNC_EXCLUDE } from '../src/sync/exclude.js';
import { createSyncJournal, SyncPathError } from '../src/sync/server/journal.js';
import { createSyncHttp } from '../src/sync/server/http.js';
import { createTokenStore } from '../src/cockpit/tokens.js';
import { createSyncSwitch } from '../src/sync/index.js';
import { validateSettings, SettingsError } from '../src/cockpit/settings.js';

const require = createRequire(import.meta.url);
const plugin = require('../obsidian-plugin/main.js');

const quiet = { info() {}, warn() {}, error() {} };
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (name) => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

const CASES = [
  // [Muster, Pfad, ausgeschlossen?]
  [['*.pyc'], 'a.pyc', true],
  [['*.pyc'], '_System/skills/scripts/__pycache__/x.cpython-312.pyc', true],
  [['*.pyc'], 'notiz.pyc.md', false],
  [['__pycache__/'], '_System/scripts/__pycache__/x.pyc', true],
  [['__pycache__/'], '__pycache__', false],
  [['__pycache__'], '__pycache__', true],
  [['**/__pycache__/**'], 'a/b/__pycache__/c/d.pyc', true],
  [['**/__pycache__/**'], '__pycache__/d.pyc', true],
  [['**/__pycache__/**'], 'a/__pycache__x/d.pyc', false],
  [['20-lebensbereiche/repomix-output.xml'], '20-lebensbereiche/repomix-output.xml', true],
  [['20-lebensbereiche/repomix-output.xml'], 'x/20-lebensbereiche/repomix-output.xml', false],
  [['/node_modules/'], 'node_modules/a/b.js', true],
  [['/node_modules/'], 'tools/node_modules/a.js', false],
  [['node_modules/'], 'tools/node_modules/a.js', true],
  [['_System/**/scripts/*.py'], '_System/skills/lvd/scripts/run.py', true],
  [['_System/**/scripts/*.py'], '_System/scripts/run.py', true],
  [['_System/**/scripts/*.py'], 'other/scripts/run.py', false],
  [['Datei?.txt'], 'ordner/Datei1.txt', true],
  [['Datei?.txt'], 'ordner/Datei12.txt', false],
  [['a+b (1).txt'], 'x/a+b (1).txt', true],
  [['Übung/'], 'Übung/x.md'.normalize('NFD'), true],
  [[], 'a.pyc', false],
  [[' ', ''], 'a.md', false],
];

test('Muster: Server und Plugin entscheiden gleich', () => {
  for (const [patterns, path, want] of CASES) {
    assert.equal(compileExclude(patterns)(path), want, `server ${patterns} ${path}`);
    assert.equal(plugin.compileExclude(patterns)(path), want, `plugin ${patterns} ${path}`);
  }
});

test('Muster: Ordner, die getroffen werden, auch als Ordner erkannt', () => {
  const test = compileExclude(['__pycache__/']);
  assert.equal(test('a/__pycache__', true), true);
  assert.equal(test('a/__pycache__', false), false);
});

test('Liste aus den Einstellungen wird geprüft', () => {
  assert.deepEqual(cleanExclude([' *.pyc ', '', '*.pyc', '__pycache__/']), ['*.pyc', '__pycache__/']);
  for (const bad of ['*', '**', '**/*', '/', '../x', 'a\\b', `${'x'.repeat(201)}`]) {
    assert.throws(() => cleanExclude([bad]), ExcludeError, bad);
  }
  assert.throws(() => validateSettings({ sync: { exclude: ['**'] } }), (err) => err instanceof SettingsError && err.field === 'sync.exclude');
  assert.deepEqual(validateSettings({ sync: { exclude: ['*.pyc'] } }).sync.exclude, ['*.pyc']);
  assert.equal(validateSettings({}).sync.exclude, null);
  assert.deepEqual(DEFAULT_SYNC_EXCLUDE, ['__pycache__/', '*.pyc']);
});

function setup(exclude) {
  const vault = tmp('excl-vault-');
  const data = tmp('excl-data-');
  put(vault, 'Notiz.md', '# Notiz\n');
  put(vault, 'skripte/run.py', 'print(1)\n');
  put(vault, 'skripte/__pycache__/run.cpython-312.pyc', '\u0000pyc');
  put(vault, 'export/repomix-output.xml', '<x/>');
  const journal = createSyncJournal({ vaultPath: vault, dbPath: join(data, 'sync.db'), blobDir: join(data, 'blobs'), logger: quiet, exclude });
  journal.scan();
  return { vault, journal };
}

test('Journal: Ausgeschlossenes fehlt in Stand und Änderungen und lässt sich nicht schreiben', () => {
  const { journal } = setup(['__pycache__/', 'export/repomix-output.xml']);
  assert.deepEqual(journal.snapshot().files.map((f) => f.path), ['Notiz.md', 'skripte/run.py']);
  assert.deepEqual(journal.changes(0).changes.map((f) => f.path).sort(), ['Notiz.md', 'skripte/run.py']);
  assert.deepEqual(journal.exclude(), ['__pycache__/', 'export/repomix-output.xml']);
  assert.throws(() => journal.put('a/__pycache__/b.pyc', Buffer.from('x')), SyncPathError);
  assert.throws(() => journal.remove('export/repomix-output.xml', { base: null }), SyncPathError);
  assert.equal(journal.read('export/repomix-output.xml'), null);
  journal.close();
});

test('Journal: neues Muster löscht auf Geräten nichts, wegfallendes bringt die Dateien zurück', () => {
  const { journal } = setup([]);
  const cursor = journal.cursor();
  assert.equal(journal.snapshot().files.length, 4);

  assert.equal(journal.setExclude(['*.xml']), true);
  assert.equal(journal.setExclude(['*.xml']), false);
  journal.scan();
  assert.ok(!journal.snapshot().files.some((f) => f.path.endsWith('.xml')));
  // Kein Grabstein für Geräte: die ausgeschlossene Datei bleibt dort liegen.
  assert.deepEqual(journal.changes(cursor).changes, []);

  const before = journal.cursor();
  journal.setExclude([]);
  journal.scan();
  const back = journal.changes(before).changes;
  assert.deepEqual(back.map((c) => [c.path, Boolean(c.hash)]), [['export/repomix-output.xml', true]]);
  journal.close();
});

test('Journal: Schattenbericht zeigt ausgeschlossene Pfade nicht', () => {
  const { journal } = setup([]);
  const dev = { id: 'mac', name: 'Mac' };
  journal.seen(dev);
  journal.report(dev, { compared: 3, diffs: [{ path: 'a/b.txt', kind: 'only_local' }, { path: 'x/__pycache__/y.pyc', kind: 'only_local' }] });
  assert.equal(journal.shadow()[0].diffs.length, 2);
  journal.setExclude(['__pycache__/']);
  assert.deepEqual(journal.shadow()[0].diffs.map((d) => d.path), ['a/b.txt']);
  // Ein Gerät, das die Liste noch nicht kennt, meldet sie weiter: zählt nicht.
  journal.report(dev, { compared: 3, diffs: [{ path: 'a/b.txt', kind: 'only_local' }, { path: 'x/__pycache__/z.pyc', kind: 'only_local' }] });
  assert.deepEqual(journal.shadow()[0].diffs.filter((d) => !d.resolvedAt).map((d) => d.path), ['a/b.txt']);
  journal.close();
});

async function serve(journal) {
  const tokens = createTokenStore({});
  const syncHttp = createSyncHttp({ tokens, journal, logger: quiet });
  const server = http.createServer((req, res) => syncHttp.handle(req, res, new URL(req.url, 'http://localhost')));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const device = (name, files = {}) => {
    const token = tokens.create(name, 'sync').token;
    let clock = 1_000;
    const mem = new Map(Object.entries(files).map(([p, t]) => [p, { data: Buffer.from(t), mtime: (clock += 1) }]));
    const fs = {
      list: async () => [...mem].map(([path, f]) => ({ path, size: f.data.length, mtime: f.mtime })),
      stat: async (p) => (mem.has(p) ? { size: mem.get(p).data.length, mtime: mem.get(p).mtime } : null),
      read: async (p) => mem.get(p).data,
      write: async (p, d, mtime) => void mem.set(p, { data: Buffer.from(d), mtime: mtime ?? (clock += 1) }),
      remove: async (p) => void mem.delete(p),
    };
    const request = async (method, path, params = {}, body) => {
      const r = await fetch(`${base}${path}?${new URLSearchParams(params)}`, { method, headers: { authorization: `Bearer ${token}` }, body });
      return { status: r.status, headers: Object.fromEntries(r.headers), body: await r.arrayBuffer() };
    };
    const state = {};
    const compareState = {};
    return {
      mem,
      state,
      sync: () => plugin.createSyncEngine({ fs, api: plugin.createApi(request), state }).sync(),
      compare: () => plugin.createCompare({ fs, api: plugin.createApi(request), state: compareState }).compare(),
    };
  };
  return { device, close: () => server.close() };
}

test('Plugin: Ausgeschlossenes geht weder hoch noch runter, eine neue Liste gleicht komplett ab', async () => {
  const { vault, journal } = setup(['__pycache__/']);
  const srv = await serve(journal);
  try {
    const mac = srv.device('Mac', { 'Mac.md': 'mac\n', 'lokal/__pycache__/m.pyc': 'pyc', 'tmp/cache.bin': 'bin' });
    const s = await mac.sync();
    assert.deepEqual(s.problems, []);
    assert.equal(existsSync(join(vault, 'Mac.md')), true);
    assert.equal(existsSync(join(vault, 'lokal/__pycache__/m.pyc')), false);
    assert.equal(mac.mem.has('skripte/__pycache__/run.cpython-312.pyc'), false);
    assert.equal(mac.mem.has('skripte/run.py'), true);
    assert.deepEqual(mac.state.exclude, ['__pycache__/']);

    // Neues Muster: nichts wird gelöscht, weder hier noch auf dem Server-Ordner.
    journal.setExclude(['__pycache__/', 'tmp/']);
    journal.scan();
    mac.mem.set('tmp/cache.bin', { data: Buffer.from('neu'), mtime: 9_999 });
    assert.deepEqual((await mac.sync()).problems, []);
    assert.deepEqual(mac.state.exclude, ['__pycache__/', 'tmp/']);
    assert.equal(mac.mem.get('tmp/cache.bin').data.toString(), 'neu');
    assert.equal(existsSync(join(vault, 'tmp/cache.bin')), true);

    // Muster fällt weg: die Datei vom Server kommt an.
    journal.setExclude([]);
    journal.scan();
    await mac.sync();
    assert.equal(mac.mem.get('skripte/__pycache__/run.cpython-312.pyc').data.toString(), '\u0000pyc');
  } finally {
    srv.close();
    journal.close();
  }
});

test('Plugin: Vergleich meldet Ausgeschlossenes nicht', async () => {
  const { journal } = setup(['__pycache__/', '*.xml']);
  const srv = await serve(journal);
  try {
    const mac = srv.device('Mac', { 'Notiz.md': '# Notiz\n', 'skripte/run.py': 'print(1)\n', 'lokal/__pycache__/m.pyc': 'pyc', 'lokal/a.xml': '<a/>' });
    const r = await mac.compare();
    assert.deepEqual(r.diffs, []);
    assert.equal(r.compared, 2);
  } finally {
    srv.close();
    journal.close();
  }
});

test('Umschalter: die Liste gilt für den laufenden und für später gestartete Journale', async () => {
  const vault = tmp('excl-switch-');
  const d = tmp('excl-switch-data-');
  put(vault, 'a.md', 'a\n');
  put(vault, 'b.pyc', 'x');
  const watch = () => ({ close() {}, on() {} });
  const sw = createSyncSwitch({ kind: 'none', shadow: true, exclude: ['*.pyc'], vaultPath: vault, dataDir: d, logger: quiet, watch });
  sw.start({ onChanges() {} });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sw.journal.snapshot().files.map((f) => f.path), ['a.md']);
  sw.setExclude([]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sw.journal.snapshot().files.map((f) => f.path), ['a.md', 'b.pyc']);
  sw.setExclude(['*.md']);
  sw.switchTo('none', { shadow: false });
  sw.switchTo('none', { shadow: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sw.journal.exclude(), ['*.md']);
  sw.stop();
});
