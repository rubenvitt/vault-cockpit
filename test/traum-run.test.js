import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentLock } from '../src/lesen/agent-lock.js';

const tick = () => new Promise((r) => setImmediate(r));

test('agent lock runs jobs one after another and survives failures', async () => {
  const lock = createAgentLock();
  const seen = [];
  let active = 0;
  const job = (name, fail = false) => lock.run(async () => {
    active += 1;
    assert.equal(active, 1, 'nie zwei Agenten gleichzeitig');
    seen.push(`${name}:start`);
    await tick();
    seen.push(`${name}:end`);
    active -= 1;
    if (fail) throw new Error(`${name} kaputt`);
    return name;
  });
  const a = job('a', true);
  const b = job('b');
  await assert.rejects(a, /a kaputt/);
  assert.equal(await b, 'b');
  assert.deepEqual(seen, ['a:start', 'a:end', 'b:start', 'b:end']);
});

// ---------------------------------------------------------------------------
// Traum-Lauf (src/traum/run.js): echter Index, Editor, Wächter, Snapshots und
// MCP-Loopback; nur claude.agent, lint und mycel sind Fakes.

import { beforeEach, afterEach } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndex, openIndex } from '../src/vault/index.js';
import { compilePolicy } from '../src/vault/policy.js';
import { createEditor } from '../src/vault/edit.js';
import { parseNote } from '../src/vault/markdown.js';
import { createVaultMcpHandler } from '../src/mcp/server.js';
import { createSnapshots } from '../src/traum/snapshot.js';
import { createTraumState } from '../src/traum/state.js';
import { createTraum } from '../src/traum/run.js';

const quiet = { info() {}, warn() {}, error() {} };
const NOW = new Date('2026-12-18T02:30:00Z'); // 03:30 in Berlin
const RUN = '2026-12-18-0330';
const ID = 'privat/2026-12-17/s1/09:00';
const DENIED_ID = 'arbeit/2026-12-17/w1/10:00';
const LOOPS = 'wiki/concepts/loops.md';
const PAGE = "---\ntype: concept\ntitle: Loops\nsummary: Schleifen\nstatus: active\nupdated: '2026-01-01'\n---\n\n# Loops\n\nLoops tragen.\n\n## Quellen\n\n- [[alt]]\n";
const NEW_PAGE = '---\ntype: concept\ntitle: Kleine Schritte\nsummary: Kleine Schritte tragen\nstatus: draft\nconfidence: low\ntags: [traum]\n---\n\n# Kleine Schritte\n\nQuelle: [[2026-12-17]]\n';
const REPORT = '_System/traeume/2026-12-18.md';

let root, dataDir, idx, editor, snapshots, state, lock, clock, agentRun, agentCalls, logs, mycelCalls, scanCalls, policy;

const read = (p) => readFileSync(join(root, p), 'utf8');
const fm = (p) => parseNote(read(p)).frontmatter;
const put = (p, text) => {
  mkdirSync(join(root, p, '..'), { recursive: true });
  writeFileSync(join(root, p), text);
};
const manifest = (run = RUN) => JSON.parse(readFileSync(join(dataDir, 'runs', run, 'manifest.json'), 'utf8'));
const until = async (f) => {
  for (let i = 0; i < 400 && !f(); i += 1) await new Promise((r) => setTimeout(r, 5));
};
const entry = (start, title, { session = 's1', insight = '', open = '' } = {}) =>
  `### ${start} · ${title}\n- **Projekt:** P · **Session:** \`${session}\` · auto\n` +
  (insight ? `- 💡 **Erkenntnis:** ${insight}\n` : '') + (open ? `- ⏳ **Offen:** ${open}\n` : '') + '\n';
function journal() {
  put('_System/journal/privat/2026-12-17.md', `# Journal\n\n${entry('09:00', 'Loops geübt', { insight: 'Kleine Schritte tragen weiter beim Loop', open: 'Doku nachziehen' })}`);
  put('_System/journal/arbeit/2026-12-17.md', `# Journal\n\n${entry('10:00', 'Geheimkunde Workshop', { session: 'w1', insight: 'Geheim' })}`);
  reindex();
}

/** MCP über HTTP, wie die CLI es täte. */
async function mcpCall(mcp, name, args) {
  const res = await fetch(mcp.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${mcp.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  return JSON.parse(line ? line.slice(6) : text).result;
}

const claude = {
  available: () => true,
  async agent(job) {
    agentCalls.push(job);
    return agentRun(job);
  },
};
// Graph mit Termin-Knoten ohne Pfad: die passieren den denyPaths-Filter, darum bekommt der Traum keinen Graphen.
const fakeGraph = { around: async () => ({ nodes: [{ id: 'termin:1', title: 'Termin bei Geheimkunde' }], edges: [] }) };
const result = (o = {}) => ({ zusammenfassung: 'Nichts.', aenderungen: [], verarbeitet: [], verworfen: [], offen_erledigt: [], ideen: [], ...o });

function reindex() {
  idx?.close();
  buildIndex({ vaultPath: root, dbPath: ':memory:', policy, logger: quiet, persist: (db, vp) => (idx = openIndex(db, { vaultPath: vp, policy })) });
  editor = createEditor({ vaultPath: root, index: idx });
}

function make(o = {}) {
  return createTraum({
    vaultPath: root,
    dataDir,
    index: idx,
    search: async () => [],
    editor,
    claude,
    mcp: (opts) => createVaultMcpHandler({ index: idx, policy, graph: fakeGraph, ...opts }),
    settings: { get: () => ({ tz: 'Europe/Berlin', traum: { quota: 40, maxPages: 30, conflicts: false } }) },
    log: (e) => logs.push(e),
    snapshots,
    state,
    lint: async () => ({ conflicts: [], drafts: [] }),
    mycel: async (args) => {
      mycelCalls.push(args);
      return '';
    },
    scan: async (paths) => {
      scanCalls.push(paths);
      return [];
    },
    agentLock: lock,
    now: () => clock,
    logger: quiet,
    ...o,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'traum-run-vault-'));
  dataDir = mkdtempSync(join(tmpdir(), 'traum-run-data-'));
  put(LOOPS, PAGE);
  put('wiki/concepts/fremd.md', '---\ntype: concept\ntitle: Fremd\n---\n\n# Fremd\n\nText.\n');
  put('wiki/log.md', '# Log\n');
  put('_System/traum-policy.md', '---\ntitle: Policy\n---\n\n## Deny-Begriffe\n\nACME, Geheimkunde\n');
  for (const n of ['A', 'B', 'C', 'D']) put(`00-inbox/Ideen/${n}.md`, `# Idee ${n}\n\nText.\n`);
  policy = compilePolicy({});
  idx = null;
  reindex();
  snapshots = createSnapshots({ dir: join(dataDir, 'runs'), vaultPath: root, now: () => clock });
  state = createTraumState({ file: join(dataDir, 'state.json') });
  lock = createAgentLock();
  clock = NOW;
  agentCalls = [];
  logs = [];
  mycelCalls = [];
  scanCalls = [];
  agentRun = async () => result();
});
afterEach(() => {
  idx.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
});

test('quiet night writes report without agent', async () => {
  const r = await make().runNow();
  assert.equal(r.ok, true);
  assert.equal(agentCalls.length, 0);
  assert.match(read(REPORT), /Ruhige Nacht/);
  assert.equal(fm(REPORT).type, 'traum');
  assert.equal(state.lastRun(), NOW.toISOString());
  assert.deepEqual(mycelCalls, []);
  assert.equal(existsSync(join(dataDir, 'runs', RUN)), false, 'ruhige Nacht legt keinen Lauf an');
});

test('quiet night with legacy items appends altbestand and commits', async () => {
  state.upsertOpen([
    { id: 'privat/2026-10-01/s9/09:00#o0', entryId: 'privat/2026-10-01/s9/09:00', sphere: 'privat', day: '2026-10-01', text: 'Altes Ding', status: 'altbestand' },
    { id: 'privat/2026-12-01/s8/09:00#o0', entryId: 'privat/2026-12-01/s8/09:00', sphere: 'privat', day: '2026-12-01', text: 'Backup prüfen', status: 'offen' },
  ]);
  put('_System/traeume/altbestand-offen.md', '---\ntype: traum-altbestand\n---\n# Altbestand offener Punkte\n\n- [x] 2026-09-01 · Schon erledigt\n');
  reindex();
  const traum = make();
  await traum.runNow();
  assert.equal(agentCalls.length, 0);
  const legacy = read('_System/traeume/altbestand-offen.md');
  assert.match(legacy, /- \[x\] 2026-09-01 · Schon erledigt\n/, 'Rubens Haken bleibt');
  assert.match(legacy, /### 2026-10-01\n- \[ \] 2026-10-01 · Altes Ding/);
  const items = Object.fromEntries(state.openItems().map((o) => [o.text, o]));
  assert.equal(items['Altes Ding'].legacyEmitted, true);
  assert.equal(items['Backup prüfen'].status, 'gemeldet');
  assert.match(read(REPORT), /## ⏳ Seit über 14 Tagen offen\n- 01\.12\. · Backup prüfen/);

  clock = new Date(NOW.getTime() + 3_600_000);
  await traum.runNow();
  assert.doesNotMatch(read('_System/traeume/2026-12-18-2.md'), /Backup prüfen/, 'genau einmal gemeldet');
  assert.equal(read('_System/traeume/altbestand-offen.md'), legacy, 'Altbestand nicht doppelt');
});

test('second run same day does not overwrite report', async () => {
  const traum = make();
  await traum.runNow();
  const first = read(REPORT);
  clock = new Date(NOW.getTime() + 60_000);
  await traum.runNow();
  clock = new Date(NOW.getTime() + 120_000);
  await traum.runNow();
  assert.equal(read(REPORT), first);
  assert.match(read('_System/traeume/2026-12-18-2.md'), /lauf: 2026-12-18-0331/);
  assert.match(read('_System/traeume/2026-12-18-3.md'), /lauf: 2026-12-18-0332/);
});

test('applies result and writes report', async () => {
  journal();
  let journalRead;
  agentRun = async (job) => {
    journalRead = await mcpCall(job.mcp, 'vault_read', { path: '_System/journal/privat/2026-12-17.md' });
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- Kleine Schritte [[2026-12-17]]', heading: 'Quellen' });
    await mcpCall(job.mcp, 'vault_create', { folder: 'wiki/concepts', name: 'kleine-schritte', content: NEW_PAGE });
    return result({
      zusammenfassung: 'Zwei Seiten gepflegt.',
      aenderungen: [
        { path: LOOPS, art: 'ergaenzt', grund: 'Beleg aus dem Journal' },
        { path: 'wiki/concepts/kleine-schritte.md', art: 'neu', grund: 'trägt allein' },
      ],
      verarbeitet: [ID],
    });
  };
  const r = await make().runNow();
  assert.equal(r.ok, true);
  assert.equal(r.failed, null);
  const job = agentCalls[0];
  assert.match(job.input, new RegExp(ID));
  assert.doesNotMatch(job.input, /Geheimkunde/);
  assert.ok(job.tools.includes('vault_create'));
  assert.ok(!job.tools.includes('vault_move'));
  assert.match(job.system, /wiki-traum|Traum/);
  assert.equal(journalRead.isError, true, 'Journal ist für den Agenten gesperrt');

  assert.match(read(LOOPS), /- Kleine Schritte \[\[2026-12-17\]\]/);
  assert.equal(String(fm(LOOPS).updated), '2026-12-18');
  assert.equal(String(fm('wiki/concepts/kleine-schritte.md').updated), '2026-12-18');
  assert.match(state.done(ID), /^[0-9a-f]{64}$/);
  assert.match(state.done(DENIED_ID), /^[0-9a-f]{64}$/, 'Policy-Treffer sind entschieden');
  assert.equal(manifest().sealed, true);
  assert.deepEqual(Object.keys(manifest().files).sort(), ['wiki/concepts/kleine-schritte.md', LOOPS]);

  const report = read(REPORT);
  assert.match(report, /1 ergänzt · 1 neu/);
  assert.match(report, /lauf: 2026-12-18-0330/);
  assert.match(report, /1 aus `arbeit\/` per Policy/);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^## \[2026-12-18\] traum \(cockpit\) \| Zwei Seiten gepflegt\./);
  assert.match(logs[0], /2026-12-18-0330/);
  assert.deepEqual(mycelCalls, [['index', root, '--write']]);
  assert.equal(state.lastRun(), NOW.toISOString());
  assert.ok(make().worklog(RUN).length > 0, 'Worklog bleibt nach dem Lauf');
});

test('filters reported pages to touched', async () => {
  journal();
  put('wiki/concepts/still.md', '---\ntype: concept\ntitle: Still\n---\n\n# Still\n\nText.\n');
  reindex();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- mehr', heading: 'Quellen' });
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/still.md', text: '- leise' });
    return result({
      aenderungen: [
        { path: LOOPS, art: 'bestaetigt', grund: 'passt' },
        { path: 'wiki/concepts/fremd.md', art: 'ergaenzt', grund: 'behauptet' },
      ],
      verarbeitet: [ID],
    });
  };
  await make().runNow();
  const report = read(REPORT);
  assert.match(report, /bestaetigt \[\[loops\]\]/);
  assert.doesNotMatch(report, /\[\[fremd\]\]/);
  assert.match(report, /\[\[still\]\]/, 'auch Ungenanntes, das geändert wurde, steht im Bericht');
  assert.doesNotMatch(report, /ergänzt/);
});

test('ideas capped at two and only touched', async () => {
  journal();
  agentRun = async (job) => {
    for (const n of ['A', 'B', 'C']) await mcpCall(job.mcp, 'vault_append', { path: `00-inbox/Ideen/${n}.md`, text: '- [[loops]]' });
    return result({
      verarbeitet: [ID],
      ideen: ['D', 'A', 'B', 'C'].map((n) => ({ path: `00-inbox/Ideen/${n}.md`, grund: `passt wieder ${n}` })),
    });
  };
  await make().runNow();
  const report = read(REPORT);
  assert.match(report, /## 💭 Ideen, die wieder passen\n- \[\[A\]\]: passt wieder A\n- \[\[B\]\]: passt wieder B\n/);
  assert.doesNotMatch(report, /passt wieder [CD]/);
  assert.ok(!read('00-inbox/Ideen/A.md').startsWith('---'), 'Ideen bekommen kein updated');
});

test('deny hit is rolled back and reported', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- Bei acme gelernt', heading: 'Quellen' });
    await mcpCall(job.mcp, 'vault_create', { folder: 'wiki/concepts', name: 'leck', content: NEW_PAGE.replace('Kleine Schritte tragen', 'ACME-Kunde') });
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/fremd.md', text: '- sauber' });
    return result({ aenderungen: [{ path: LOOPS, art: 'ergaenzt', grund: 'x' }], verarbeitet: [ID] });
  };
  await make().runNow();
  assert.equal(read(LOOPS), PAGE);
  assert.equal(existsSync(join(root, 'wiki/concepts/leck.md')), false);
  assert.match(read('wiki/concepts/fremd.md'), /- sauber/);
  assert.deepEqual(Object.keys(manifest().files), ['wiki/concepts/fremd.md']);
  assert.equal(manifest().sealed, true);
  const report = read(REPORT);
  assert.match(report, /2 Seiten wegen Datenschutz-Treffer zurückgesetzt: \[\[loops\]\], \[\[leck\]\]/);
  assert.doesNotMatch(report, /ergaenzt \[\[loops\]\]/);
});

test('failed run keeps watermark for unprocessed entries', async () => {
  journal();
  state.upsertOpen([{ id: 'privat/2026-10-01/s9/09:00#o0', entryId: 'x', sphere: 'privat', day: '2026-10-01', text: 'Altes Ding', status: 'altbestand' }]);
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- halb fertig', heading: 'Quellen' });
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/fremd.md', text: '- ACME halb' });
    throw new Error('Claude hat nach 15 Minuten nicht geantwortet');
  };
  const r = await make().runNow();
  assert.equal(r.ok, true);
  assert.match(r.failed, /15 Minuten/);
  assert.equal(state.done(ID), null);
  assert.match(state.done(DENIED_ID), /^[0-9a-f]{64}$/);
  assert.equal(state.lastRun(), null);
  assert.equal(manifest().sealed, true, 'Abbruch im Prozess versiegelt');
  assert.equal(String(fm(LOOPS).updated), '2026-12-18');
  assert.match(read(LOOPS), /- halb fertig/, 'Geschriebenes bleibt, Vorher-Stand liegt bereit');
  assert.ok(existsSync(join(dataDir, 'runs', RUN, 'vorher', LOOPS)));
  assert.doesNotMatch(read('wiki/concepts/fremd.md'), /ACME/, 'auch beim Abbruch kein Leck');
  assert.deepEqual(mycelCalls, []);
  const report = read(REPORT);
  assert.match(report, /⚠️ Abgebrochen: Claude hat nach 15 Minuten nicht geantwortet/);
  assert.match(report, /\[\[loops\]\]/);
});

