import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex, openIndex } from '../src/vault/index.js';
import { createTraumState } from '../src/traum/state.js';
import { collectInput, renderPackage } from '../src/traum/collect.js';
import { parsePolicy } from '../src/traum/policy.js';

const quiet = { info() {}, warn() {}, error() {} };
const rules = parsePolicy('## Deny-Begriffe\n\nGeheimkunde, Projektx\n');
let root, idx, state;

const put = (p, text) => { mkdirSync(join(root, p, '..'), { recursive: true }); writeFileSync(join(root, p), text); };
const block = (start, title, { session = 's1', project = 'P', insight = '', open = '' } = {}) =>
  `### ${start} · ${title}\n\n- **Projekt:** ${project} · **Session:** \`${session}\` · auto\n` +
  (insight ? `- 💡 **Erkenntnis:** ${insight}\n` : '') + (open ? `- ⏳ **Offen:** ${open}\n` : '') + '\n';
const day = (sphere, d, ...blocks) => put(`_System/journal/${sphere}/${d}.md`, `# ${d}\n\n${blocks.join('')}`);
const mkState = () => createTraumState({ file: join(root, '..', `st-${Math.random()}.json`) });
const run = (o = {}) => collectInput({
  vaultPath: root, index: idx, search: async () => [], state, rules, today: '2026-12-18', quota: 2,
  includeConflicts: false, lint: async () => ({ conflicts: [], drafts: [] }), ...o,
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'traum-collect-'));
  put('wiki/concepts/loops.md', '---\ntype: concept\ntitle: Loops\n---\n\n# Loops\n');
  state = mkState();
  state.setFirstRunDay('2026-01-01');
});
afterEach(() => { idx?.close(); idx = null; rmSync(root, { recursive: true, force: true }); });
const build = () => buildIndex({ vaultPath: root, dbPath: ':memory:', logger: quiet, persist: (db, vp) => (idx = openIndex(db, { vaultPath: vp })) });

test('collect takes new days fully and backlog up to quota oldest first', async () => {
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-16', '2026-12-17']) {
    day('privat', d, block('09:00', 'a'), block('10:00', 'b', { session: 's2' }));
  }
  build();
  state.setLastRun('2026-12-16T03:00:00.000Z'); // neue Tage: ab dem 16.
  const pkg = await run({ quota: 3 }); // Deckel 6: 4 frische und 2 aus dem Rückstau
  const ids = pkg.entries.map((e) => e.id);
  assert.equal(ids.filter((i) => /2026-12-1[67]/.test(i)).length, 4); // vollständig
  assert.deepEqual(ids.filter((i) => /2026-12-0/.test(i)), ['privat/2026-12-01/s1/09:00', 'privat/2026-12-01/s2/10:00']);
  assert.equal(pkg.stats.pendingBacklog, 4);
});

test('collect skips already processed entry unless hash changed', async () => {
  day('privat', '2026-12-10', block('09:00', 'a'));
  build();
  const first = await run();
  state.markDone(first.entries);
  assert.equal((await run()).entries.length, 0);
  day('privat', '2026-12-10', block('09:00', 'a geändert'));
  assert.equal((await run()).entries.length, 1);
});

test('work entry denied is counted not passed', async () => {
  day('arbeit', '2026-12-10', block('09:00', 'Geheimkunde Workshop'), block('10:00', 'Retro', { session: 's2', project: 'Intern', insight: 'Kleine Schritte helfen' }));
  build();
  const pkg = await run();
  assert.equal(pkg.stats.deniedWork, 1);
  assert.deepEqual(pkg.entries.map((e) => e.title), ['Retro']);
  assert.equal(pkg.entries[0].project, null);
});

test('denied work entry is marked done and counted', async () => {
  day('arbeit', '2026-12-10', block('09:00', 'Projektx Kickoff'));
  build();
  const pkg = await run();
  assert.equal(pkg.stats.deniedWork, 1);
  assert.equal(pkg.denied.length, 1);
  assert.deepEqual(Object.keys(pkg.denied[0]).sort(), ['hash', 'id']); // kein Inhalt
  state.markDone(pkg.denied); // wie B8 nach dem Lauf
  const again = await run();
  assert.equal(again.stats.deniedWork, 0);
  assert.equal(again.entries.length, 0);
});

