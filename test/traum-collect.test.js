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
  const pkg = await run();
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
  assert.equal((await run()).stats.deniedWork, 1);
  const again = await run();
  assert.equal(again.stats.deniedWork, 0);
  assert.equal(again.entries.length, 0);
});

test('unparsed entries are passed through and counted', async () => {
  put('_System/journal/privat/2026-12-10.md', '# J\n\n### Freitext ohne Zeit\n\nirgendwas\n');
  build();
  const pkg = await run();
  assert.equal(pkg.entries.length, 1);
  assert.equal(pkg.entries[0].kind, 'unparsed');
  assert.equal(pkg.stats.unparsed, 1);
});

test('open item due after 14 days, legacy before first run', async () => {
  state.setFirstRunDay('2026-12-02');
  day('privat', '2026-12-01', block('09:00', 'alt', { open: 'Altlast' }));
  day('privat', '2026-12-03', block('09:00', 'fällig', { open: 'Fällig' }));
  day('privat', '2026-12-16', block('09:00', 'frisch', { open: 'Frisch' }));
  build();
  const pkg = await run({ quota: 5 });
  assert.deepEqual(pkg.openDue.map((o) => o.text), ['Fällig']); // 12-03 ist ≥ 14 Tage alt, 12-16 nicht
  assert.deepEqual(pkg.legacyOpen.map((o) => o.text), ['Altlast']);
  assert.equal(pkg.openDue[0].id, 'privat/2026-12-03/s1/09:00#o0');
  assert.equal(state.openItems().find((o) => o.text === 'Altlast').status, 'altbestand');
});

test('legacy open items are emitted once in quota batches', async () => {
  state.setFirstRunDay('2026-12-01');
  for (let i = 1; i <= 5; i++) day('privat', `2026-11-0${i}`, block('09:00', `t${i}`, { open: `o${i}` }));
  build();
  const seen = [];
  for (let n = 0; n < 4; n++) seen.push((await run({ quota: 2 })).legacyOpen.map((o) => o.text));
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
  put('00-inbox/Ideen/Stau.md', '---\nstatus: liegt\n---\n\n# Stau\n');
  put('00-inbox/Ideen/Fertig.md', '---\nstatus: befoerdert\n---\n\n# Fertig\n');
  put('00-inbox/Ideen/Fern.md', '---\nstatus: neu\n---\n\n# Gärtnern\n');
  put('wiki/concepts/neu.md', '---\ntype: concept\ntitle: Backpressure Warteschlangen\nupdated: 2026-12-17\n---\n\n# Backpressure Warteschlangen\n');
  utimesSync(join(root, 'wiki/concepts/loops.md'), new Date('2026-01-01'), new Date('2026-01-01'));
  build();
  state.setLastRun('2026-12-16T03:00:00.000Z');
  const search = async (q) => (/Backpressure|Stau/i.test(q)
    ? [{ path: 'wiki/concepts/neu.md', title: 'Backpressure Warteschlangen', score: 1 }, { path: 'wiki/concepts/loops.md', title: 'Loops', score: 0.5 }, { path: '00-inbox/Ideen/Stau.md', title: 'Stau', score: 0.4 }]
    : []);
  const ideaSearch = async (q, o) => (q === 'Stau' ? [{ path: 'wiki/concepts/neu.md', title: 'x', score: 1 }] : search(q, o));
  const pkg = await run({ search: ideaSearch });
  assert.deepEqual(pkg.neighbours['privat/2026-12-17/s1/09:00'].map((n) => n.path), ['wiki/concepts/neu.md', 'wiki/concepts/loops.md']);
  assert.deepEqual(pkg.clusters, [['privat/2026-12-17/s1/09:00', 'privat/2026-12-17/s2/10:00']]);
  assert.deepEqual(pkg.ideas.map((i) => i.path), ['00-inbox/Ideen/Stau.md']);
  assert.equal(pkg.ideas[0].near[0].path, 'wiki/concepts/neu.md');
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