test('aborted run keeps legacy unemitted', async () => {
  journal();
  state.upsertOpen([{ id: 'privat/2026-10-01/s9/09:00#o0', entryId: 'x', sphere: 'privat', day: '2026-10-01', text: 'Altes Ding', status: 'altbestand' }]);
  agentRun = async () => {
    throw new Error('CLI kaputt');
  };
  await make().runNow();
  assert.equal(state.openItems().find((o) => o.text === 'Altes Ding').legacyEmitted, undefined);
  assert.equal(existsSync(join(root, '_System/traeume/altbestand-offen.md')), false);
  assert.deepEqual(logs, []);
});

test('unknown ids from agent are ignored', async () => {
  journal();
  agentRun = async () => result({
    verarbeitet: [ID, 'privat/2099-01-01/x/00:00'],
    verworfen: [{ id: 'fremd/1', grund: 'zu speziell' }],
    offen_erledigt: [{ id: 'gibt-es-nicht', durch: ID }],
  });
  const traum = make();
  await traum.runNow();
  assert.match(state.done(ID), /^[0-9a-f]{64}$/);
  assert.equal(state.done('privat/2099-01-01/x/00:00'), null);
  assert.equal(state.done('fremd/1'), null);
  const report = read(REPORT);
  assert.doesNotMatch(report, /Offen-Punkte erledigt/);
  assert.doesNotMatch(report, /zu speziell/);
  assert.ok(traum.worklog(RUN).some((s) => /unbekannt/i.test(JSON.stringify(s))));
});

test('resolved open items are not reported as due', async () => {
  journal();
  const due = { id: 'privat/2026-12-01/s8/09:00#o0', entryId: 'privat/2026-12-01/s8/09:00', sphere: 'privat', day: '2026-12-01', text: 'Backup prüfen', status: 'offen' };
  state.upsertOpen([due]);
  agentRun = async () => result({ verarbeitet: [ID], offen_erledigt: [{ id: due.id, durch: ID }] });
  await make().runNow();
  assert.equal(state.openItems().find((o) => o.id === due.id).status, 'erledigt');
  assert.doesNotMatch(read(REPORT), /Backup prüfen/);
  assert.match(read(REPORT), /1 Offen-Punkte erledigt/);
});

test('missing policy aborts with report', async () => {
  journal();
  rmSync(join(root, '_System/traum-policy.md'));
  const r = await make().runNow();
  assert.match(r.failed, /Policy/);
  assert.equal(agentCalls.length, 0);
  assert.match(read(REPORT), /⚠️ Abgebrochen: .*Policy/);
  assert.equal(state.lastRun(), null);
  assert.equal(state.done(DENIED_ID), null);
});

test('runNow while running is refused', async () => {
  journal();
  let release;
  agentRun = () => new Promise((r) => (release = () => r(result({ verarbeitet: [ID] }))));
  const traum = make();
  const first = traum.runNow();
  assert.deepEqual(await traum.runNow(), { ok: false, reason: 'Traum läuft schon' });
  await until(() => release);
  assert.equal(traum.status().running, true);
  release();
  assert.equal((await first).ok, true);
  assert.equal(traum.status().running, false);
  assert.equal(traum.status().lastRun, NOW.toISOString());
  assert.deepEqual(traum.status().runs.map((x) => x.runId), [RUN]);
});

test('never runs concurrently with planter', async () => {
  journal();
  let releasePlanter;
  const planter = lock.run(() => new Promise((r) => (releasePlanter = r)));
  const run = make().runNow();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(agentCalls.length, 0, 'Traum wartet auf das Einpflanzen');
  releasePlanter();
  await planter;
  await run;
  assert.equal(agentCalls.length, 1);
});

test('undo restores run', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    await mcpCall(job.mcp, 'vault_create', { folder: 'wiki/concepts', name: 'kleine-schritte', content: NEW_PAGE });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  await traum.runNow();
  const out = await traum.undo(RUN);
  assert.deepEqual(out.restored, [LOOPS]);
  assert.deepEqual(out.removed, ['wiki/concepts/kleine-schritte.md']);
  assert.equal(read(LOOPS), PAGE);
});

test('undo notes the full masked skipped list in the run worklog; maskText hides deny terms', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  await traum.runNow();
  writeFileSync(join(root, LOOPS), 'von Hand geändert\n');
  await traum.undo(RUN);
  const last = traum.worklog(RUN).at(-1).text;
  assert.ok(last);
  assert.match(last, /^Rückgängig: 0 wiederhergestellt, 0 entfernt, 1 übersprungen: .*seitdem geändert/);
  assert.equal(traum.maskText("ENOENT: open '/vault/wiki/ACME-Kunde.md'"), '(ausgeblendet: Datenschutz-Treffer)');
  assert.equal(traum.maskText('seitdem geändert'), 'seitdem geändert');
});

