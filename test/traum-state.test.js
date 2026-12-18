import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTraumState } from '../src/traum/state.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lintConflictsAndDrafts, runMycel, runMycelScan, MYCEL_SCRIPT } from '../src/traum/mycel.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'traum-state-'));
const item = (id, extra = {}) => ({ id, entryId: 'e', sphere: 'privat', day: '2026-12-01', text: 't', status: 'offen', by: null, ...extra });

test('state survives restart', () => {
  const dir = tmp();
  const file = join(dir, 'sub', 'state.json');
  const a = createTraumState({ file });
  assert.equal(a.done('x'), null);
  assert.equal(a.lastRun(), null);
  a.markDone([{ id: 'x', hash: 'h1' }]);
  a.upsertOpen([item('x#o0')]);
  a.setFirstRunDay('2026-12-10');
  a.setLastRun('2026-12-18T03:00:00.000Z');
  a.resolveOpen('x#o0', 'ruben');
  const b = createTraumState({ file });
  assert.equal(b.done('x'), 'h1');
  assert.equal(b.firstRunDay(), '2026-12-10');
  assert.equal(b.lastRun(), '2026-12-18T03:00:00.000Z');
  assert.deepEqual(b.openItems().map((o) => [o.id, o.status, o.by]), [['x#o0', 'erledigt', 'ruben']]);
  assert.deepEqual(readdirSync(join(dir, 'sub')), ['state.json']); // keine tmp-Reste
  rmSync(dir, { recursive: true });
});

test('upsertOpen keeps status of known items; reportedOpen marks gemeldet', () => {
  const s = createTraumState({ file: join(tmp(), 's.json') });
  s.upsertOpen([item('a#o0')]);
  s.reportedOpen('a#o0');
  s.upsertOpen([item('a#o0'), item('a#o1')]);
  assert.deepEqual(s.openItems().map((o) => o.status), ['gemeldet', 'offen']);
});

test('corrupt state throws', () => {
  const file = join(tmp(), 'state.json');
  writeFileSync(file, '{"done": ');
  assert.throws(() => createTraumState({ file }), /beschädigt/);
});

test('lintConflictsAndDrafts splits relation pairs and draft findings', async () => {
  const json = JSON.stringify({ findings: {
    conflicts: [{ page: 'wiki/a.md', updated: 'x' }, { page: 'wiki/a.md', other: 'wiki/b.md', vorschlag: 'v' }],
    consolidation: [{ kind: 'fehlende Seite', target: 't' }, { kind: 'Entwurf ohne Entscheidung', page: 'wiki/d.md', tage: 40 }],
  } });
  const calls = [];
  const r = await lintConflictsAndDrafts('/v', { run: async (args, o) => { calls.push([args, o]); return json; } });
  assert.deepEqual(r.conflicts.map((c) => c.other), [null, 'wiki/b.md']); // Blockbefunde tragen other: null
  assert.deepEqual(r.drafts.map((d) => d.page), ['wiki/d.md']);
  assert.deepEqual(calls[0][0], ['lint', '/v', '--json']);
});

test('resolveOpen and reportedOpen report whether the id exists', () => {
  const s = createTraumState({ file: join(tmp(), 's.json') });
  s.upsertOpen([item('a#o0')]);
  assert.equal(s.reportedOpen('a#o0'), true);
  assert.equal(s.resolveOpen('nope', 'x'), false);
});

test('runMycel includes stderr in the message', async () => {
  await assert.rejects(
    runMycel(['console.error("kaputt-detail"); process.exit(3)'], { vaultPath: tmp(), python: process.execPath, script: '-e' }),
    (e) => /kaputt-detail/.test(e.message),
  );
});

test('runMycel rejects with German error incl. stderr on non-zero exit', async () => {
  await assert.rejects(
    runMycel(['x'], { vaultPath: '/v', python: process.execPath, script: '-e', }),
    (e) => /mycel\.py/.test(e.message) && /fehlgeschlagen/.test(e.message),
  );
});

test('mycel.py path is resolved next to the sources', () => {
  assert.equal(MYCEL_SCRIPT, fileURLToPath(new URL('../vendor/mycel.py', import.meta.url)));
  assert.ok(existsSync(MYCEL_SCRIPT));
});

