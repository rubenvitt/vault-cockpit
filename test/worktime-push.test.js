import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorktimePush, isJournalDayFile, worktimeService } from '../src/journal/worktime.js';

let root, calls, status, skipped;
const clock = Date.UTC(2026, 2, 10, 12, 0);
const day = (sphere, date, text = `---\ndate: ${date}\nsphere: ${sphere}\n---\n`) => {
  mkdirSync(join(root, '_System/journal', sphere), { recursive: true });
  writeFileSync(join(root, '_System/journal', sphere, `${date}.md`), text);
};
const fakeFetch = async (url, init) => {
  calls.push({ url, auth: init.headers.authorization, files: JSON.parse(init.body).files });
  return { ok: status < 300, status, json: async () => ({ success: true, data: { skipped } }) };
};
const quiet = { log() {}, warn() {}, error() {} };
const push = (over = {}) =>
  createWorktimePush({ vaultPath: root, url: 'https://worktime.example', token: 'rwt_x', fetch: fakeFetch, now: () => clock, log: quiet, ...over });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-worktime-'));
  calls = [];
  status = 201;
  skipped = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('isJournalDayFile erkennt nur Tagesdateien einer Sphäre', () => {
  assert.equal(isJournalDayFile('_System/journal/arbeit/2026-03-10.md'), true);
  assert.equal(isJournalDayFile('_System/journal/2026-03-10.md'), false);
  assert.equal(isJournalDayFile('_System/journal/arbeit/notiz.md'), false);
  assert.equal(isJournalDayFile('inbox/2026-03-10.md'), false);
});

test('schickt Tagesdateien im Zeitfenster mit Token, danach nur geänderte', async () => {
  day('arbeit', '2026-03-10');
  day('privat', '2026-03-09');
  day('privat', '2026-01-01'); // außerhalb von 14 Tagen
  const p = push();
  await p.round();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://worktime.example/api/tracking/journal');
  assert.equal(calls[0].auth, 'Bearer rwt_x');
  assert.equal(calls[0].files.length, 2);

  await p.round();
  assert.equal(calls.length, 1, 'unverändert: nichts senden');

  const file = join(root, '_System/journal/arbeit/2026-03-10.md');
  writeFileSync(file, '---\ndate: 2026-03-10\nsphere: arbeit\n---\n### 09:00–10:00 · Neu\n');
  utimesSync(file, new Date(clock), new Date(clock + 1000));
  await p.round();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].files.length, 1);
  assert.equal(worktimeService(p).state, 'ok');
});

test('Fehler vom Server: Datei bleibt offen und der Zustand meldet ihn', async () => {
  day('arbeit', '2026-03-10');
  status = 503;
  const p = push();
  await p.round();
  assert.equal(worktimeService(p).state, 'error');
  status = 201;
  await p.round();
  assert.equal(calls.length, 2, 'beim nächsten Lauf erneut gesendet');
  assert.equal(worktimeService(p).state, 'ok');
});

test('ohne Adresse oder Token aus', async () => {
  day('arbeit', '2026-03-10');
  const p = push({ token: '' });
  await p.round();
  assert.equal(p.enabled, false);
  assert.equal(calls.length, 0);
  assert.equal(worktimeService(p).state, 'off');
});

test('gelöschte Tagesdatei geht als leerer Tag raus, Symlinks gar nicht', async () => {
  day('arbeit', '2026-03-10');
  const outside = join(root, 'geheim.md');
  writeFileSync(outside, 'fremd');
  mkdirSync(join(root, '_System/journal/privat'), { recursive: true });
  symlinkSync(outside, join(root, '_System/journal/privat/2026-03-09.md'));
  const p = push();
  await p.round();
  assert.equal(calls[0].files.length, 1, 'Symlink übersprungen');

  unlinkSync(join(root, '_System/journal/arbeit/2026-03-10.md'));
  await p.round();
  assert.deepEqual(calls[1].files, ['---\ndate: 2026-03-10\nsphere: arbeit\n---\n']);
  await p.round();
  assert.equal(calls.length, 2, 'Löschung nur einmal');
});

test('vom Server verworfene Dateien landen im Zustand', async () => {
  day('arbeit', '2026-03-10');
  skipped = 1;
  const p = push();
  await p.round();
  assert.equal(worktimeService(p).state, 'error');
  assert.match(worktimeService(p).summary, /verworfen/);
});

test('aus dem Zeitfenster gefallene Tage gelten nicht als gelöscht', async () => {
  day('arbeit', '2026-03-10');
  let t = clock;
  const p = push({ now: () => t });
  await p.round();
  t = clock + 20 * 86_400_000;
  await p.round();
  assert.equal(calls.length, 1);
});
