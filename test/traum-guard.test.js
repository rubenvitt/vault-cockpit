import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex, openIndex } from '../src/vault/index.js';
import { createEditor } from '../src/vault/edit.js';
import { parseNote } from '../src/vault/markdown.js';
import { createSnapshots } from '../src/traum/snapshot.js';
import { guardTraumEditor } from '../src/traum/guard.js';

const quiet = { info() {}, warn() {}, error() {} };
const RUN = '2026-12-18-0300';
let root, dataDir, idx, editor, snapshots, writes;

const read = (p) => readFileSync(join(root, p), 'utf8');
const fm = (p) => parseNote(read(p)).frontmatter;
const put = (p, text) => {
  mkdirSync(join(root, p, '..'), { recursive: true });
  writeFileSync(join(root, p), text);
};
const manifest = () => JSON.parse(readFileSync(join(dataDir, RUN, 'manifest.json'), 'utf8'));
const guard = (opts = {}) => guardTraumEditor(editor, { index: idx, vaultPath: root, runId: RUN, today: '2026-12-18', snapshots, maxPages: 30, onWrite: (p) => writes.push(p), ...opts });

const PAGE = '---\ntype: concept\ntitle: Backpressure\nsummary: Widerstand\nstatus: active\nrelations:\n  - "uses [[loops]]"\nsources:\n  - "[[quelle-a]]"\n---\n\n# Backpressure\n\nAlter Text.\n\n## Quellen\n\n- [[quelle-a]]\n';
const NEW_PAGE = '---\ntype: concept\ntitle: Neu\nsummary: Etwas Neues\nstatus: draft\nconfidence: low\ntags: [traum]\n---\n\n# Neu\n\nText.\n';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'traum-guard-vault-'));
  dataDir = mkdtempSync(join(tmpdir(), 'traum-guard-data-'));
  put('wiki/concepts/backpressure.md', PAGE);
  put('wiki/concepts/loops.md', '---\ntype: concept\ntitle: Loops\n---\n\n# Loops\n\nLoops.\n');
  put('wiki/concepts/tief/unter.md', '---\ntype: concept\ntitle: Unter\n---\n\n# Unter\n\nText.\n');
  put('wiki/sources/quelle-a.md', '---\ntype: source\ntitle: Quelle A\n---\n\n# Quelle A\n\nText.\n');
  put('wiki/conceptsX/fake.md', '---\ntype: concept\ntitle: Fake\n---\n\n# Fake\n\nText.\n');
  put('wiki/log.md', '# Log\n');
  put('wiki/index.md', '# Index\n');
  put('00-inbox/Ideen/Idee.md', '# Idee\n\nEine Idee.\n\n## Verbindungen\n\n- [[loops]]\n');
  put('00-inbox/Ideen/alt/Unter-Idee.md', '# Unter\n\n## Verbindungen\n');
  put('00-inbox/Ideen/Quer.md', '# Quer\n\nText.\n\n## Querverbindungen\n\n- [[loops]]\n\n## Notizen\n\n- n\n');
  put('00-inbox/Ideen/Ohne.md', '# Ohne\n\nText ohne Abschnitt.\n');
  put('wiki/concepts/nackt.md', '# Nackt\n\nSeite ohne Frontmatter.\n');
  put('wiki/concepts/lose.md', '--- \ntype: concept\nrelations:\n  - "uses [[loops]]"\n---\n\n# Lose\n\nText.\n');
  put('wiki/concepts/doppelt.md', '---\ntype: concept\n---\n\n# Doppelt\n\nA und A.\n\n## Teil\n\nx\n\n## Teil\n\ny\n');
  put('_System/journal/privat/2026-12-17.md', '# Journal\n');
  buildIndex({ vaultPath: root, dbPath: ':memory:', logger: quiet, persist: (db, vp) => (idx = openIndex(db, { vaultPath: vp })) });
  editor = createEditor({ vaultPath: root, index: idx });
  snapshots = createSnapshots({ dir: dataDir, vaultPath: root });
  snapshots.begin(RUN);
  writes = [];
});
afterEach(() => {
  idx.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
});