/** Fake-mycel: ein Node-Skript mit fester Ausgabe und festem Exit-Code. */
const fakeMycel = (body) => {
  const file = join(tmp(), 'fake-mycel.mjs');
  writeFileSync(file, body);
  return { vaultPath: tmp(), python: process.execPath, script: file };
};

test('runMycelScan without hits returns no paths', async () => {
  const opts = fakeMycel("if (process.argv[2] !== 'scan') process.exit(9); process.exit(0);");
  assert.deepEqual(await runMycelScan(['wiki/a.md'], opts), []);
});

test('runMycelScan treats exit 1 with hit lines as hits, without match text', async () => {
  const opts = fakeMycel([
    "if (process.argv[2] !== 'scan') process.exit(9);",
    "console.log('wiki/a.md:3: api-key (sk-ab1…)');",
    "console.log('wiki/b: c.md:12: iban (DE8937…)');",
    'process.exit(1);',
  ].join('\n'));
  const hits = await runMycelScan(['wiki/a.md', 'wiki/b: c.md', 'wiki/d.md'], opts);
  assert.deepEqual(hits, ['wiki/a.md', 'wiki/b: c.md']);
  assert.doesNotMatch(JSON.stringify(hits), /sk-ab1|DE8937/);
});

test('runMycelScan fails without leaking output on crashes and other exit codes', async () => {
  const crash = fakeMycel("console.log('wiki/a.md:3: api-key (sk-ab1…)'); console.error('Traceback: sk-ab1geheim'); process.exit(1);");
  await assert.rejects(runMycelScan(['wiki/a.md'], crash), (e) => /Secret-Scan/.test(e.message) && !/sk-ab1/.test(e.message));
  const garbage = fakeMycel("console.log('irgendwas sk-ab1geheim'); process.exit(1);");
  await assert.rejects(runMycelScan(['wiki/a.md'], garbage), (e) => !/sk-ab1/.test(e.message));
  const usage = fakeMycel("console.error('usage: sk-ab1'); process.exit(2);");
  await assert.rejects(runMycelScan(['wiki/a.md'], usage), (e) => /Exit 2/.test(e.message) && !/sk-ab1/.test(e.message));
  await assert.rejects(runMycelScan(['wiki/a.md'], { vaultPath: tmp(), python: '/gibt/es/nicht', script: 'x' }), /Secret-Scan/);
});

test('runMycelScan without paths does not call mycel', async () => {
  assert.deepEqual(await runMycelScan([], { vaultPath: tmp(), python: '/gibt/es/nicht', script: 'x' }), []);
});

test('unmarkDone drops watermarks; reopenOpen only reopens resolved points', () => {
  const s = createTraumState({ file: join(tmp(), 'state.json') });
  s.markDone([{ id: 'e1', hash: 'h1' }, { id: 'e2', hash: 'h2' }]);
  s.upsertOpen([item('a#o0'), item('b#o0'), item('c#o0')]);
  s.resolveOpen('a#o0', 'e1');
  s.reportedOpen('b#o0');
  s.unmarkDone(['e1']);
  assert.equal(s.done('e1'), null);
  assert.equal(s.done('e2'), 'h2');
  assert.equal(s.reopenOpen(['a#o0', 'b#o0', 'gibt-es-nicht']), 1);
  const byId = Object.fromEntries(s.openItems().map((o) => [o.id, o]));
  assert.deepEqual([byId['a#o0'].status, byId['a#o0'].by], ['offen', null]);
  assert.equal(byId['b#o0'].status, 'gemeldet', 'nur erledigte Punkte');
});

test('runMycelScan reads the output of the real vendor/mycel.py', async (t) => {
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('python3', ['--version']).status !== 0) return t.skip('python3 fehlt');
  const vaultPath = tmp();
  mkdirSync(join(vaultPath, 'wiki'));
  writeFileSync(join(vaultPath, 'wiki', 'Größe test.md'), 'Key: sk-ant-abcdefghijklmnopqrstuvwxyz0123\n');
  writeFileSync(join(vaultPath, 'wiki', 'sauber.md'), 'Nichts Geheimes.\n');
  assert.deepEqual(await runMycelScan(['wiki/Größe test.md', 'wiki/sauber.md'], { vaultPath }), ['wiki/Größe test.md']);
  assert.deepEqual(await runMycelScan(['wiki/sauber.md'], { vaultPath }), []);
});