test('undo creates the worklog when none exists yet', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  await traum.runNow();
  rmSync(join(dataDir, 'worklog', `${RUN}.json`), { force: true });
  await traum.undo(RUN);
  assert.match(traum.worklog(RUN).at(-1).text, /^Rückgängig:/);
});

test('restart during a run leaves an aborted report and no leak', async () => {
  journal();
  let gate;
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- ACME mitten im Lauf', heading: 'Quellen' });
    await new Promise((r) => (gate = r));
    throw new Error('beendet');
  };
  const dead = make();
  const running = dead.runNow();
  await until(() => gate);
  // Neustart: eine neue Instanz findet den angefangenen Lauf.
  make();
  assert.equal(read(LOOPS), PAGE, 'Datenschutz-Prüfung auch nach dem Neustart');
  assert.match(read(REPORT), /⚠️ Abgebrochen: .*Neustart/);
  assert.equal(manifest().sealed, false);
  assert.equal(state.done(ID), null);
  assert.equal(state.lastRun(), null);
  gate();
  await running;
  assert.equal(readdirSync(join(root, '_System/traeume')).length, 2, 'beide Abbrüche stehen im Bericht');
});

test('deny terms in agent free text and file names never reach report or log', async () => {
  journal();
  let policyRead;
  agentRun = async (job) => {
    policyRead = await mcpCall(job.mcp, 'vault_read', { path: '_System/traum-policy.md' });
    await mcpCall(job.mcp, 'vault_create', { folder: 'wiki/concepts', name: 'acme-workshop', content: NEW_PAGE });
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- sauber', heading: 'Quellen' });
    return result({
      zusammenfassung: 'Viel über Acme gelernt.',
      aenderungen: [{ path: LOOPS, art: 'ergaenzt', grund: 'aus dem ACME-Projekt' }],
      verarbeitet: [ID],
      verworfen: [],
    });
  };
  await make().runNow();
  assert.equal(existsSync(join(root, 'wiki/concepts/acme-workshop.md')), false, 'Dateiname zählt mit');
  const report = read(REPORT);
  assert.match(report, /\[\[loops\]\]/);
  assert.match(report, /zurückgesetzt/);
  // Der zurückgesetzte Dateiname steht nur als Zahl im Bericht, nie als Text.
  assert.doesNotMatch(report, /acme/i);
  assert.doesNotMatch(logs[0], /acme/i);
  assert.equal(policyRead.isError, true, 'Policy und alles unter _System/ sind für den Agenten gesperrt');
});

test('aborted run is sealed and undoable', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- halb', heading: 'Quellen' });
    throw new Error('Claude: Exit 1');
  };
  const traum = make();
  const r = await traum.runNow();
  assert.match(r.failed, /Exit 1/);
  assert.equal(manifest().sealed, true);
  assert.match(read(REPORT), /↩️ Rückgängig/);
  const out = await traum.undo(RUN);
  assert.deepEqual(out.restored, [LOOPS]);
  assert.equal(read(LOOPS), PAGE);
});

test('failed safety step leaves the run unsealed', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- ACME', heading: 'Quellen' });
    throw new Error('kaputt');
  };
  const broken = { ...snapshots, revertFile: () => { throw new Error('Platte voll'); } };
  const r = await make({ snapshots: broken }).runNow();
  assert.match(r.failed, /Platte voll/);
  assert.equal(manifest().sealed, false);
  assert.doesNotMatch(read(REPORT), /Rückgängig/, 'unversiegelt: nichts zum Rückgängigmachen');
});

test('quiet night report has no undo line', async () => {
  await make().runNow();
  assert.doesNotMatch(read(REPORT), /Rückgängig/);
});

test('pre-existing term does not trigger rollback', async () => {
  journal();
  put(LOOPS, PAGE.replace('Loops tragen.', 'Loops tragen, auch bei Acme.'));
  reindex();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- sauber ergänzt', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  await make().runNow();
  assert.match(read(LOOPS), /- sauber ergänzt/);
  assert.doesNotMatch(read(REPORT), /zurückgesetzt/);
});

test('added occurrence of an existing term triggers rollback', async () => {
  journal();
  const before = PAGE.replace('Loops tragen.', 'Loops tragen, auch bei Acme.');
  put(LOOPS, before);
  reindex();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- noch einmal ACME', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  await make().runNow();
  assert.equal(read(LOOPS), before);
  assert.match(read(REPORT), /1 Seiten wegen Datenschutz-Treffer zurückgesetzt/);
});

test('mycel index failure does not abort the run', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- mehr', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make({ mycel: async () => { throw new Error('mycel.py index fehlgeschlagen: kaputt'); } });
  const r = await traum.runNow();
  assert.equal(r.failed, null);
  assert.equal(state.lastRun(), NOW.toISOString());
  assert.doesNotMatch(read(REPORT), /Abgebrochen/);
  assert.ok(traum.worklog(RUN).some((s) => /mycel/.test(JSON.stringify(s))));
});

// ---------------------------------------------------------------------------
// Fix-Runde 1 (Review): Maskierung überall, Offen-Punkte nur aus dem Paket,
// kein Lauf ohne Claude-Zugang, Wiederherstellung fail-closed.

const MASKED = '(ausgeblendet: Datenschutz-Treffer)';
const OPEN_MASKED = '(Inhalt ausgeblendet: Datenschutz)';

test('failed message with a deny term is masked', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- halb', heading: 'Quellen' });
    throw new Error('Claude: bei ACME hängen geblieben');
  };
  const r = await make().runNow();
  assert.equal(r.failed, MASKED);
  const report = read(REPORT);
  assert.match(report, /⚠️ Abgebrochen: \(ausgeblendet: Datenschutz-Treffer\)/);
  assert.doesNotMatch(report, /acme/i);
});

test('paths with deny terms are hidden in every report section', async () => {
  journal();
  put('wiki/concepts/acme-notiz.md', '---\ntype: concept\ntitle: Notiz\n---\n\n# Notiz\n\nText.\n');
  put('wiki/concepts/geheimkunde-b.md', '---\ntype: concept\ntitle: B\n---\n\n# B\n\nText.\n');
  put('00-inbox/Ideen/acme-idee.md', '# Idee\n\nText.\n');
  reindex();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/acme-notiz.md', text: '- sauber' });
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/geheimkunde-b.md', text: '- sauber' });
    await mcpCall(job.mcp, 'vault_append', { path: '00-inbox/Ideen/acme-idee.md', text: '- [[loops]]' });
    return result({
      aenderungen: [{ path: 'wiki/concepts/acme-notiz.md', art: 'ergaenzt', grund: 'passt' }],
      ideen: [{ path: '00-inbox/Ideen/acme-idee.md', grund: 'passt wieder' }],
      verarbeitet: [ID],
    });
  };
  const traum = make();
  await traum.runNow();
  const report = read(REPORT);
  assert.match(report, /ergaenzt \[\[Name ausgeblendet\]\]/, 'genannte Änderung');
  assert.match(report, /geändert \[\[Name ausgeblendet\]\] — vom Agenten nicht genannt/, 'ungenannte Änderung');
  assert.match(report, /## 💭 Ideen, die wieder passen\n- \[\[Name ausgeblendet\]\]: passt wieder/, 'Idee');
  assert.doesNotMatch(report, /acme|geheimkunde/i);

  // Abgebrochener Lauf (mit neuem Eintrag, sonst wäre die Nacht ruhig)
  put('_System/journal/privat/2026-12-17.md', `${read('_System/journal/privat/2026-12-17.md')}${entry('11:00', 'Noch mehr Loops', { insight: 'Wiederholung hilft' })}`);
  clock = new Date(NOW.getTime() + 3_600_000);
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/acme-notiz.md', text: '- noch mehr' });
    throw new Error('CLI kaputt');
  };
  await traum.runNow();
  const aborted = read('_System/traeume/2026-12-18-2.md');
  assert.match(aborted, /abgebrochen \[\[Name ausgeblendet\]\]/);
  assert.doesNotMatch(aborted, /acme/i);
});

test('offen_erledigt outside the package is ignored', async () => {
  journal();
  const item = (id, day, text) => ({ id, entryId: id.split('#')[0], sphere: 'privat', day, text, status: 'offen' });
  // Schon gemeldet: steht nicht mehr im Paket (der Abgleich läuft nur über Punkte mit Status offen).
  const notDue = { ...item('privat/2026-12-10/s7/09:00#o0', '2026-12-10', 'Schon gemeldet'), status: 'gemeldet' };
  const dueA = item('privat/2026-12-01/s8/09:00#o0', '2026-12-01', 'Punkt A');
  const dueB = item('privat/2026-12-01/s8/09:00#o1', '2026-12-01', 'Punkt B');
  const dueC = item('privat/2026-12-01/s8/09:00#o2', '2026-12-01', 'Punkt C');
  state.upsertOpen([notDue, dueA, dueB, dueC]);
  agentRun = async () => result({
    verarbeitet: [ID],
    offen_erledigt: [
      { id: notDue.id, durch: ID },
      { id: dueA.id, durch: 'bei ACME\nerledigt' },
      { id: dueB.id, durch: `${'x'.repeat(300)}\nzweite Zeile` },
      { id: dueC.id, durch: 42 },
    ],
  });
  const traum = make();
  await traum.runNow();
  const byId = Object.fromEntries(state.openItems().map((o) => [o.id, o]));
  assert.equal(byId[notDue.id].status, 'gemeldet', 'nicht im Paket: bleibt unverändert');
  assert.equal(byId[dueA.id].status, 'erledigt');
  assert.equal(byId[dueA.id].by, MASKED, 'durch mit Deny-Begriff maskiert');
  assert.equal(byId[dueB.id].status, 'erledigt');
  assert.equal(byId[dueB.id].by, 'x'.repeat(200), 'eine Zeile, höchstens 200 Zeichen');
  assert.notEqual(byId[dueC.id].status, 'erledigt', 'durch ist kein Text');
  assert.match(read(REPORT), /2 Offen-Punkte erledigt/);
  assert.ok(traum.worklog(RUN).some((s) => JSON.stringify(s).includes(notDue.id)), 'im Worklog vermerkt');
});

