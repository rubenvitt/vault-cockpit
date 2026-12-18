import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTraumState } from '../src/traum/state.js';
import { lintConflictsAndDrafts, runMycel } from '../src/traum/mycel.js';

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