test('aborted run loses nothing', async () => {
  state.setFirstRunDay('2026-12-01');
  day('arbeit', '2026-12-10', block('09:00', 'Projektx Kickoff'));
  for (let i = 1; i <= 3; i++) day('privat', `2026-11-0${i}`, block('09:00', `t${i}`, { open: `o${i}` }));
  build();
  const a = await run({ quota: 2 });
  const b = await run({ quota: 2 }); // nichts committet
  assert.deepEqual(b.denied, a.denied);
  assert.equal(a.denied.length, 1);
  assert.deepEqual(b.legacyOpen.map((o) => o.text), a.legacyOpen.map((o) => o.text));
  assert.deepEqual(b.entries.map((e) => e.id), a.entries.map((e) => e.id));
  assert.equal(a.legacyOpen.length, 2);
});

test('first run takes yesterday fully and older history only up to quota', async () => {
  for (let i = 1; i <= 5; i++) day('privat', `2026-12-0${i}`, block('09:00', `t${i}`));
  day('privat', '2026-12-17', block('09:00', 'g1'), block('10:00', 'g2', { session: 's2' }), block('11:00', 'g3', { session: 's3' }));
  build();
  const pkg = await run({ quota: 3 }); // Deckel 6 lässt der Quote vollen Platz
  assert.deepEqual(pkg.entries.map((e) => e.day), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-17', '2026-12-17', '2026-12-17']);
  assert.equal(pkg.stats.pendingBacklog, 2);
});

test('drafts are offered oldest first', async () => {
  build();
  const drafts = Array.from({ length: 12 }, (_, i) => ({ page: `d${i}`, tage: 31 + i }));
  const pkg = await run({ lint: async () => ({ conflicts: [], drafts }) });
  assert.equal(pkg.drafts.length, 10);
  assert.deepEqual(pkg.drafts.map((d) => d.tage), [42, 41, 40, 39, 38, 37, 36, 35, 34, 33]);
});

test('unparsed entries are passed through and counted', async () => {
  put('_System/journal/privat/2026-12-10.md', '# J\n\n### Freitext ohne Zeit\n\nirgendwas\n');
  build();
  const pkg = await run();
  assert.equal(pkg.entries.length, 1);
  assert.equal(pkg.entries[0].kind, 'unparsed');
  assert.equal(pkg.stats.unparsed, 1);
});

test('open item due after 14 days, legacy only if already old on first run', async () => {
  state.setFirstRunDay('2026-12-10');
  day('privat', '2026-11-20', block('09:00', 'alt', { open: 'Altlast' }));
  day('privat', '2026-12-03', block('09:00', 'fällig', { open: 'Fällig' })); // vor firstRunDay, aber jünger als 14 Tage dort
  day('privat', '2026-12-16', block('09:00', 'frisch', { open: 'Frisch' }));
  build();
  const pkg = await run({ quota: 5 });
  assert.deepEqual(pkg.openDue.map((o) => o.text), ['Altlast', 'Fällig'].filter((t) => t === 'Fällig'));
  assert.deepEqual(pkg.legacyOpen.map((o) => o.text), ['Altlast']);
  assert.equal(pkg.openDue[0].id, 'privat/2026-12-03/s1/09:00#o0');
  assert.equal(state.openItems().find((o) => o.text === 'Altlast').status, 'altbestand');
  assert.equal(state.openItems().find((o) => o.text === 'Fällig').status, 'offen');
});

test('legacy open items are emitted once in quota batches', async () => {
  state.setFirstRunDay('2026-12-01');
  for (let i = 1; i <= 5; i++) day('privat', `2026-11-0${i}`, block('09:00', `t${i}`, { open: `o${i}` }));
  build();
  const seen = [];
  for (let n = 0; n < 4; n++) {
    const pkg = await run({ quota: 2 });
    seen.push(pkg.legacyOpen.map((o) => o.text));
    state.markDone(pkg.entries); // wie B8 nach erfolgreichem Lauf
    state.markLegacyEmitted(pkg.legacyOpen.map((o) => o.id));
  }
  assert.deepEqual(seen, [['o1', 'o2'], ['o3', 'o4'], ['o5'], []]);
});

test('first run day is set to today when unset', async () => {
  state = createTraumState({ file: join(root, '..', 'fresh.json') });
  build();
  await run();
  assert.equal(state.firstRunDay(), '2026-12-18');
});

test('conflicts omitted when includeConflicts false', async () => {
  build();
  const lint = async () => ({ conflicts: [{ page: 'a', other: 'b' }], drafts: [{ page: 'd', tage: 40 }] });
  assert.deepEqual((await run({ lint })).conflicts, []);
  const on = await run({ lint, includeConflicts: true });
  assert.equal(on.conflicts.length, 1);
  assert.equal(on.drafts.length, 1);
});

test('neighbours, clusters and ideas', async () => {
  day('privat', '2026-12-17',
    block('09:00', 'a', { insight: 'Backpressure Warteschlangen begrenzen' }),
    block('10:00', 'b', { session: 's2', insight: 'Backpressure Signalisierung Konsumenten' }));
  put('00-inbox/Ideen/Stau.md', '---\nstatus: liegt\n---\n\n# Backpressure Warteschlangen Stau\n');
  put('00-inbox/Ideen/Fertig.md', '---\nstatus: befoerdert\n---\n\n# Fertig\n');
  put('00-inbox/Ideen/Fern.md', '---\nstatus: neu\n---\n\n# Gärtnern\n');
  put('wiki/concepts/fremd.md', '---\ntype: concept\ntitle: Völlig anderes Thema\n---\n\n# Fremd\n');
  put('wiki/concepts/neu.md', '---\ntype: concept\ntitle: Backpressure Warteschlangen\nupdated: 2026-12-17\n---\n\n# Backpressure Warteschlangen\n');
  utimesSync(join(root, 'wiki/concepts/loops.md'), new Date('2026-01-01'), new Date('2026-01-01'));
  build();
  state.setLastRun('2026-12-16T03:00:00.000Z');
  const search = async (q) => (/Backpressure/i.test(q)
    ? [{ path: 'wiki/concepts/neu.md', title: 'Backpressure Warteschlangen', score: 1 }, { path: 'wiki/concepts/loops.md', title: 'Loops', score: 0.5 }, { path: 'wiki/concepts/fremd.md', title: 'Völlig anderes Thema', score: 0.3 }, { path: '00-inbox/Ideen/Stau.md', title: 'Stau', score: 0.4 }]
    : []);
  const pkg = await run({ search });
  assert.deepEqual(pkg.neighbours['privat/2026-12-17/s1/09:00'].map((n) => n.path), ['wiki/concepts/neu.md', 'wiki/concepts/loops.md', 'wiki/concepts/fremd.md']);
  assert.deepEqual(pkg.clusters, [['privat/2026-12-17/s1/09:00', 'privat/2026-12-17/s2/10:00']]);
  assert.deepEqual(pkg.ideas.map((i) => i.path), ['00-inbox/Ideen/Stau.md']);
  const near = pkg.ideas[0].near.map((n) => n.path);
  assert.ok(near.includes('wiki/concepts/neu.md'));
  assert.ok(!near.includes('wiki/concepts/fremd.md')); // geändert, aber ohne Wortüberlappung
  assert.ok(!near.includes('wiki/concepts/loops.md')); // Überlappung fehlt und alt
});

test('renderPackage contains no project for arbeit entries', async () => {
  day('arbeit', '2026-12-10', block('09:00', 'Retro', { project: 'GeheimProjektName', insight: 'Kleine Schritte', open: 'Nachfassen' }));
  day('privat', '2026-12-10', block('09:00', 'Privat', { project: 'Hobby' }));
  build();
  const text = renderPackage(await run());
  assert.match(text, /^<traum>/);
  assert.match(text, /<\/traum>\s*$/);
  assert.doesNotMatch(text, /GeheimProjektName/);
  assert.match(text, /Hobby/);
  assert.match(text, /arbeit\/2026-12-10\/s1\/09:00/); // id für „verarbeitet“
});

test('entries per run are capped at twice the quota with fresh first', async () => {
  day('privat', '2026-12-01', block('09:00', 'alt'));
  for (const d of ['2026-12-15', '2026-12-16', '2026-12-17']) day('privat', d, block('09:00', 'a'), block('10:00', 'b', { session: 's2' }));
  build();
  state.setLastRun('2026-12-15T03:00:00.000Z'); // 6 frische Einträge, Deckel 2 × 2 = 4
  const pkg = await run({ quota: 2 });
  assert.deepEqual(pkg.entries.map((e) => e.id), [
    'privat/2026-12-15/s1/09:00', 'privat/2026-12-15/s2/10:00', 'privat/2026-12-16/s1/09:00', 'privat/2026-12-16/s2/10:00',
  ], 'älteste frische zuerst, kein Rückstau mehr im Lauf');
  assert.equal(pkg.stats.pendingBacklog, 3, '2 frische und 1 alter warten');
  state.markDone(pkg.entries);
  state.setLastRun('2026-12-18T03:00:00.000Z');
  const next = await run({ quota: 2 });
  assert.deepEqual(next.entries.map((e) => e.id), ['privat/2026-12-01/s1/09:00', 'privat/2026-12-17/s1/09:00'], 'der Rest kommt über den Rückstau');
  assert.equal(next.stats.pendingBacklog, 1);
});

test('open points still open are offered for reconciliation', async () => {
  day('privat', '2026-11-20', block('09:00', 'fällig', { open: 'Fällig' }));
  for (let i = 1; i <= 9; i++) day('privat', `2026-12-0${i}`, block('09:00', `t${i}`, { open: `Punkt ${i}` }));
  build();
  state.setLastRun('2026-12-17T03:00:00.000Z');
  state.upsertOpen([{ id: 'privat/2026-12-12/sx/09:00#o0', entryId: 'x', sphere: 'privat', day: '2026-12-12', text: 'Schon gemeldet', status: 'gemeldet' }]);
  const pkg = await run({ quota: 20 });
  const texts = pkg.openActive.map((o) => o.text);
  assert.ok(texts.includes('Fällig'), 'fällige gehören dazu');
  assert.ok(texts.includes('Punkt 9'), 'noch nicht fällige gehören dazu');
  assert.ok(!texts.includes('Schon gemeldet'), 'nur Punkte mit Status offen');
  const text = renderPackage(pkg);
  assert.match(text, /## Noch offene Punkte – erledigt einer davon sich durch einen Eintrag\?\n- privat\/2026-12-09\/s1\/09:00#o0: Punkt 9 \(2026-12-09\)/);
  assert.equal(text.split('privat/2026-11-20/s1/09:00#o0').length - 1, 1, 'fälliger Punkt nur einmal im Paket');
});

test('open active list keeps the 100 newest plus every due point', async () => {
  build();
  const item = (day, n) => ({ id: `privat/${day}/s${n}/09:00#o0`, entryId: 'x', sphere: 'privat', day, text: `P${day}-${n}`, status: 'offen' });
  state.upsertOpen([
    ...Array.from({ length: 120 }, (_, n) => item('2026-12-10', n)),
    ...Array.from({ length: 5 }, (_, n) => item('2026-11-01', n)),
  ]);
  const pkg = await run();
  assert.equal(pkg.openDue.length, 5);
  assert.equal(pkg.openActive.length, 105);
  assert.equal(pkg.openActive.filter((o) => o.day === '2026-11-01').length, 5);
});

test('classify: unclassified points and due ones go to „Einordnen“; unclear ones stay active and are never due', async () => {
  day('privat', '2026-12-17', block('09:00', 'Heute', { open: 'Neuer Punkt' }));
  build();
  const item = (id, d, text, extra = {}) => ({ id, entryId: 'x', sphere: 'privat', day: d, text, status: 'offen', ...extra });
  state.upsertOpen([
    item('privat/2026-11-01/a/09:00#o0', '2026-11-01', 'Fällig ohne Einordnung'),
    item('privat/2026-11-02/b/09:00#o0', '2026-11-02', 'Alt und unklar', { einordnung: 'unklar' }),
    item('privat/2026-12-12/c/09:00#o0', '2026-12-12', 'Läuft', { status: 'laeuft', einordnung: 'laeuft' }),
  ]);
  const pkg = await run({ classify: true });
  assert.deepEqual(pkg.toClassify.map((o) => o.text), ['Neuer Punkt', 'Fällig ohne Einordnung']);
  assert.equal(pkg.toClassify[0].title, 'Heute', 'Titel des Eintrags kommt mit');
  assert.deepEqual(pkg.openDue.map((o) => o.text), ['Fällig ohne Einordnung'], 'unklare Punkte werden nie bloß gemeldet');
  assert.deepEqual(pkg.unclear.map((o) => o.text), ['Alt und unklar']);
  assert.ok(pkg.openActive.some((o) => o.text === 'Alt und unklar'), 'bleibt im Abgleich');
  const text = renderPackage({ ...pkg, candidates: { [pkg.toClassify[0].id]: [{ ref: 'ZUN-3', status: 'done', title: 'Erledigt' }] } });
  assert.match(text, /## Offene Punkte zum Einordnen\n.*\n- privat\/2026-12-17\/s1\/09:00#o0: Neuer Punkt \(2026-12-17, Eintrag „Heute“\)\n  - Zunder: ZUN-3 \[done\] Erledigt/);
  assert.match(text, /Alt und unklar \(2026-11-02\) \[unklar\]/);
  assert.doesNotMatch(text, /## Fällige offene Punkte/, 'fällige nur unter Einordnen');
  assert.equal(text.split('Fällig ohne Einordnung').length - 1, 1);
  assert.doesNotMatch(text, /Läuft/);
});

test('classify off: package as before', async () => {
  day('privat', '2026-12-17', block('09:00', 'Heute', { open: 'Neuer Punkt' }));
  build();
  const pkg = await run();
  assert.deepEqual([pkg.toClassify, pkg.nachlauf], [[], []]);
  assert.doesNotMatch(renderPackage(pkg), /Einordnen|Nachlauf/);
});