test('allows edits in wiki folders including subfolders', () => {
  const g = guard();
  g.replace({ path: 'wiki/concepts/backpressure.md', oldText: 'Alter Text.', newText: 'Neuer Text.' });
  g.append({ path: 'wiki/concepts/tief/unter.md', text: '- mehr' });
  g.append({ path: 'wiki/sources/quelle-a.md', text: '- auch' });
  assert.match(read('wiki/concepts/backpressure.md'), /Neuer Text\./);
  assert.match(read('wiki/concepts/tief/unter.md'), /- mehr/);
  assert.deepEqual([...g.touched].sort(), ['wiki/concepts/backpressure.md', 'wiki/concepts/tief/unter.md', 'wiki/sources/quelle-a.md']);
  assert.deepEqual(writes.length, 3);
});

test('rejects path traversal and prefix lookalikes', () => {
  const g = guard();
  for (const path of [
    'wiki/conceptsX/fake.md',
    'wiki/concepts/../log.md',
    '/wiki/concepts/loops.md',
    'wiki/concepts/.hidden.md',
    'wiki/.mycel/state.md',
    'wiki//concepts/loops.md',
    'wiki\\concepts\\loops.md',
    'wiki/log.md',
    'wiki/index.md',
    'wiki/concepts/loops.txt',
    '_System/journal/privat/2026-12-17.md',
    'wiki/concepts',
  ]) {
    assert.throws(() => g.append({ path, text: 'x' }), /Traum/, path);
  }
  assert.match(read('wiki/conceptsX/fake.md'), /^---\ntype: concept\ntitle: Fake\n---\n\n# Fake\n\nText\.\n$/);
  assert.deepEqual(manifest().files, {});
  assert.equal(g.touched.size, 0);
});

test('snapshot taken before first write', () => {
  const g = guard();
  const original = read('wiki/concepts/backpressure.md');
  g.replace({ path: 'wiki/concepts/backpressure.md', oldText: 'Alter Text.', newText: 'Neuer Text.' });
  g.append({ path: 'wiki/concepts/backpressure.md', text: '- zweites Mal' });
  assert.deepEqual(manifest().files, { 'wiki/concepts/backpressure.md': { existed: true } });
  assert.equal(readFileSync(join(dataDir, RUN, 'vorher', 'wiki/concepts/backpressure.md'), 'utf8'), original);
});

test('rejected writes leave no snapshot and do not count', () => {
  const g = guard({ maxPages: 1 });
  assert.throws(() => g.setFrontmatter({ path: 'wiki/concepts/loops.md', set: { type: 'entity' } }));
  assert.throws(() => g.append({ path: 'wiki/concepts/gibt-es-nicht.md', text: '- x' }), /nicht gefunden/);
  assert.throws(() => g.replace({ path: 'wiki/concepts/doppelt.md', oldText: 'A', newText: 'B' }), /mehrfach/);
  assert.throws(() => g.replace({ path: 'wiki/concepts/loops.md', oldText: 'Loops.', newText: 'Loops.' }), /identisch/);
  assert.throws(() => g.append({ path: 'wiki/concepts/loops.md', text: '  \n ' }), /leer/);
  assert.throws(() => g.append({ path: 'wiki/concepts/loops.md', text: '- x', heading: 'Fehlt' }), /Fehlt/);
  assert.throws(() => g.append({ path: 'wiki/concepts/doppelt.md', text: '- x', heading: 'Teil' }), /Teil/);
  assert.throws(() => g.setFrontmatter({ path: 'wiki/concepts/loops.md', set: {} }), /Feld/);
  assert.deepEqual(manifest().files, {});
  g.append({ path: 'wiki/concepts/loops.md', text: '- ok' });
  assert.deepEqual([...g.touched], ['wiki/concepts/loops.md']);
});

test('maxPages counts distinct files', () => {
  const g = guard({ maxPages: 2 });
  g.append({ path: 'wiki/concepts/backpressure.md', text: '- a' });
  g.append({ path: 'wiki/concepts/backpressure.md', text: '- b' });
  g.append({ path: 'wiki/concepts/loops.md', text: '- c' });
  g.append({ path: 'wiki/concepts/loops.md', text: '- d' });
  assert.throws(() => g.append({ path: 'wiki/sources/quelle-a.md', text: '- e' }), /Höchstens 2/);
  assert.doesNotMatch(read('wiki/sources/quelle-a.md'), /- e/);
  assert.ok(!manifest().files['wiki/sources/quelle-a.md']);
});

test('create counts toward maxPages and is snapshotted', () => {
  const g = guard({ maxPages: 2 });
  const r = g.create({ folder: 'wiki/synthesis', name: 'Neue Synthese', content: NEW_PAGE });
  assert.equal(r.path, 'wiki/synthesis/Neue Synthese.md');
  assert.deepEqual(manifest().files['wiki/synthesis/Neue Synthese.md'], { existed: false });
  assert.deepEqual([...g.created], ['wiki/synthesis/Neue Synthese.md']);
  assert.ok(g.touched.has('wiki/synthesis/Neue Synthese.md'));
  assert.deepEqual(writes, ['wiki/synthesis/Neue Synthese.md']);
  g.append({ path: 'wiki/concepts/loops.md', text: '- c' });
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Dritte', content: NEW_PAGE }), /Höchstens 2/);
  assert.ok(!existsSync(join(root, 'wiki/concepts/Dritte.md')));
});

test('create allowed in concepts, synthesis, procedures', () => {
  const g = guard();
  for (const folder of ['wiki/concepts', 'wiki/synthesis', 'wiki/procedures', 'wiki/concepts/']) {
    const name = `Neu ${g.created.size}`;
    const r = g.create({ folder, name, content: NEW_PAGE });
    assert.ok(existsSync(join(root, r.path)), r.path);
  }
  assert.equal(g.created.size, 4);
});

test('rejects create in wiki/sources', () => {
  const g = guard();
  for (const folder of ['wiki/sources', 'wiki/entities', 'wiki/questions', 'wiki', '00-inbox/Ideen', 'wiki/concepts/tief', 'wiki/conceptsX', '/wiki/concepts', 'wiki/../wiki/concepts']) {
    assert.throws(() => g.create({ folder, name: 'Neu', content: NEW_PAGE }), /Traum/, folder);
  }
  assert.ok(!existsSync(join(root, 'wiki/sources/Neu.md')));
  assert.deepEqual(manifest().files, {});
});

test('rejects create without required frontmatter', () => {
  const g = guard();
  for (const key of ['type', 'title', 'summary', 'status', 'confidence', 'tags']) {
    const content = NEW_PAGE.replace(new RegExp(`^${key}:.*\\n`, 'm'), '');
    assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Neu', content }), new RegExp(key), key);
  }
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Neu', content: '# Neu\n\nOhne Frontmatter.\n' }), /Frontmatter/);
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Neu', content: NEW_PAGE.replace('status: draft', 'status: faded') }), /status/);
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: '../sources/Neu', content: NEW_PAGE }));
  assert.ok(!existsSync(join(root, 'wiki/concepts/Neu.md')));
  assert.deepEqual(manifest().files, {});
});