test('without claude access no run is begun and entries stay pending', async () => {
  journal();
  state.upsertOpen([
    { id: 'privat/2026-10-01/s9/09:00#o0', entryId: 'privat/2026-10-01/s9/09:00', sphere: 'privat', day: '2026-10-01', text: 'Altes Ding', status: 'altbestand' },
    { id: 'privat/2026-12-01/s8/09:00#o0', entryId: 'privat/2026-12-01/s8/09:00', sphere: 'privat', day: '2026-12-01', text: 'Backup prüfen', status: 'offen' },
  ]);
  let lintCalls = 0;
  const lint = async () => {
    lintCalls += 1;
    return { conflicts: [], drafts: [] };
  };
  const r = await make({ claude: { ...claude, available: () => false }, lint }).runNow();
  assert.equal(r.failed, null);
  assert.equal(agentCalls.length, 0);
  assert.equal(lintCalls, 0, 'ohne Zugang kein mycel.py lint');
  assert.equal(existsSync(join(dataDir, 'runs', RUN)), false, 'kein begin');
  assert.equal(state.done(ID), null, 'Eintrag wartet');
  assert.match(state.done(DENIED_ID), /^[0-9a-f]{64}$/, 'Policy-Treffer sind entschieden');
  const report = read(REPORT);
  assert.equal(report.split('Traum braucht Claude-Zugang (CLAUDE_CODE_OAUTH_TOKEN) – 1 Einträge warten').length - 1, 1, 'genau einmal');
  assert.doesNotMatch(report, /Ruhige Nacht|Rückgängig|Abgebrochen/);
  // Fällige Punkte und Altbestand bleiben für den Lauf mit Agent (Abgleich zuerst).
  assert.doesNotMatch(report, /Backup prüfen/);
  assert.equal(existsSync(join(root, '_System/traeume/altbestand-offen.md')), false);
  const items = Object.fromEntries(state.openItems().map((o) => [o.text, o]));
  assert.equal(items['Altes Ding'].legacyEmitted, undefined);
  assert.equal(items['Backup prüfen'].status, 'offen');
  assert.deepEqual(logs, []);
  assert.deepEqual(mycelCalls, []);
});

test('open point text with a deny term is masked but kept', async () => {
  const items = [
    { id: 'privat/2026-10-01/s9/09:00#o0', entryId: 'privat/2026-10-01/s9/09:00', sphere: 'privat', day: '2026-10-01', text: 'ACME anrufen', status: 'altbestand' },
    { id: 'privat/2026-10-01/s9/09:00#o1', entryId: 'privat/2026-10-01/s9/09:00', sphere: 'privat', day: '2026-10-01', text: 'Acme-Vertrag lesen', status: 'altbestand' },
    { id: 'privat/2026-12-01/s8/09:00#o0', entryId: 'privat/2026-12-01/s8/09:00', sphere: 'privat', day: '2026-12-01', text: 'Geheimkunde zurückrufen', status: 'offen' },
  ];
  state.upsertOpen(items);
  await make().runNow();
  const legacy = read('_System/traeume/altbestand-offen.md');
  assert.doesNotMatch(legacy, /acme/i);
  const masked = legacy.split('\n').filter((l) => l.startsWith(`- [ ] 2026-10-01 · ${OPEN_MASKED}`));
  assert.equal(masked.length, 2, 'beide Punkte bleiben, keiner fällt der Doppelprüfung zum Opfer');
  assert.ok(masked.every((l) => / · Nr\. [0-9a-f]{6}$/.test(l) && !l.includes('#')), 'Nummer statt #Tag');
  const report = read(REPORT);
  assert.doesNotMatch(report, /geheimkunde/i);
  assert.ok(report.includes(`- 01.12. · ${OPEN_MASKED}`));
  assert.deepEqual(state.openItems().map((o) => o.text).sort(), items.map((o) => o.text).sort(), 'gespeicherter Text bleibt');
});

test('recover reverts all touched files when the policy is unreadable', async () => {
  snapshots.begin(RUN);
  snapshots.before(RUN, LOOPS);
  snapshots.before(RUN, 'wiki/concepts/fremd.md');
  const fremd = read('wiki/concepts/fremd.md');
  put(LOOPS, `${PAGE}- halb\n`);
  put('wiki/concepts/fremd.md', `${fremd}- halb\n`);
  // LOOPS nur in der Vorher-Zählung, fremd nur in touched: beide gehören zum Lauf.
  writeFileSync(join(dataDir, 'laeuft.json'), JSON.stringify({ runId: RUN, day: '2026-12-18', touched: ['wiki/concepts/fremd.md'], baseline: { [LOOPS]: {} } }));
  rmSync(join(root, '_System/traum-policy.md'));
  make();
  assert.equal(read(LOOPS), PAGE);
  assert.equal(read('wiki/concepts/fremd.md'), fremd);
  assert.equal(existsSync(join(dataDir, 'laeuft.json')), false);
  assert.equal(manifest().sealed, false, 'nie versiegeln');
  const report = read(REPORT);
  assert.match(report, /⚠️ Abgebrochen: .*Neustart/);
  assert.doesNotMatch(report, /loops|fremd/i, 'ohne Regeln keine Namen');
});

test('recover keeps the marker when a revert fails', async () => {
  journal();
  snapshots.begin(RUN);
  snapshots.before(RUN, LOOPS);
  put(LOOPS, `${PAGE}- halb\n`);
  writeFileSync(join(dataDir, 'laeuft.json'), JSON.stringify({ runId: RUN, day: '2026-12-18', touched: [LOOPS], baseline: { [LOOPS]: {} } }));
  rmSync(join(root, '_System/traum-policy.md'));
  const traum = make({ snapshots: { ...snapshots, revertFile: () => { throw new Error('Platte voll'); } } });
  assert.equal(existsSync(join(dataDir, 'laeuft.json')), true, 'nächster Start versucht es erneut');
  assert.equal(manifest().sealed, false);
  // Auch ohne Neustart: der nächste Lauf überschreibt die Markierung nicht, er versucht erst das Zurücksetzen.
  const r = await traum.runNow();
  assert.equal(r.ok, false);
  assert.equal(agentCalls.length, 0);
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'laeuft.json'), 'utf8')).runId, RUN);
});

test('unknown art is dropped', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- mehr', heading: 'Quellen' });
    return result({ aenderungen: [{ path: LOOPS, art: 'erfunden', grund: 'x' }], verarbeitet: [ID] });
  };
  await make().runNow();
  const report = read(REPORT);
  assert.doesNotMatch(report, /erfunden/);
  assert.match(report, /geändert \[\[loops\]\] — vom Agenten nicht genannt/);
});

// ---------------------------------------------------------------------------
// Fix-Runde 2: lastRun ohne Zugang, Markierung blockiert nie dauerhaft.

const markerFile = () => join(dataDir, 'laeuft.json');
const writeMarker = (o) => writeFileSync(markerFile(), JSON.stringify({ runId: RUN, day: '2026-12-18', touched: [LOOPS], baseline: { [LOOPS]: {} }, ...o }));
const reports = () => readdirSync(join(root, '_System/traeume')).filter((n) => n !== 'altbestand-offen.md');

test('no claude access with waiting material keeps lastRun', async () => {
  journal();
  await make({ claude: { ...claude, available: () => false } }).runNow();
  assert.equal(state.lastRun(), null, 'Ideen hängen an lastRun: nicht vorrücken, solange etwas wartet');
});

test('marker of a purged run is reported once and removed', async () => {
  journal();
  put('wiki/concepts/acme-x.md', '---\ntype: concept\ntitle: X\n---\n\n# X\n');
  writeMarker({ touched: [LOOPS, 'wiki/concepts/acme-x.md'], baseline: {} }); // Lauf hat keine Vorher-Stände mehr
  make();
  assert.equal(existsSync(markerFile()), false);
  const report = read(REPORT);
  assert.match(report, /Vorher-Stände von Lauf 2026-12-18-0330 nicht mehr vorhanden – 2 Dateien nicht prüfbar/);
  assert.doesNotMatch(report, /acme/i);
  make();
  assert.equal(reports().length, 1, 'genau einmal berichtet');
});

test('repeated recover attempts reuse one report', async () => {
  journal();
  snapshots.begin(RUN);
  snapshots.before(RUN, LOOPS);
  put(LOOPS, `${PAGE}- halb\n`);
  writeMarker({});
  rmSync(join(root, '_System/traum-policy.md'));
  const traum = make({ snapshots: { ...snapshots, revertFile: () => { throw new Error('Platte voll'); } } });
  assert.equal(traum.status().blocked.reason, 'Vorheriger Lauf ist noch nicht vollständig zurückgesetzt');
  assert.match(traum.status().blocked.since, /^\d{4}-\d{2}-\d{2}/);
  await traum.runNow();
  await traum.runNow();
  assert.deepEqual(reports(), ['2026-12-18.md'], 'ein Bericht je Markierung');
  assert.equal(JSON.parse(readFileSync(markerFile(), 'utf8')).reportPath, REPORT);
  // Policy wieder da, Zurücksetzen klappt: derselbe Bericht, Markierung weg, nicht mehr blockiert.
  put('_System/traum-policy.md', '---\ntitle: Policy\n---\n\n## Deny-Begriffe\n\nACME, Geheimkunde\n');
  make();
  assert.equal(existsSync(markerFile()), false);
  assert.deepEqual(reports(), ['2026-12-18.md']);
  assert.equal(make().status().blocked, null);
});

test('status is not blocked without a marker or during a run', async () => {
  journal();
  let release;
  agentRun = () => new Promise((r) => (release = () => r(result({ verarbeitet: [ID] }))));
  const traum = make();
  assert.equal(traum.status().blocked, null);
  const run = traum.runNow();
  await until(() => release);
  assert.equal(traum.status().blocked, null, 'laufender Lauf ist keine Sperre');
  release();
  await run;
  assert.equal(traum.status().blocked, null);
});

test('marker of a finished run is removed even if the worklog write fails', async () => {
  writeFileSync(join(dataDir, 'worklog'), 'Datei statt Ordner');
  await make().runNow();
  assert.equal(existsSync(markerFile()), false);
});

test('deny scan error in a live run leaves marker for recover', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- ACME', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const r = await make({ snapshots: { ...snapshots, revertFile: () => { throw new Error('Platte voll'); } } }).runNow();
  assert.match(r.failed, /Platte voll/);
  assert.equal(existsSync(markerFile()), true);
  make();
  assert.equal(read(LOOPS), PAGE, 'recover setzt beim nächsten Start zurück');
  assert.equal(existsSync(markerFile()), false);
});

test('duplicate offen_erledigt ids count once', async () => {
  journal();
  const due = { id: 'privat/2026-12-01/s8/09:00#o0', entryId: 'privat/2026-12-01/s8/09:00', sphere: 'privat', day: '2026-12-01', text: 'Backup prüfen', status: 'offen' };
  state.upsertOpen([due]);
  agentRun = async () => result({ verarbeitet: [ID], offen_erledigt: [{ id: due.id, durch: ID }, { id: due.id, durch: ID }] });
  const traum = make();
  await traum.runNow();
  assert.match(read(REPORT), /1 Offen-Punkte erledigt/);
  assert.ok(!traum.worklog(RUN).some((s) => /Unbekannter offener Punkt/.test(JSON.stringify(s))));
});

test('report write failure message with a deny term is masked', async () => {
  const r = await make({ editor: { ...editor, create: () => { throw new Error('ACME kaputt'); } } }).runNow();
  assert.equal(r.failed, `Bericht nicht geschrieben: ${MASKED}`);
});

// ---------------------------------------------------------------------------
// Seite „Träume“ (B9): Sperre lösen, maskierter Worklog.

