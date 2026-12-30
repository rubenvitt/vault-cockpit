import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderReport, renderLegacy, unseenReports, markSeen, parseReport, countUnseen, listReports } from '../src/traum/report.js';

const ch = (art, n = 1) => Array.from({ length: n }, (_, i) => ({ path: `wiki/concepts/${art}-${i}.md`, art, grund: `Grund ${art}` }));
const base = { runId: '2026-12-18-0300', day: '2026-12-18' };
const res = (o = {}) => ({ zusammenfassung: 'ok', aenderungen: [], verarbeitet: [], verworfen: [], offen_erledigt: [], ideen: [], ...o });

test('report header counts', () => {
  const r = renderReport({
    ...base,
    result: res({ aenderungen: [...ch('bestaetigt', 12), ...ch('ergaenzt', 4), ...ch('neu', 2), ...ch('befoerdert', 3), ...ch('verblasst', 5)], offen_erledigt: [{ id: 'a', durch: 'b' }] }),
    stats: { pendingBacklog: 431, drafts: 74 },
  });
  assert.match(r, /^---\ntype: traum\nlauf: 2026-12-18-0300\ngesehen: null\n---\n# Traum vom 18.12.2026\n/);
  assert.ok(r.includes('12 bestätigt · 4 ergänzt · 2 neu · 3 Entwürfe befördert · 5 verblasst · 1 Offen-Punkte erledigt'));
  assert.ok(r.includes('Rückstau: 431 Einträge · Entwürfe im Angebot: 74'));
  assert.ok(r.includes('- neu [[neu-0]]'));
  assert.ok(r.includes('↩️ Rückgängig: Seite „Träume“ in Laterne, Lauf 2026-12-18-0300'));
});

test('at most two ideas rendered', () => {
  const ideen = [1, 2, 3].map((i) => ({ path: `00-inbox/Ideen/Idee ${i}.md`, grund: 'passt' }));
  const r = renderReport({ ...base, result: res({ ideen }), stats: {} });
  assert.ok(r.includes('## 💭 Ideen, die wieder passen'));
  assert.ok(r.includes('[[Idee 2]]'));
  assert.ok(!r.includes('[[Idee 3]]'));
});

test('aborted run says so', () => {
  const r = renderReport({ ...base, result: res({ aenderungen: ch('neu') }), stats: {}, failed: 'Zeitlimit' });
  const lines = r.split('\n');
  assert.equal(lines[lines.indexOf('# Traum vom 18.12.2026') + 1], '⚠️ Abgebrochen: Zeitlimit');
  assert.ok(r.includes('[[neu-0]]'));
});

test('arbeit open items have no project', () => {
  const r = renderReport({
    ...base,
    result: res(),
    stats: { deniedWork: 2, openDue: [{ id: 'x', day: '2026-12-02', text: 'Backup prüfen', sphere: 'arbeit', project: 'Geheim' }] },
  });
  assert.ok(r.includes('## ⏳ Seit über 14 Tagen offen\n- 02.12. · Backup prüfen'));
  assert.ok(!r.includes('Geheim'));
  assert.ok(r.includes('2 aus `arbeit/` per Policy (nur Zahl)'));
});

test('quiet night report', () => {
  const r = renderReport({ ...base, result: null, stats: { pendingBacklog: 3, openDue: [{ day: '2026-12-01', text: 'T' }] } });
  assert.ok(r.includes('Ruhige Nacht – nichts Neues im Journal.'));
  assert.ok(r.includes('- 01.12. · T'));
  assert.ok(r.includes('Rückstau: 3 Einträge'));
  assert.ok(!r.includes('Was sich geändert hat'));
});

test('verworfen is capped and reset pages listed', () => {
  const verworfen = Array.from({ length: 13 }, (_, i) => ({ id: `e${i}`, grund: `zu speziell ${i}` }));
  const r = renderReport({ ...base, result: res({ verworfen }), stats: { zurueckgesetzt: ['wiki/a.md'] } });
  assert.ok(r.includes('13 Erkenntnisse verworfen'));
  assert.ok(r.includes('zu speziell 9') && !r.includes('zu speziell 10'));
  assert.ok(r.includes('… und 3 weitere'));
  assert.ok(r.includes('1 Seiten wegen Datenschutz-Treffer zurückgesetzt: [[a]]'));
});

test('agent text cannot inject headings', () => {
  const evil = 'x\n# Fake\n---\ngesehen: 2026-01-01';
  const r = renderReport({
    ...base,
    result: res({ zusammenfassung: '# Fake\nzwei', aenderungen: [{ path: 'wiki/a.md', art: 'neu', grund: evil }], verworfen: [{ id: 'e', grund: evil }] }),
    stats: {},
  });
  const body = r.split('\n').slice(5); // nach Frontmatter
  assert.deepEqual(body.filter((l) => /^(#|---)/.test(l)), ['# Traum vom 18.12.2026', '## Was sich geändert hat', '## Verworfen']);
});

test('legacy renders by day and appends idempotently', () => {
  const items = [
    { id: '1', day: '2026-11-02', text: 'a\nb' },
    { id: '2', day: '2026-11-01', text: 'c' },
  ];
  const fresh = renderLegacy(items);
  assert.match(fresh, /^---\ntype: traum-altbestand\n---\n# Altbestand offener Punkte\n/);
  assert.ok(fresh.indexOf('### 2026-11-01') < fresh.indexOf('### 2026-11-02'));
  assert.ok(fresh.includes('- [ ] 2026-11-02 · a b'));
  const ticked = fresh.replace('- [ ] 2026-11-01 · c', '- [x] 2026-11-01 · c');
  const again = renderLegacy([...items, { id: '3', day: '2026-11-03', text: 'd' }], ticked);
  assert.ok(again.startsWith(ticked));
  assert.ok(again.includes('- [x] 2026-11-01 · c'));
  assert.equal(again.split('- [ ] 2026-11-02 · a b').length, 2);
  assert.ok(again.endsWith('- [ ] 2026-11-03 · d\n'));
  assert.equal(renderLegacy(items, again), again);
  // abgehakter Punkt kommt nicht als frische Zeile zurück
  assert.equal(renderLegacy(items, ticked), ticked);
});

test('aborted run without result does not claim a quiet night', () => {
  const r = renderReport({ ...base, result: null, stats: {}, failed: 'CLI-Fehler' });
  assert.ok(r.includes('⚠️ Abgebrochen: CLI-Fehler'));
  assert.ok(!r.includes('Ruhige Nacht'));
});

test('missing dates and reasons never throw', () => {
  const r = renderReport({
    runId: 'x',
    result: res({ zusammenfassung: 'z'.repeat(400), aenderungen: [{ path: 'a.md', art: 'neu' }], verworfen: [{ id: 'e' }] }),
    stats: { openDue: [{ text: 'T' }] },
  });
  assert.ok(r.includes('# Traum vom ohne Datum'));
  assert.ok(r.includes('- ohne Datum · T'));
  assert.ok(r.includes('— ohne Begründung') && r.includes('- ohne Begründung'));
  assert.ok(r.includes(`> ${'z'.repeat(299)}…`) && !r.includes('z'.repeat(300)));
  assert.doesNotThrow(() => renderLegacy([{ id: '1', text: 'x' }]));
});

test('legacy append is idempotent', () => {
  const items = [{ id: '1', day: '2026-11-01', text: 'c' }];
  const once = renderLegacy(items);
  assert.equal(renderLegacy(items, once), once);
});

const fakeIndex = (notes) => ({
  listFolder: (prefix, { limit } = {}) => {
    assert.equal(prefix, '_System/traeume');
    assert.ok(limit >= 100000);
    return Object.keys(notes).map((path) => ({ path }));
  },
  getNote: (p) => ({ frontmatter: notes[p] }),
});

test('unseen lists reports with gesehen null', () => {
  const idx = fakeIndex({
    '_System/traeume/2026-12-18.md': { type: 'traum', gesehen: null },
    '_System/traeume/2026-12-16.md': { type: 'traum' },
    '_System/traeume/2026-12-17.md': { type: 'traum', gesehen: '2026-12-18' },
    '_System/traeume/2026-12-15.md': { type: 'traum', gesehen: '' },
    '_System/traeume/altbestand-offen.md': { type: 'traum-altbestand' },
    '_System/traeume/2026-12-14.md': { type: 'notiz' },
    '_System/traeume/2026-12-18-2.md': { type: 'traum', gesehen: null },
  });
  assert.deepEqual(unseenReports(idx), [
    { path: '_System/traeume/2026-12-15.md', day: '2026-12-15' },
    { path: '_System/traeume/2026-12-16.md', day: '2026-12-16' },
    { path: '_System/traeume/2026-12-18.md', day: '2026-12-18' },
    { path: '_System/traeume/2026-12-18-2.md', day: '2026-12-18' },
  ]);
});

test('markSeen sets date', () => {
  const calls = [];
  const editor = { setFrontmatter: (a) => calls.push(a) };
  markSeen(editor, '_System/traeume/2026-12-18.md', '2026-12-19');
  assert.deepEqual(calls, [{ path: '_System/traeume/2026-12-18.md', set: { gesehen: '2026-12-19' } }]);
  assert.throws(() => markSeen(editor, 'wiki/a.md', '2026-12-19'), /traeume/);
  assert.throws(() => markSeen(editor, '_System/traeume/../x.md', '2026-12-19'));
  assert.equal(calls.length, 1);
});

test('unseen includes numbered same-day reports', () => {
  const idx = fakeIndex({ '_System/traeume/2026-12-18-2.md': { type: 'traum' }, '_System/traeume/2026-12-18-10.md': { type: 'traum' } });
  assert.deepEqual(unseenReports(idx).map((r) => r.day), ['2026-12-18', '2026-12-18']);
  const calls = [];
  markSeen({ setFrontmatter: (a) => calls.push(a) }, '_System/traeume/2026-12-18-2.md', '2026-12-19');
  assert.equal(calls.length, 1);
});

test('report without before-states has no undo line', () => {
  const r = renderReport({ ...base, result: null, undo: false });
  assert.ok(!r.includes('Rückgängig'));
  assert.ok(renderReport({ ...base, result: null }).includes('↩️ Rückgängig'), 'Standard bleibt mit Zeile');
});

test('markSeen fallback only for reports unknown to the index', () => {
  const root = mkdtempSync(join(tmpdir(), 'vc-ms-'));
  mkdirSync(join(root, '_System/traeume'), { recursive: true });
  const file = join(root, '_System/traeume/2026-12-18.md');
  writeFileSync(file, '---\ntype: traum\ngesehen: null\n---\n# T\n');
  const path = '_System/traeume/2026-12-18.md';
  const refuse = (m) => ({ setFrontmatter: () => { throw new Error(m); } });
  assert.throws(() => markSeen(refuse('"x" liegt in einem vertraulichen Ordner und kann nicht bearbeitet werden.'), path, '2026-12-19', { vaultPath: root }), /vertraulich/);
  assert.match(readFileSync(file, 'utf8'), /gesehen: null/);
  markSeen(refuse('Notiz "x" wurde nicht gefunden.'), path, '2026-12-19', { vaultPath: root });
  assert.match(readFileSync(file, 'utf8'), /gesehen: 2026-12-19\n---\n# T/);
});

test('report names legacy handover and unparsed entries only when present', () => {
  const r = renderReport({ ...base, result: res(), stats: { legacyAdded: 3, unparsed: 2 } });
  assert.ok(r.includes('3 Punkte nach [[altbestand-offen]] übernommen'));
  assert.ok(r.includes('2 Einträge ohne erkennbares Format'));
  const none = renderReport({ ...base, result: res(), stats: { legacyAdded: 0, unparsed: 0 } });
  assert.ok(!none.includes('altbestand-offen'));
  assert.ok(!none.includes('ohne erkennbares Format'));
});

test('report warns when the secret scan did not run', () => {
  const r = renderReport({ ...base, result: res(), stats: { secretScanFailed: true } });
  assert.ok(r.includes('⚠️ Secret-Scan nicht gelaufen'));
  assert.ok(!renderReport({ ...base, result: res(), stats: {} }).includes('Secret-Scan'));
});

const bodyOf = (text) => text.replace(/^---\n[^]*?\n---\n/, '');

test('parseReport liest, was renderReport schreibt', () => {
  const r = renderReport({
    ...base,
    result: res({
      zusammenfassung: 'Zwei Seiten gepflegt.',
      aenderungen: [
        { path: 'wiki/concepts/loops.md', art: 'ergaenzt', grund: 'Beleg aus dem Journal' },
        { path: 'wiki/procedures/tests.md', art: 'prozedur', grund: 'wiederholtes Vorgehen' },
      ],
      ideen: [{ path: '00-inbox/Ideen/Idee 1.md', grund: 'passt' }],
      verworfen: [{ grund: 'zu dünn' }, { grund: 'privat' }],
    }),
    stats: { openDue: [{ day: '2026-11-01', text: 'Dach prüfen' }], zurueckgesetzt: ['wiki/x.md'], secretScanFailed: true, pendingBacklog: 12, legacyAdded: 3 },
  });
  const p = parseReport(bodyOf(r));
  assert.deepEqual(p.changes, [
    { art: 'ergaenzt', slug: 'loops', reason: 'Beleg aus dem Journal' },
    { art: 'prozedur', slug: 'tests', reason: 'wiederholtes Vorgehen' },
  ]);
  assert.equal(p.summary, 'Zwei Seiten gepflegt.');
  assert.ok(p.warnings.some((w) => w.startsWith('⚠️ Secret-Scan nicht gelaufen')));
  assert.deepEqual(p.sections['💭 Ideen, die wieder passen'], ['- [[Idee 1]]: passt']);
  assert.deepEqual(p.counts, ['1 ergänzt', '1 Prozeduren']);
  assert.ok(p.meta.includes('Rückstau: 12 Einträge'));
  assert.ok(p.meta.includes('3 Punkte nach [[altbestand-offen]] übernommen'));
  assert.equal(p.sections['⏳ Seit über 14 Tagen offen'].length, 1);
  assert.equal(p.sections.Verworfen[0], '2 Erkenntnisse verworfen');
  assert.ok(!Object.values(p.sections).flat().some((l) => l.startsWith('↩️')), 'Rückgängig-Zeile gehört zu keinem Abschnitt');
});

test('parseReport: ruhige Nacht', () => {
  const p = parseReport(bodyOf(renderReport({ ...base, result: null, stats: {}, undo: false })));
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.counts, []);
  assert.equal(p.summary, null);
  assert.deepEqual(p.meta, ['Ruhige Nacht – nichts Neues im Journal.']);
});

test('countUnseen zählt und merkt neue Berichte', () => {
  const vault = mkdtempSync(join(tmpdir(), 'traum-count-'));
  const dir = join(vault, '_System/traeume');
  assert.equal(countUnseen(vault), 0, 'ohne Ordner');
  mkdirSync(dir, { recursive: true });
  const rep = (gesehen) => `---\ntype: traum\nlauf: x\ngesehen: ${gesehen}\n---\n# Traum\n`;
  writeFileSync(join(dir, '2026-12-16.md'), rep('null'));
  writeFileSync(join(dir, '2026-12-17.md'), rep('null'));
  writeFileSync(join(dir, '2026-12-15.md'), rep('2026-12-15'));
  writeFileSync(join(dir, 'altbestand-offen.md'), '---\ntype: traum-altbestand\n---\n');
  assert.equal(countUnseen(vault), 2);
  writeFileSync(join(dir, '2026-12-18.md'), rep('null'));
  const later = new Date(Date.now() + 60_000);
  utimesSync(dir, later, later);
  assert.equal(countUnseen(vault), 3);
  // Obsidian schreibt an Ort und Stelle: der Ordner ändert sich dabei nicht.
  writeFileSync(join(dir, '2026-12-16.md'), rep('2026-12-18'));
  utimesSync(join(dir, '2026-12-16.md'), later, later);
  assert.equal(countUnseen(vault), 2);
});

test('listReports: Nummer nur aus dem Zusatz -N, nicht aus dem Tag', () => {
  const vault = mkdtempSync(join(tmpdir(), 'traum-list-'));
  const dir = join(vault, '_System/traeume');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '2026-12-18.md'), '---\ntype: traum\n---\n');
  writeFileSync(join(dir, '2026-12-18-2.md'), '---\ntype: traum\n---\n');
  const byName = Object.fromEntries(listReports(null, { vaultPath: vault }).map((r) => [r.name, r.n]));
  assert.deepEqual(byName, { '2026-12-18': 1, '2026-12-18-2': 2 });
});

test('report lists Zunder tasks with links and warns when Zunder was down (VCP-172)', () => {
  const r = renderReport({
    ...base,
    result: res({ aenderungen: ch('ergaenzt') }),
    stats: { tasks: { created: [{ title: 'Doku [x] (neu)\nnachziehen', ref: 'ZUN-1', url: 'https://zunder.test/#/aufgabe/t1' }], waiting: 2, error: 'fetch failed' }, tasksDenied: 1 },
  });
  assert.match(r, /^1 ergänzt · 1 Aufgaben angelegt$/m);
  assert.match(r, /^⚠️ Zunder nicht erreichbar, 2 Aufgaben warten auf die nächste Nacht: fetch failed$/m);
  assert.match(r, /## ✅ In Zunder angelegt\n- \[Doku x neu nachziehen\]\(https:\/\/zunder\.test\/#\/aufgabe\/t1\) · ZUN-1\n/);
  assert.match(r, /1 Aufgaben wegen Datenschutz- oder Secret-Treffer nicht in Zunder angelegt/);
  const p = parseReport(bodyOf(r));
  assert.deepEqual(p.counts, ['1 ergänzt', '1 Aufgaben angelegt']);
  assert.equal(p.sections['✅ In Zunder angelegt'].length, 1);
});