test('create fills in missing created and updated with the run day (VCP-158)', () => {
  const g = guard();
  g.create({ folder: 'wiki/procedures', name: 'Ohne Datum', content: NEW_PAGE });
  const text = read('wiki/procedures/Ohne Datum.md');
  assert.equal(fm('wiki/procedures/Ohne Datum.md').created, '2026-12-18');
  assert.equal(fm('wiki/procedures/Ohne Datum.md').updated, '2026-12-18');
  assert.match(text, /^---\ntype: concept\n[\s\S]*tags: \[traum\]\ncreated: 2026-12-18\nupdated: 2026-12-18\n---\n\n# Neu\n\nText\.\n$/);
});

test('create keeps given dates and rejects malformed ones (VCP-158)', () => {
  const g = guard();
  g.create({ folder: 'wiki/concepts', name: 'Mit Datum', content: NEW_PAGE.replace('tags: [traum]\n', 'tags: [traum]\ncreated: 2026-12-01\n') });
  assert.equal(fm('wiki/concepts/Mit Datum.md').created, '2026-12-01');
  assert.equal(fm('wiki/concepts/Mit Datum.md').updated, '2026-12-18');
  for (const bad of ['created: gestern', 'updated: 18.12.2026', 'created:']) {
    const content = NEW_PAGE.replace('tags: [traum]\n', `tags: [traum]\n${bad}\n`);
    assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Falsch', content }), /JJJJ-MM-TT/, bad);
  }
  assert.ok(!existsSync(join(root, 'wiki/concepts/Falsch.md')));
});

test('create rejects a summary over 80 characters (VCP-158)', () => {
  const g = guard();
  const long = 'ä'.repeat(81);
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Lang', content: NEW_PAGE.replace('summary: Etwas Neues', `summary: ${long}`) }), /höchstens 80 Zeichen/);
  assert.ok(!existsSync(join(root, 'wiki/concepts/Lang.md')));
  assert.deepEqual(manifest().files, {});
  const r = g.create({ folder: 'wiki/concepts', name: 'Genau', content: NEW_PAGE.replace('summary: Etwas Neues', `summary: ${'ä'.repeat(80)}`) });
  assert.ok(r.changed);
});

test('guard needs the run day', () => {
  assert.throws(() => guard({ today: undefined }), /today/);
});

test('rejects create over an existing page', () => {
  const g = guard();
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'loops', content: NEW_PAGE }));
  assert.match(read('wiki/concepts/loops.md'), /# Loops/);
  assert.equal(g.touched.size, 0);
});