test('clearBlock removes only the marker and keeps the before-states', async () => {
  journal();
  snapshots.begin(RUN);
  snapshots.before(RUN, LOOPS);
  put(LOOPS, `${PAGE}- halb\n`);
  writeMarker({});
  rmSync(join(root, '_System/traum-policy.md'));
  const traum = make({ snapshots: { ...snapshots, revertFile: () => { throw new Error('Platte voll'); } } });
  assert.ok(traum.status().blocked);
  assert.deepEqual(await traum.clearBlock(), { cleared: true, runId: RUN });
  assert.equal(existsSync(markerFile()), false);
  assert.equal(traum.status().blocked, null);
  assert.equal(snapshots.list().length, 1, 'Vorher-Stände bleiben');
  assert.equal(existsSync(join(dataDir, 'runs', RUN, 'vorher', LOOPS)), true);
  assert.deepEqual(await traum.clearBlock(), { cleared: false }, 'ohne Markierung nichts zu lösen');
});

test('clearBlock refuses while a run is active', async () => {
  journal();
  let release;
  agentRun = () => new Promise((r) => (release = () => r(result({ verarbeitet: [ID] }))));
  const traum = make();
  const run = traum.runNow();
  await until(() => release);
  await assert.rejects(traum.clearBlock(), /läuft gerade/);
  release();
  await run;
});

test('maskedWorklog hides deny terms and fails closed without policy', async () => {
  journal();
  agentRun = async (job) => {
    job.onTool('vault_search', { query: 'Geheimkunde Workshop' });
    job.onTool('vault_read', { path: LOOPS });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  const r = await traum.runNow();
  const texts = traum.maskedWorklog(r.runId).map((e) => e.text);
  assert.ok(texts.some((t) => t.includes('Liest „loops“')), texts.join('|'));
  assert.ok(!texts.join('|').match(/geheimkunde/i));
  assert.ok(texts.includes('(ausgeblendet: Datenschutz-Treffer)'));
  assert.equal(traum.maskedWorklog('2020-01-01-0000'), null);
  rmSync(join(root, '_System/traum-policy.md'));
  assert.ok(traum.maskedWorklog(r.runId).every((e) => /ausgeblendet/.test(e.text)));
  assert.equal(traum.maskName(LOOPS), 'Name ausgeblendet');
});

// ---------------------------------------------------------------------------
// Final-Fix-Welle (I1–I6, M1–M12).

test('traum tools exclude vault_graph', async () => {
  journal();
  let graphCall;
  agentRun = async (job) => {
    graphCall = await mcpCall(job.mcp, 'vault_graph', { path: LOOPS });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  await traum.runNow();
  assert.ok(!agentCalls[0].tools.includes('vault_graph'));
  assert.doesNotMatch(traum.SYSTEM, /vault_graph/);
  assert.equal(graphCall.isError, true);
  assert.doesNotMatch(JSON.stringify(graphCall), /Geheimkunde/);
});

const openPoint = (id, day, text, status = 'offen') => ({ id, entryId: id.split('#')[0], sphere: 'privat', day, text, status });

test('open point resolved by a later entry before it is due', async () => {
  journal();
  const young = openPoint('privat/2026-12-10/s7/09:00#o0', '2026-12-10', 'Doku für Loops schreiben');
  state.upsertOpen([young]);
  agentRun = async (job) => {
    assert.match(job.input, /## Noch offene Punkte[^\n]*\n(- .*\n)*- privat\/2026-12-10\/s7\/09:00#o0: Doku für Loops schreiben/);
    return result({ verarbeitet: [ID], offen_erledigt: [{ id: young.id, durch: ID }] });
  };
  await make().runNow();
  const byId = Object.fromEntries(state.openItems().map((o) => [o.id, o]));
  assert.equal(byId[young.id].status, 'erledigt', 'abgeglichen, obwohl erst 8 Tage alt');
  assert.match(read(REPORT), /1 Offen-Punkte erledigt/);
  assert.doesNotMatch(read(REPORT), /Seit über 14 Tagen offen/);
});

test('report lists only due open points still open after reconciliation', async () => {
  journal();
  const dueA = openPoint('privat/2026-12-01/s8/09:00#o0', '2026-12-01', 'Punkt A');
  const dueB = openPoint('privat/2026-12-01/s8/09:00#o1', '2026-12-01', 'Punkt B');
  const young = openPoint('privat/2026-12-10/s7/09:00#o0', '2026-12-10', 'Junger Punkt');
  state.upsertOpen([dueA, dueB, young]);
  agentRun = async () => result({ verarbeitet: [ID], offen_erledigt: [{ id: dueA.id, durch: ID }] });
  await make().runNow();
  const report = read(REPORT);
  assert.match(report, /## ⏳ Seit über 14 Tagen offen\n- 01\.12\. · Punkt B\n/);
  assert.doesNotMatch(report, /Punkt A|Junger Punkt/);
  const byId = Object.fromEntries(state.openItems().map((o) => [o.id, o]));
  assert.equal(byId[dueB.id].status, 'gemeldet');
  assert.equal(byId[young.id].status, 'offen', 'noch nicht fällig: weder gemeldet noch erledigt');
});

test('lint failure does not abort the run', async () => {
  journal();
  agentRun = async () => result({ verarbeitet: [ID] });
  const traum = make({ lint: async () => { throw new Error('mycel.py lint fehlgeschlagen: kaputt'); } });
  const r = await traum.runNow();
  assert.equal(r.failed, null);
  assert.equal(agentCalls.length, 1, 'der Agent arbeitet trotzdem');
  assert.match(state.done(ID), /^[0-9a-f]{64}$/);
  assert.doesNotMatch(read(REPORT), /Abgebrochen/);
  assert.ok(traum.worklog(RUN).some((s) => /lint/.test(s.text)), 'Warnung im Worklog');
});

test('secret scan hit is rolled back and reported without match text', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- Schlüssel sk-ant-geheim123456', heading: 'Quellen' });
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/fremd.md', text: '- sauber' });
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/fremd.md', text: '- ACME' }); // Deny-Treffer: schon zurückgesetzt
    throw new Error('Claude hat nach 45 Minuten nicht geantwortet');
  };
  let fremdAtScan = null;
  const traum = make({
    scan: async (paths) => {
      scanCalls.push(paths);
      fremdAtScan = read('wiki/concepts/fremd.md');
      return paths.filter((p) => p === LOOPS);
    },
  });
  const r = await traum.runNow();
  assert.deepEqual(scanCalls, [[LOOPS]], 'nur Dateien, die der Deny-Scan stehen ließ, auch nach Abbruch');
  assert.doesNotMatch(fremdAtScan, /ACME/, 'Scan nach dem Deny-Scan');
  assert.equal(read(LOOPS), PAGE, 'zurückgesetzt, ohne updated');
  assert.equal(manifest().sealed, true, 'Scan vor dem Versiegeln');
  assert.deepEqual(Object.keys(manifest().files), []);
  assert.match(r.failed, /45 Minuten/);
  const report = read(REPORT);
  assert.match(report, /1 Seiten wegen Datenschutz-Treffer zurückgesetzt: \[\[fremd\]\]/);
  assert.match(report, /1 Seiten wegen Secret-Treffer zurückgesetzt: \[\[loops\]\]/);
  assert.doesNotMatch(report + JSON.stringify(traum.worklog(RUN)), /sk-ant/);
});

test('secret scan failure warns without rollback', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- mehr', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make({ scan: async () => { throw new Error('Secret-Scan (mycel.py scan) nicht gelaufen: Exit 2'); } });
  const r = await traum.runNow();
  assert.equal(r.failed, null);
  assert.match(read(LOOPS), /- mehr/, 'kein Rollback, der Deny-Scan bleibt die harte Grenze');
  assert.equal(manifest().sealed, true);
  assert.equal(state.lastRun(), NOW.toISOString());
  assert.match(read(REPORT), /⚠️ Secret-Scan nicht gelaufen/);
  assert.ok(traum.worklog(RUN).some((s) => /Secret-Scan nicht gelaufen/.test(s.text)));
});

test('undo reopens entries and open points of the run', async () => {
  journal();
  const due = openPoint('privat/2026-12-01/s8/09:00#o0', '2026-12-01', 'Backup prüfen');
  state.upsertOpen([due]);
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID], offen_erledigt: [{ id: due.id, durch: ID }] });
  };
  const traum = make();
  await traum.runNow();
  assert.match(state.done(ID), /^[0-9a-f]{64}$/);
  assert.equal(state.openItems().find((o) => o.id === due.id).status, 'erledigt');
  mycelCalls.length = 0;
  const out = await traum.undo(RUN);
  assert.equal(out.reopened, 1);
  assert.equal(state.done(ID), null, 'der Eintrag kommt in der nächsten Nacht wieder');
  assert.match(state.done(DENIED_ID), /^[0-9a-f]{64}$/, 'Policy-Entscheidungen bleiben');
  assert.deepEqual([state.openItems().find((o) => o.id === due.id).status, state.openItems().find((o) => o.id === due.id).by], ['offen', null]);
  assert.match(traum.worklog(RUN).at(-1).text, /1 Einträge wieder offen/);
  assert.deepEqual(mycelCalls, [['index', root, '--write']], 'Index nach dem Rückgängig neu');
  // Zweites Rückgängig: nichts mehr zurückzusetzen, auch wenn der Eintrag inzwischen wieder erledigt ist.
  state.markDone([{ id: ID, hash: 'neu' }]);
  assert.equal((await traum.undo(RUN)).reopened, 0);
  assert.equal(state.done(ID), 'neu');
});

test('undo keeps a watermark whose entry was processed again with a new text', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make({ mycel: async () => { throw new Error('mycel.py index fehlgeschlagen'); } });
  await traum.runNow();
  state.markDone([{ id: ID, hash: 'anderer-text' }]);
  const out = await traum.undo(RUN);
  assert.equal(out.reopened, 0);
  assert.equal(state.done(ID), 'anderer-text');
  assert.deepEqual(out.restored, [LOOPS], 'ein Index-Fehler bricht das Rückgängig nicht ab');
});

test('undo and clearBlock wait for the agent lock', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  await traum.runNow();
  let releasePlanter;
  const planter = lock.run(() => new Promise((r) => (releasePlanter = r)));
  let undone = false;
  let undo, clear;
  try {
    undo = Promise.resolve().then(() => traum.undo(RUN)).then((r) => (undone = true, r));
    clear = Promise.resolve().then(() => traum.clearBlock());
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(undone, false, 'Rückgängig wartet auf das Einpflanzen');
    assert.notEqual(read(LOOPS), PAGE);
  } finally {
    releasePlanter();
    await planter;
  }
  assert.deepEqual((await undo).restored, [LOOPS]);
  assert.deepEqual(await clear, { cleared: false });
});

test('undo with a failed restore reopens nothing and keeps the run state; a retry reopens', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  await make().runNow();
  const runState = join(dataDir, 'runs-state', `${RUN}.json`);
  assert.equal(existsSync(runState), true);
  let broken = true;
  const flaky = {
    ...snapshots,
    restore: (id) => (broken ? { restored: [], removed: [], skipped: [{ path: LOOPS, reason: 'Fehler: Platte voll' }] } : snapshots.restore(id)),
  };
  const traum = make({ snapshots: flaky });
  const first = await traum.undo(RUN);
  assert.equal(first.reopened, 0);
  assert.match(state.done(ID), /^[0-9a-f]{64}$/, 'Eintrag bleibt erledigt');
  assert.equal(existsSync(runState), true, 'Aufzeichnung bleibt für den nächsten Versuch');
  broken = false;
  assert.equal((await traum.undo(RUN)).reopened, 1);
  assert.equal(state.done(ID), null);
  assert.equal(existsSync(runState), false);
});

test('report warns that the secret scan did not run when the deny scan revert throws', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- ACME', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  await make({ snapshots: { ...snapshots, revertFile: () => { throw new Error('Platte voll'); } } }).runNow();
  assert.match(read(REPORT), /⚠️ Secret-Scan nicht gelaufen/);
});

test('log line counts deny and secret resets separately', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- Schlüssel sk-ant-geheim123456', heading: 'Quellen' });
    await mcpCall(job.mcp, 'vault_append', { path: 'wiki/concepts/fremd.md', text: '- ACME' });
    return result({ verarbeitet: [ID] });
  };
  await make({ scan: async (paths) => paths.filter((p) => p === LOOPS) }).runNow();
  const line = logs.join('\n');
  assert.match(line, /1 wegen Datenschutz, 1 wegen Secrets zurückgesetzt/);
  assert.match(read(REPORT), /1 Seiten wegen Datenschutz-Treffer zurückgesetzt: \[\[fremd\]\]/);
  assert.match(read(REPORT), /1 Seiten wegen Secret-Treffer zurückgesetzt: \[\[loops\]\]/);
});

test('changeOf meldet changedSince nach Handänderung', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  await traum.runNow();
  const c = traum.changeOf(RUN, LOOPS);
  assert.equal(c.before, PAGE);
  assert.equal(c.now, read(LOOPS));
  assert.equal(c.created, false);
  assert.equal(c.changedSince, false);
  assert.equal(c.restored, false);
  put(LOOPS, read(LOOPS) + '\nvon Hand\n');
  assert.equal(traum.changeOf(RUN, LOOPS).changedSince, true);
  assert.equal(traum.changeOf(RUN, 'wiki/concepts/fremd.md'), null);
  assert.equal(traum.changeOf('2026-01-01-0000', LOOPS), null);
});

test('changeOf nach Rückgängig liefert nur restored', async () => {
  journal();
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID] });
  };
  const traum = make();
  await traum.runNow();
  await traum.undo(RUN);
  assert.deepEqual(traum.changeOf(RUN, LOOPS), { restored: true });
});

// ---------------------------------------------------------------------------
// Zunder-Aufgaben aus dem Traum (VCP-172): der Agent schlägt vor, Laterne legt an.

const OPEN_ID = `${ID}#o0`;
const TASKS_ON = { tz: 'Europe/Berlin', traum: { quota: 40, maxPages: 30, conflicts: false, tasks: true, maxTasks: 3 } };

/** Zunder als Fake mit echtem `client_ref`-Verhalten: derselbe Schlüssel liefert die zuerst angelegte Aufgabe. */
function fakeZunder() {
  const z = {
    tasks: new Map(), byRef: new Map(), calls: [], down: false, getFails: false, n: 0,
    async listStructure() {
      if (z.down) throw new Error('fetch failed');
      return [{ id: 'a1', name: 'Programmieren', projects: [{ id: 'p1', name: 'Laterne', status: 'active' }, { id: 'p2', name: 'Geheimkunde-Portal', status: 'active' }] }];
    },
    async createTask(args) {
      z.calls.push(['create', args]);
      if (z.down) throw new Error('Zunder nicht erreichbar: fetch failed');
      const known = args.clientRef && z.byRef.get(args.clientRef);
      if (known) return { id: known.id, ref: known.ref, url: `https://zunder.test/#/aufgabe/${known.id}`, existing: true, task: { ...known } };
      z.n += 1;
      const t = { id: `t${z.n}`, ref: `ZUN-${z.n}`, status: 'open', updated_at: `2026-12-18T02:3${z.n}:00Z`, ...args };
      z.tasks.set(t.id, t);
      if (args.clientRef) z.byRef.set(args.clientRef, t);
      return { id: t.id, ref: t.ref, url: `https://zunder.test/#/aufgabe/${t.id}` };
    },
    async getTask(id) {
      z.calls.push(['get', id]);
      if (z.down || z.getFails) throw new Error('fetch failed');
      const t = z.tasks.get(id);
      return t ? { ...t } : null;
    },
    async setStatus(id, status) {
      z.calls.push(['status', id, status]);
      const t = z.tasks.get(id);
      Object.assign(t, { status, updated_at: new Date().toISOString() });
      return { ...t };
    },
  };
  return z;
}
const creates = (z) => z.calls.filter(([k]) => k === 'create');
const proposal = (o = {}) => ({ herkunft: OPEN_ID, titel: 'Doku für Loops nachziehen', beschreibung: 'Die Seite zu Loops braucht ein Beispiel.', ort: 'p1', ...o });

test('aufgaben: a run creates a task in Zunder and the report links it', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({ verarbeitet: [ID], aufgaben: [proposal()] });
  const r = await make({ zunder: () => z, settings: { get: () => TASKS_ON } }).runNow();
  assert.equal(r.failed, null);
  const job = agentCalls[0];
  assert.ok(job.schema.required.includes('aufgaben'), 'Schema mit Aufgaben');
  assert.match(job.input, /## Zunder-Aufgaben \(höchstens 3 je Nacht\)/);
  assert.match(job.input, /- p1: Projekt Programmieren \/ Laterne/);
  assert.doesNotMatch(job.input, /Geheimkunde/, 'Ort mit Deny-Begriff fehlt im Paket');
  assert.ok(job.input.endsWith('</traum>'));
  assert.ok(!job.tools.some((t) => /zunder|task/i.test(t)), 'kein Zunder-Werkzeug für den Agenten');

  const [[, args]] = creates(z);
  assert.equal(args.title, 'Doku für Loops nachziehen');
  assert.deepEqual(args.location, { kind: 'project', id: 'p1' });
  assert.match(args.clientRef, /^laterne-traum:[0-9a-f]{32}$/);
  assert.match(args.description, /Herkunft `privat\/2026-12-17\/s1\/09:00#o0`/);
  const report = read(REPORT);
  assert.match(report, /1 Aufgaben angelegt/);
  assert.match(report, /## ✅ In Zunder angelegt\n- \[Doku für Loops nachziehen\]\(https:\/\/zunder\.test\/#\/aufgabe\/t1\) · ZUN-1/);
  assert.equal(state.task(OPEN_ID).status, 'angelegt');
});

test('aufgaben: off by default, the agent gets neither section nor schema field', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({ verarbeitet: [ID], aufgaben: [proposal()] });
  await make({ zunder: () => z }).runNow();
  assert.equal(agentCalls[0].schema.required.includes('aufgaben'), false);
  assert.doesNotMatch(agentCalls[0].input, /Zunder-Aufgaben/);
  assert.equal(z.calls.length, 0);
});

test('aufgaben: limits in code: origin from the package, one per origin, max per night, unknown place goes to the inbox', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({
    verarbeitet: [ID],
    aufgaben: [
      proposal({ herkunft: 'privat/2026-01-01/x/09:00', titel: 'Erfunden' }),
      proposal({ herkunft: ID, titel: 'Ort erfunden', ort: 'p999' }),
      proposal({ herkunft: ID, titel: 'Doppelt' }),
      proposal({ titel: '' }),
      proposal({ titel: 'Zweite' }),
    ],
  });
  await make({ zunder: () => z, settings: { get: () => ({ ...TASKS_ON, traum: { ...TASKS_ON.traum, maxTasks: 1 } }) } }).runNow();
  assert.equal(creates(z).length, 1);
  assert.equal(creates(z)[0][1].title, 'Ort erfunden');
  assert.equal(creates(z)[0][1].location, null, 'unbekannter Ort: Inbox');
  const log = make().worklog(RUN).map((s) => s.text).join('\n');
  assert.match(log, /Herkunft nicht im Paket/);
  assert.match(log, /doppelt/);
  assert.match(log, /über der Höchstzahl von 1/);
});

test('aufgaben: a repeated or aborted run creates no duplicate', async () => {
  journal();
  const z = fakeZunder();
  z.getFails = true; // angelegt, aber der Lauf erfährt es nicht: die Aufgabe wartet weiter
  agentRun = async () => result({ verarbeitet: [ID], aufgaben: [proposal()] });
  const traum = make({ zunder: () => z, settings: { get: () => TASKS_ON } });
  await traum.runNow();
  assert.equal(state.task(OPEN_ID).status, 'wartet');
  assert.match(read(REPORT), /⚠️ Zunder nicht erreichbar, 1 Aufgaben warten auf die nächste Nacht/);
  z.getFails = false;
  clock = new Date(NOW.getTime() + 60_000);
  await traum.runNow();
  assert.equal(z.tasks.size, 1, 'derselbe client_ref legt nichts doppelt an');
  assert.equal(creates(z)[0][1].clientRef, creates(z)[1][1].clientRef);
  assert.equal(state.task(OPEN_ID).status, 'angelegt');
  // Der Agent schlägt dieselbe Herkunft erneut vor: nichts Neues.
  state.unmarkDone([ID]);
  clock = new Date(NOW.getTime() + 120_000);
  await traum.runNow();
  assert.equal(creates(z).length, 2);
  assert.equal(z.tasks.size, 1);
});

test('aufgaben: Zunder down does not stop the dream; the task is created the next night', async () => {
  journal();
  const z = fakeZunder();
  z.down = true;
  agentRun = async (job) => {
    await mcpCall(job.mcp, 'vault_append', { path: LOOPS, text: '- neu', heading: 'Quellen' });
    return result({ verarbeitet: [ID], aufgaben: [proposal({ ort: '' })] });
  };
  const traum = make({ zunder: () => z, settings: { get: () => TASKS_ON } });
  const r = await traum.runNow();
  assert.equal(r.failed, null);
  assert.equal(manifest().sealed, true);
  assert.match(read(REPORT), /⚠️ Zunder nicht erreichbar, 1 Aufgaben warten auf die nächste Nacht: Zunder nicht erreichbar: fetch failed/);
  assert.match(state.done(ID), /^[0-9a-f]{64}$/, 'der Eintrag ist trotzdem entschieden');
  z.down = false;
  clock = new Date(NOW.getTime() + 86_400_000); // nächste Nacht, ruhig
  await traum.runNow();
  assert.equal(z.tasks.size, 1);
  const next = read('_System/traeume/2026-12-19.md');
  assert.match(next, /## ✅ In Zunder angelegt\n- \[Doku für Loops nachziehen\]/);
  assert.match(next, /^1 Aufgaben angelegt$/m);
});

test('aufgaben: text with a deny term or a secret never reaches Zunder', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({
    verarbeitet: [ID],
    aufgaben: [
      proposal({ titel: 'Workshop bei geheimkunde vorbereiten' }),
      proposal({ herkunft: ID, titel: 'Token rotieren', beschreibung: 'alt: ghp_abcdefghijklmnopqrstuvwxyz0123456789' }),
    ],
  });
  await make({ zunder: () => z, settings: { get: () => TASKS_ON } }).runNow();
  assert.equal(creates(z).length, 0);
  const report = read(REPORT);
  assert.match(report, /2 Aufgaben wegen Datenschutz- oder Secret-Treffer nicht in Zunder angelegt/);
  assert.doesNotMatch(report, /geheimkunde|ghp_/i);
  assert.doesNotMatch(make().worklog(RUN).map((s) => s.text).join('\n'), /geheimkunde|ghp_/i);
});