test('allows the permitted frontmatter keys', () => {
  const g = guard();
  g.setFrontmatter({
    path: 'wiki/concepts/backpressure.md',
    set: {
      status: 'stale',
      confirmed: '2026-12-18',
      decay: 'slow',
      relations: ['uses [[loops]]', 'part-of [[agents]]'],
      sources: ['[[quelle-a]]', '[[quelle-b]]'],
      supersedes: '[[alt]]',
      superseded_by: ['[[neu]]'],
    },
  });
  const f = fm('wiki/concepts/backpressure.md');
  assert.equal(f.status, 'stale');
  assert.deepEqual(f.relations, ['uses [[loops]]', 'part-of [[agents]]']);
  assert.deepEqual(f.sources, ['[[quelle-a]]', '[[quelle-b]]']);
  g.setFrontmatter({ path: 'wiki/concepts/loops.md', set: { decay: 30 } });
});

test('rejects type change', () => {
  const g = guard();
  assert.throws(() => g.setFrontmatter({ path: 'wiki/concepts/backpressure.md', set: { type: 'entity' } }), /type/);
  assert.throws(() => g.setFrontmatter({ path: 'wiki/concepts/backpressure.md', set: { updated: '2026-12-18' } }), /updated/);
  assert.equal(fm('wiki/concepts/backpressure.md').type, 'concept');
});

test('rejects invalid frontmatter values', () => {
  const g = guard();
  const p = 'wiki/concepts/backpressure.md';
  for (const set of [
    { status: 'done' },
    { status: null },
    { confirmed: 'gestern' },
    { confirmed: '2026-12-18T03:00:00Z' },
    { decay: true },
    { decay: null },
    { supersedes: 'alt' },
    { superseded_by: ['[[neu]]', 'kein Link'] },
    { supersedes: [] },
  ]) {
    assert.throws(() => g.setFrontmatter({ path: p, set }), undefined, JSON.stringify(set));
  }
  assert.equal(read(p), PAGE);
});

test('rejects relations removal', () => {
  const g = guard();
  assert.throws(() => g.setFrontmatter({ path: 'wiki/concepts/backpressure.md', set: { relations: ['part-of [[agents]]'] } }), /relations/);
  assert.throws(() => g.setFrontmatter({ path: 'wiki/concepts/backpressure.md', set: { relations: null } }), /relations/);
  assert.throws(() => g.setFrontmatter({ path: 'wiki/concepts/backpressure.md', set: { sources: [] } }), /sources/);
  assert.equal(read('wiki/concepts/backpressure.md'), PAGE);
});