test('aufgaben: undo drops unchanged tasks and keeps ones changed since', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({ verarbeitet: [ID], aufgaben: [proposal(), proposal({ herkunft: ID, titel: 'Zweite' })] });
  const traum = make({ zunder: () => z, settings: { get: () => TASKS_ON } });
  await traum.runNow();
  assert.equal(z.tasks.size, 2);
  z.tasks.get('t2').updated_at = '2026-12-18T09:00:00Z'; // Ruben hat sie inzwischen bearbeitet
  const out = await traum.undo(RUN);
  assert.equal(out.tasks.dropped, 1);
  assert.deepEqual(out.tasks.kept, [{ ref: 'ZUN-2', title: 'Zweite', reason: 'seit dem Traum geändert' }]);
  assert.equal(z.tasks.get('t1').status, 'dropped');
  assert.equal(z.tasks.get('t2').status, 'open');
  assert.equal(state.task(OPEN_ID), null);
  assert.equal(state.task(ID).status, 'angelegt');
  assert.match(traum.worklog(RUN).at(-1).text, /Zunder: 1 Aufgaben verworfen, 0 nicht mehr nötig, 1 behalten \(ZUN-2: seit dem Traum geändert\)/);
  // Die Einträge kommen wieder; dieselbe Herkunft darf danach neu angelegt werden, mit neuem client_ref.
  clock = new Date(NOW.getTime() + 60_000);
  await traum.runNow();
  assert.equal(z.tasks.size, 3);
  assert.match(creates(z).at(-1)[1].clientRef, /:1$/);
});

test('aufgaben: undo forgets tasks that never reached Zunder', async () => {
  journal();
  const z = fakeZunder();
  z.down = true;
  agentRun = async () => result({ verarbeitet: [ID], aufgaben: [proposal()] });
  const traum = make({ zunder: () => z, settings: { get: () => TASKS_ON } });
  await traum.runNow();
  assert.equal(state.task(OPEN_ID).status, 'wartet');
  const out = await traum.undo(RUN);
  assert.equal(out.tasks.forgotten, 1);
  assert.equal(state.pendingTasks().length, 0, 'wird nach Rückgängig nicht mehr nachgeholt');
});

// ---------------------------------------------------------------------------
// Einordnung offener Punkte (VCP-173): aus jedem Punkt wird eine Entscheidung.

/**
 * Testfall nach den 30 Punkten aus dem Bericht vom 29.12.2026: gleiche Verteilung, Themen und
 * Wortlaut-Muster (viele „PR wartet auf Merge/CI“), aber neutral nachgebildet, ohne Inhalte aus dem
 * Journal. `art` ist die Einordnung, die der (gefälschte) Agent liefert, `task` gruppiert Punkte zu
 * einer Aufgabe, `link` verknüpft mit einer bestehenden.
 */
const SAMPLE = [
  ['2026-12-12', 'Die schwere Testsuite lief lokal nicht durch, weil der Speicher nicht reichte; der Code ist unverändert. Der PR wartet noch auf den Merge.', 'laeuft'],
  ['2026-12-12', 'Admin-Einrichtung der neuen Git-Instanz (Registrierung aus, Standard privat), Import der Repos und ggf. fehlende Datenbank-Erweiterung nachrüsten', 'aufgabe', 'git'],
  ['2026-12-12', 'Platzhalter eins: Unterlagen sortieren', 'erledigt'],
  ['2026-12-12', 'Review und Merge des PR stehen aus. Die volle Testsuite lief nicht lokal.', 'laeuft'],
  ['2026-12-13', 'PR-Review und Merge stehen aus; mit einer parallelen Aufgabe am selben Panel abgleichen, wer zuerst merged.', 'laeuft'],
  ['2026-12-13', 'CI-Lauf auf dem PR abwarten; Merge per Auto-Merge', 'laeuft'],
  ['2026-12-13', 'Auto-Merge des PR wartet, bis der Fix für den roten Integrationszweig gemergt ist.', 'laeuft'],
  ['2026-12-13', 'Ausgang des Store-Laufs steht aus; die Übersetzungen der Neuigkeiten hat niemand gegengelesen.', 'aufgabe', 'store'],
  ['2026-12-13', 'Lokal laufen noch die e2e-Tests und zwei angepasste Unit-Tests. Den PR muss jemand anderes mergen.', 'laeuft'],
  ['2026-12-13', 'Store-Freigabe steht aus; der Screenshot-Workflow bricht nach mehreren Sprachen ab und muss repariert werden.', 'aufgabe', 'screenshots'],
  ['2026-12-13', 'Merge, sobald die CI grün ist, danach die Aufgabe auf erledigt setzen', 'laeuft'],
  ['2026-12-13', 'CI abwarten, PR danach selbst mit Merge-Commit mergen und die Aufgabe auf erledigt setzen.', 'laeuft'],
  ['2026-12-13', 'Freigabe des Entwurfs steht aus; danach folgen Umsetzung mit Tests, Bilder und der PR.', 'laeuft'],
  ['2026-12-13', 'Freigabe des Entwurfs steht aus; danach Umsetzung mit Tests, Bilder der Änderung und PR.', 'laeuft'],
  ['2026-12-14', 'Ablauf mit fehlgeschlagener Prüfung (Warnung, gesperrtes Einreichen) ist nicht mit einem echten Agentenlauf getestet.', 'aufgabe', 'pruefung'],
  ['2026-12-14', 'Den Ablauf mit fehlgeschlagener Prüfung in einem echten Agentenlauf testen; echte Merge Requests sind noch ungetestet.', 'aufgabe', 'pruefung'],
  ['2026-12-14', 'Sammel-PR wartet auf CI und Merge; der Umbau der Release-Plugins auf semantic-release-core ist als eigene Aufgabe angelegt.', 'aufgabe', null, 'ZUN-90'],
  ['2026-12-14', 'Nicht geprüft: ob in den Einstellungen noch ein älterer Token steht, der Vorrang hätte.', 'unklar'],
  ['2026-12-14', 'Platzhalter zwei: Termin verschieben', 'hinfaellig'],
  ['2026-12-14', 'Platzhalter drei: Rückruf erledigen', 'erledigt'],
  ['2026-12-14', 'Rückmeldung zum Browser steht aus, danach Anmeldeschritte trennen; Backup einrichten.', 'unklar'],
  ['2026-12-15', 'In das eingebundene Wiki kann der Dienst noch nicht schreiben, weil sein Inhaltsordner mehrere Ebenen tief liegt.', 'aufgabe', 'wiki'],
  ['2026-12-15', 'Tests und Build liefen nicht. Der Fix ist nicht im Browser geprüft.', 'erledigt'],
  ['2026-12-15', 'Ins zweite Wiki kann der Dienst wegen des verschachtelten Inhaltsordners nicht schreiben. Anpassung des Schreibschutzes angeboten, Antwort steht aus.', 'aufgabe', 'wiki'],
  ['2026-12-15', 'Noch nicht committet. Noch kein echter Traum-Lauf, der zeigt, ob der Agent die neuen Regeln umsetzt.', 'erledigt'],
  ['2026-12-15', 'Eine Bibliothek muss als neue Version veröffentlicht werden, bevor das Projekt dagegen baut; nichts committet.', 'hinfaellig'],
  ['2026-12-15', 'Einen echten Traum-Lauf mit den neuen Regeln testen und das CI-Ergebnis des Pushes prüfen.', 'erledigt'],
  ['2026-12-15', 'Workshop-Länge beim Veranstalter klären, Co-Speaker einladen, Bios ins Profil übernehmen und einreichen.', 'aufgabe', 'workshop'],
  ['2026-12-15', 'Dauer des Workshops klären, Co-Speaker hinzufügen, Bios ins Profil übernehmen', 'aufgabe', 'workshop'],
  ['2026-12-15', 'Workshop-Länge klären, Co-Speaker und Bios in der Einreichung prüfen.', 'aufgabe', 'workshop'],
];
const SAMPLE_TITLES = {
  git: 'Neue Git-Instanz als Admin einrichten und Repos importieren',
  store: 'Übersetzungen der Store-Neuigkeiten gegenlesen',
  screenshots: 'Screenshot-Workflow für mehrere Sprachen reparieren',
  pruefung: 'Fehlgeschlagene Wiki-Prüfung in einem echten Agentenlauf testen',
  wiki: 'Schreibschutz für verschachtelte Wiki-Ordner anpassen',
  workshop: 'Workshop-Länge klären und Einreichung mit Co-Speaker abschließen',
};
const sampleId = (i) => `privat/${SAMPLE[i][0]}/s${i}/09:00#o0`;

function sampleJournal() {
  const byDay = new Map();
  SAMPLE.forEach(([day, text], i) => byDay.set(day, `${byDay.get(day) ?? '# Journal\n\n'}${entry('09:00', `Sitzung ${i}`, { session: `s${i}`, open: text })}`));
  for (const [day, text] of byDay) put(`_System/journal/privat/${day}.md`, text);
  reindex();
}

/** Fake-Agent: ordnet ein, was das Paket anbietet, und schlägt je Thema eine Aufgabe vor. */
function sampleAgent(job) {
  const offered = new Set([...job.input.matchAll(/^- (privat\/\S+#o0):/gm)].map((m) => m[1]));
  const ids = SAMPLE.map((_, i) => sampleId(i)).filter((id) => offered.has(id));
  const einordnung = [];
  const groups = new Map();
  for (const id of ids) {
    const [, , art, task, link] = SAMPLE[SAMPLE.findIndex((_, i) => sampleId(i) === id)];
    einordnung.push({ id, art, beleg: art === 'unklar' ? 'Braucht deine Prüfung' : art === 'aufgabe' ? '' : `Beleg für ${art}`, aufgabe: link ?? '' });
    if (task) groups.set(task, [...(groups.get(task) ?? []), id]);
  }
  const aufgaben = [...groups].map(([key, [herkunft, ...punkte]]) => ({ herkunft, punkte, titel: SAMPLE_TITLES[key], beschreibung: 'Aus dem Journal.', ort: 'p1' }));
  return result({ verarbeitet: SAMPLE.map((_, i) => `privat/${SAMPLE[i][0]}/s${i}/09:00`), einordnung, aufgaben });
}

function zunderWithSearch() {
  const z = fakeZunder();
  const existing = { id: 'old90', ref: 'ZUN-90', title: 'Release-Plugins auf semantic-release-core umbauen', status: 'open', updated_at: '2026-12-14T10:00:00Z' };
  z.tasks.set(existing.id, existing);
  const getById = z.getTask;
  z.getTask = async (id) => (id === 'ZUN-90' ? { ...existing } : getById(id));
  z.search = async (q) => {
    z.calls.push(['search', q]);
    return /semantic-release-core|Release-Plugins/i.test(q) ? [{ ...existing, entity: 'task' }] : [];
  };
  return z;
}

test('einordnung: the 30 points of 29.12. become decisions; PR waits make no task, one topic makes one task', async () => {
  sampleJournal();
  const z = zunderWithSearch();
  agentRun = async (job) => sampleAgent(job);
  const settingsSix = { get: () => ({ ...TASKS_ON, traum: { ...TASKS_ON.traum, maxTasks: 6 } }) };
  const r = await make({ zunder: () => z, settings: settingsSix }).runNow();
  assert.equal(r.failed, null);

  const job = agentCalls[0];
  assert.ok(job.schema.required.includes('einordnung'));
  assert.match(job.input, /## Offene Punkte zum Einordnen/);
  assert.match(job.input, /  - Zunder: ZUN-90 \[open\] Release-Plugins auf semantic-release-core umbauen/, 'echter Stand aus Zunder im Paket');
  assert.doesNotMatch(job.input, /## Noch offene Punkte/, 'nicht doppelt angeboten');

  // Sechs Themen, sechs Aufgaben; drei Workshop-Punkte ergeben eine.
  const made = creates(z).map(([, a]) => a.title);
  assert.equal(made.length, 6);
  assert.equal(made.filter((t) => /Workshop/.test(t)).length, 1);
  assert.ok(!made.some((t) => /Merge|CI/.test(t)), '„PR wartet auf Merge“ erzeugt keine Aufgabe');

  const byId = Object.fromEntries(state.openItems().map((o) => [o.id, o]));
  const statusOf = (i) => byId[sampleId(i)].status;
  const workshop = [27, 28, 29].map((i) => byId[sampleId(i)]);
  assert.deepEqual(workshop.map((o) => o.status), ['uebernommen', 'uebernommen', 'uebernommen']);
  assert.equal(new Set(workshop.map((o) => o.ref)).size, 1, 'eine Kennung für alle drei');
  assert.match(workshop[0].ref, /^ZUN-\d+$/);
  assert.equal(byId[sampleId(16)].ref, 'ZUN-90', 'mit der bestehenden Aufgabe verknüpft');
  assert.equal(statusOf(0), 'laeuft');
  assert.equal(statusOf(2), 'erledigt');
  assert.equal(statusOf(18), 'hinfaellig');

  // Kein Punkt verschwindet ohne Entscheidung.
  const decided = ['erledigt', 'hinfaellig', 'laeuft', 'uebernommen'];
  const report = read(REPORT);
  for (let i = 0; i < SAMPLE.length; i += 1) {
    const o = byId[sampleId(i)];
    if (decided.includes(o.status)) continue;
    assert.equal(o.status, 'offen');
    assert.equal(o.einordnung, 'unklar');
    assert.ok(report.includes(o.text), `unklarer Punkt ${i} steht im Bericht`);
  }
  const count = (st) => SAMPLE.filter((_, i) => statusOf(i) === st).length;
  assert.deepEqual([count('erledigt'), count('hinfaellig'), count('laeuft'), count('uebernommen'), count('offen')], [5, 2, 10, 11, 2]);
  assert.match(report, /## 📥 Offene Punkte eingeordnet\n11 übernommen · 10 laufen von selbst · 5 erledigt · 2 hinfällig · 2 unklar/);
  assert.match(report, /Mit bestehenden Aufgaben verknüpft: ZUN-90/);
  assert.match(report, /## ❓ Offen, bis du entscheidest\n- 14\.12\. · Nicht geprüft: .* — Braucht deine Prüfung/);
  assert.match(report, /## ✅ In Zunder angelegt/);
});

test('einordnung: over the nightly maximum new points go first; the rest waits and comes back the next night', async () => {
  sampleJournal();
  const z = zunderWithSearch();
  agentRun = async (job) => sampleAgent(job);
  const traum = make({ zunder: () => z, settings: { get: () => TASKS_ON } }); // höchstens 3
  await traum.runNow();
  assert.equal(creates(z).length, 3);
  const report = read(REPORT);
  assert.match(report, /7 Punkte brauchen eine Aufgabe, die heute keinen Platz hatte \(höchstens 3 je Nacht\)/);
  const waiting = state.openItems().filter((o) => o.status === 'offen' && !o.einordnung);
  assert.equal(waiting.length, 7, 'drei Themen ohne Platz: Prüfung (2), Wiki (2), Workshop (3)');
  assert.ok(!report.includes('Seit über 14 Tagen'));

  clock = new Date(NOW.getTime() + 86_400_000);
  await traum.runNow();
  assert.match(agentCalls[1].input, /## Offene Punkte zum Einordnen/, 'die Wartenden kommen wieder');
  for (const o of waiting) assert.ok(agentCalls[1].input.includes(o.id));
  assert.equal(creates(z).length, 6);
  assert.equal(state.openItems().filter((o) => o.status === 'offen' && !o.einordnung).length, 0);
});

test('einordnung: an origin the agent called laeuft gets no task even if proposed', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({
    verarbeitet: [ID],
    einordnung: [{ id: OPEN_ID, art: 'laeuft', beleg: 'PR wartet auf Merge', aufgabe: '' }],
    aufgaben: [{ ...proposal(), punkte: [] }],
  });
  await make({ zunder: () => z, settings: { get: () => TASKS_ON } }).runNow();
  assert.equal(creates(z).length, 0);
  assert.equal(state.openItem(OPEN_ID).status, 'laeuft');
  assert.match(make().worklog(RUN).map((s) => s.text).join('\n'), /schon eingeordnet/);
});

test('einordnung: invalid items are ignored: unknown point, missing proof, link to a ref not in the package', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({
    verarbeitet: [ID],
    einordnung: [
      { id: 'privat/2026-01-01/x/09:00#o0', art: 'erledigt', beleg: 'x', aufgabe: '' },
      { id: OPEN_ID, art: 'erledigt', beleg: '', aufgabe: '' },
      { id: OPEN_ID, art: 'aufgabe', beleg: '', aufgabe: 'ZUN-4711' },
    ],
    aufgaben: [],
  });
  await make({ zunder: () => z, settings: { get: () => TASKS_ON } }).runNow();
  const o = state.openItem(OPEN_ID);
  assert.equal(o.status, 'offen');
  assert.equal(o.einordnung, undefined);
  const log = make().worklog(RUN).map((s) => s.text).join('\n');
  assert.match(log, /Punkt nicht im Paket/);
  assert.match(log, /ohne Beleg/);
  assert.match(log, /Kennung ZUN-4711 nicht im Paket/);
});

test('einordnung: a deny hit in the proposal makes its points unclear and visible, not lost', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({
    verarbeitet: [ID],
    einordnung: [{ id: OPEN_ID, art: 'aufgabe', beleg: '', aufgabe: '' }],
    aufgaben: [{ ...proposal({ titel: 'Workshop bei Geheimkunde' }), punkte: [] }],
  });
  await make({ zunder: () => z, settings: { get: () => TASKS_ON } }).runNow();
  assert.equal(creates(z).length, 0);
  assert.equal(state.openItem(OPEN_ID).einordnung, 'unklar');
  assert.match(read(REPORT), /## ❓ Offen, bis du entscheidest\n- 17\.12\. · Doku nachziehen — Aufgabe wegen Datenschutz/);
});

test('einordnung: the Nachlauf offers reported points in rates, least offered first', async () => {
  journal();
  const z = fakeZunder();
  const old = Array.from({ length: 20 }, (_, i) => ({
    id: `privat/2026-11-${String(i + 1).padStart(2, '0')}/n${i}/09:00#o0`, entryId: 'e', sphere: 'privat',
    day: `2026-11-${String(i + 1).padStart(2, '0')}`, text: `Alter Punkt ${i}`, status: 'gemeldet', by: null,
  }));
  state.upsertOpen(old);
  agentRun = async (job) => {
    const nach = job.input.split('## Nachlauf')[1] ?? '';
    const ids = [...nach.matchAll(/^- (privat\/\S+#o0):/gm)].map((m) => m[1]);
    // Den ersten Nachlauf-Punkt lässt der Agent aus: er kommt später wieder.
    return result({ verarbeitet: [ID], einordnung: ids.slice(1).map((id) => ({ id, art: 'erledigt', beleg: 'erledigt laut Zunder', aufgabe: '' })), aufgaben: [] });
  };
  const traum = make({ zunder: () => z, settings: { get: () => TASKS_ON } });
  await traum.runNow();
  assert.equal((agentCalls[0].input.split('## Nachlauf')[1].match(/^- privat/gm) ?? []).length, 15);
  assert.equal(state.openItems().filter((o) => o.status === 'gemeldet').length, 6);
  clock = new Date(NOW.getTime() + 86_400_000);
  await traum.runNow();
  const second = agentCalls[1].input.split('## Nachlauf')[1];
  assert.equal((second.match(/^- privat/gm) ?? []).length, 6);
  assert.ok(second.indexOf('Alter Punkt 15') < second.indexOf('Alter Punkt 0'), 'nie angebotene zuerst');
});

test('einordnung: undo restores the points of the run', async () => {
  journal();
  const z = fakeZunder();
  agentRun = async () => result({
    verarbeitet: [ID],
    einordnung: [{ id: OPEN_ID, art: 'aufgabe', beleg: '', aufgabe: '' }],
    aufgaben: [{ ...proposal(), punkte: [] }],
  });
  const traum = make({ zunder: () => z, settings: { get: () => TASKS_ON } });
  await traum.runNow();
  assert.equal(state.openItem(OPEN_ID).status, 'uebernommen');
  assert.equal(state.openItem(OPEN_ID).ref, 'ZUN-1');
  await traum.undo(RUN);
  const o = state.openItem(OPEN_ID);
  assert.equal(o.status, 'offen');
  assert.equal(o.einordnung, undefined);
  assert.equal(o.ref, undefined);
  assert.equal(z.tasks.get('t1').status, 'dropped');
});

test('einordnung: off without the task switch, the package has no section', async () => {
  journal();
  await make({ zunder: () => fakeZunder() }).runNow();
  assert.doesNotMatch(agentCalls[0].input, /Zum Einordnen|Nachlauf/);
  assert.equal(agentCalls[0].schema.required.includes('einordnung'), false);
});