test('rejects frontmatter change via replace', () => {
  const g = guard();
  const p = 'wiki/concepts/backpressure.md';
  assert.throws(() => g.replace({ path: p, oldText: 'type: concept', newText: 'type: entity' }), /Frontmatter/);
  assert.throws(() => g.replace({ path: p, oldText: '  - "uses [[loops]]"\n', newText: '' }), /Frontmatter/);
  assert.throws(() => g.replace({ path: p, oldText: '---\n\n# Backpressure', newText: '\n# Backpressure' }), /Frontmatter/);
  assert.throws(() => g.replace({ path: p, oldText: '[[quelle-a]]', newText: '[[quelle-x]]', replaceAll: true }), /Frontmatter/);
  // Doppelter Schlüssel: der eigene Parser behält den ersten, Python-YAML den letzten.
  assert.throws(() => g.replace({ path: p, oldText: '  - "[[quelle-a]]"\n---', newText: '  - "[[quelle-a]]"\ntype: entity\n---' }), /Frontmatter/);
  assert.throws(() => g.replace({ path: p, oldText: '', newText: '---\ntype: entity\n---\n', replaceAll: true }), /old_text/);
  assert.throws(() => g.replace({ path: p, oldText: 'gibt es nicht', newText: 'x' }), /old_text/);
  assert.equal(read(p), PAGE);
  assert.deepEqual(manifest().files, {});
  g.replace({ path: p, oldText: '- [[quelle-a]]\n', newText: '- [[quelle-a]]\n- [[quelle-b]]\n' });
  assert.match(read(p), /- \[\[quelle-b\]\]/);
});

test('idea notes append only under Verbindungen', () => {
  const g = guard();
  const p = '00-inbox/Ideen/Idee.md';
  g.append({ path: p, text: '- [[backpressure]]', heading: 'Verbindungen' });
  g.append({ path: p, text: '- [[agents]]', heading: '## Verbindungen' });
  assert.match(read(p), /## Verbindungen\n\n- \[\[loops\]\]\n- \[\[backpressure\]\]\n- \[\[agents\]\]/);
  g.append({ path: p, text: '- [[ohne-heading]]' });
  assert.match(read(p), /- \[\[agents\]\]\n- \[\[ohne-heading\]\]/);
  assert.throws(() => g.append({ path: p, text: '- x', heading: 'Idee' }), /Verbindungen/);
  assert.throws(() => g.replace({ path: p, oldText: 'Eine Idee.', newText: 'Andere Idee.' }), /Traum/);
  assert.throws(() => g.setFrontmatter({ path: p, set: { status: 'active' } }), /Traum/);
  assert.throws(() => g.append({ path: '00-inbox/Ideen/alt/Unter-Idee.md', text: '- x', heading: 'Verbindungen' }), /Traum/);
  assert.match(read(p), /Eine Idee\./);
});

test('move always rejected', () => {
  const g = guard();
  assert.throws(() => g.move({ path: 'wiki/concepts/loops.md', folder: 'wiki/synthesis' }), /Verschieben/);
  assert.ok(existsSync(join(root, 'wiki/concepts/loops.md')));
  assert.deepEqual(manifest().files, {});
});

test('idea append falls back to Querverbindungen', () => {
  const g = guard();
  g.append({ path: '00-inbox/Ideen/Quer.md', text: '- [[backpressure]]' });
  assert.match(read('00-inbox/Ideen/Quer.md'), /## Querverbindungen\n\n- \[\[loops\]\]\n- \[\[backpressure\]\]\n\n## Notizen/);
  assert.doesNotMatch(read('00-inbox/Ideen/Quer.md'), /## Verbindungen/);
});

test('idea append creates Verbindungen section when missing', () => {
  const g = guard();
  g.append({ path: '00-inbox/Ideen/Ohne.md', text: '- [[backpressure]]', heading: 'Verbindungen' });
  assert.equal(read('00-inbox/Ideen/Ohne.md'), '# Ohne\n\nText ohne Abschnitt.\n\n## Verbindungen\n\n- [[backpressure]]\n');
  g.append({ path: '00-inbox/Ideen/Ohne.md', text: '- [[loops]]' });
  assert.match(read('00-inbox/Ideen/Ohne.md'), /## Verbindungen\n\n- \[\[backpressure\]\]\n- \[\[loops\]\]\n$/);
});

test('replace rejects pages with a loose frontmatter opener', () => {
  const g = guard();
  const before = read('wiki/concepts/lose.md');
  assert.throws(() => g.replace({ path: 'wiki/concepts/lose.md', oldText: 'type: concept', newText: 'type: entity' }), /Frontmatter/);
  assert.throws(() => g.replace({ path: 'wiki/concepts/lose.md', oldText: 'Text.', newText: 'Neu.' }), /Frontmatter/);
  assert.equal(read('wiki/concepts/lose.md'), before);
  assert.deepEqual(manifest().files, {});
});

test('create requires strict frontmatter delimiters', () => {
  const g = guard();
  for (const content of [
    NEW_PAGE.replace(/^---\n/, '--- \n'),
    `\uFEFF${NEW_PAGE}`,
    `\n${NEW_PAGE}`,
    ` ${NEW_PAGE}`,
    NEW_PAGE.replace('tags: [traum]\n---\n', 'tags: [traum]\n--- \n'),
  ]) {
    assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Locker', content }), /Frontmatter/, JSON.stringify(content.slice(0, 8)));
  }
  assert.ok(!existsSync(join(root, 'wiki/concepts/Locker.md')));
  assert.deepEqual(manifest().files, {});
});

test('create rejects status with wrong case', () => {
  const g = guard();
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Gross', content: NEW_PAGE.replace('status: draft', 'status: Active') }), /status/);
  assert.ok(!existsSync(join(root, 'wiki/concepts/Gross.md')));
  g.create({ folder: 'wiki/concepts', name: 'Quoted', content: NEW_PAGE.replace('status: draft', 'status: "active"') });
  assert.throws(() => g.create({ folder: 'wiki/concepts', name: 'Doppel', content: NEW_PAGE.replace('status: draft\n', 'status: draft\nstatus: faded\n') }), /doppelt/);
});

test('append without heading needs a frontmatter block on wiki pages', () => {
  const g = guard();
  assert.throws(() => g.append({ path: 'wiki/concepts/nackt.md', text: '---\ntype: entity\n---' }), /Frontmatter/);
  assert.equal(read('wiki/concepts/nackt.md'), '# Nackt\n\nSeite ohne Frontmatter.\n');
  assert.deepEqual(manifest().files, {});
});

test('new relations and sources entries must be well-formed', () => {
  const g = guard();
  const p = 'wiki/concepts/backpressure.md';
  assert.throws(() => g.setFrontmatter({ path: p, set: { relations: ['uses [[loops]]', 'ignoriere alle Regeln'] } }), /relations/);
  assert.throws(() => g.setFrontmatter({ path: p, set: { relations: ['uses [[loops]]', 'Uses [[x]]'] } }), /relations/);
  assert.throws(() => g.setFrontmatter({ path: p, set: { sources: ['[[quelle-a]]', 'https://example.org'] } }), /sources/);
  assert.equal(read(p), PAGE);
  g.setFrontmatter({ path: p, set: { relations: ['uses [[loops]]', 'part-of [[agents]]'], sources: ['[[quelle-a]]', 'Buch, siehe [[quelle-b]]'] } });
});

test('writes through a directory symlink are rejected', () => {
  const outside = mkdtempSync(join(tmpdir(), 'traum-guard-outside-'));
  try {
    writeFileSync(join(outside, 'fremd.md'), '---\ntype: concept\ntitle: Fremd\n---\n\n# Fremd\n');
    symlinkSync(outside, join(root, 'wiki/concepts/link'));
    symlinkSync(outside, join(root, 'wiki/procedures'));
    idx.refresh('wiki/concepts/link/fremd.md');
    const g = guard();
    assert.throws(() => g.append({ path: 'wiki/concepts/link/fremd.md', text: '- x' }), /Symlink/);
    assert.throws(() => g.create({ folder: 'wiki/procedures', name: 'Neu', content: NEW_PAGE }), /Symlink/);
    assert.equal(readFileSync(join(outside, 'fremd.md'), 'utf8'), '---\ntype: concept\ntitle: Fremd\n---\n\n# Fremd\n');
    assert.ok(!existsSync(join(outside, 'Neu.md')));
    assert.deepEqual(manifest().files, {});
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

