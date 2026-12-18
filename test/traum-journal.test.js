import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJournalDay, listJournalDays } from '../src/traum/journal.js';

const text = readFileSync(new URL('./fixtures/traum/journal/privat/2026-12-10.md', import.meta.url), 'utf8');
const entries = parseJournalDay(text, { sphere: 'privat', day: '2026-12-10' });
const byStart = (s) => entries.find((e) => e.start === s);

test('parses heading, project, session, kind', () => {
  const e = byStart('10:00');
  assert.deepEqual(
    { start: e.start, end: e.end, title: e.title, project: e.project, session: e.session, kind: e.kind, id: e.id },
    { start: '10:00', end: '10:20', title: 'Abschluss', project: 'demo-app', session: 'aaaa1111', kind: 'final', id: 'privat/2026-12-10/aaaa1111/10:00' },
  );
  assert.match(e.hash, /^[0-9a-f]{64}$/);
  assert.equal(e.context, 'Die Sitzung ist beendet.');
  assert.deepEqual(e.bullets, ['Ergebnis zusammengefasst']);
});

test('extracts insights without the tag', () => {
  assert.deepEqual(byStart('10:00').insights, ['Kleine Schritte tragen weiter.']);
});

test('joins wrapped lines and keeps several insights', () => {
  const e = byStart('08:20');
  assert.deepEqual(e.bullets, ['Stichpunkt mit Umbruch, der in der nächsten Zeile weitergeht']);
  assert.deepEqual(e.insights, ['Erste Zeile der Erkenntnis, zweite Zeile derselben Erkenntnis.', 'Zweite, eigene Erkenntnis.']);
});

test('keeps every auto entry of a session', () => {
  assert.equal(entries.filter((e) => e.session === 'aaaa1111').length, 4);
  assert.equal(entries.filter((e) => e.session === 'aaaa1111' && e.kind === 'auto').length, 3);
});

test('collapses duplicate session+start, last wins', () => {
  const dup = entries.filter((e) => e.session === 'cccc3333');
  assert.equal(dup.length, 1);
  assert.equal(dup[0].title, 'Zweite Fassung');
  assert.deepEqual(dup[0].bullets, ['Neuer Stand']);
});

test('entry without insight or open still returned', () => {
  const e = byStart('08:40');
  assert.deepEqual([e.insights, e.open, e.bullets], [[], [], ['Datei umbenannt']]);
});

test('manual kind accepted, several open items', () => {
  const e = byStart('09:00');
  assert.equal(e.kind, 'manual');
  assert.deepEqual(e.open, ['Erster offener Punkt.', 'Zweiter offener Punkt.']);
});

test('hash changes with the raw text', () => {
  const other = parseJournalDay(text.replace('Neuer Stand', 'Anderer Stand'), { sphere: 'privat', day: '2026-12-10' });
  assert.notEqual(other.find((e) => e.start === '09:30').hash, byStart('09:30').hash);
  assert.equal(other.find((e) => e.start === '10:00').hash, byStart('10:00').hash);
});

test('listJournalDays filters and sorts', () => {
  const vault = mkdtempSync(join(tmpdir(), 'traum-j-'));
  const put = (sphere, day) => {
    mkdirSync(join(vault, '_System/journal', sphere), { recursive: true });
    writeFileSync(join(vault, '_System/journal', sphere, `${day}.md`), '');
  };
  put('privat', '2026-12-10');
  put('privat', '2026-12-05');
  put('arbeit', '2026-12-10');
  put('arbeit', '2026-12-18');
  writeFileSync(join(vault, '_System/journal/arbeit/notes.md'), '');
  assert.deepEqual(
    listJournalDays(vault, { before: '2026-12-18' }).map((d) => `${d.day}/${d.sphere}`),
    ['2026-12-05/privat', '2026-12-10/arbeit', '2026-12-10/privat'],
  );
  assert.deepEqual(listJournalDays(mkdtempSync(join(tmpdir(), 'traum-j-')), { before: '2027-01-01' }), []);
});

const P = { sphere: 'privat', day: '2026-12-10' };

test('parses CRLF file like LF', () => {
  const crlf = parseJournalDay(text.replace(/\n/g, '\r\n'), P);
  assert.deepEqual(crlf, entries);
});

test('hyphen heading and two spaces still parsed', () => {
  const [a, b] = parseJournalDay('###  08:00-08:10 - Eins\n- **Projekt:** p · **Session:** `s1` · auto\n\n### 09:00 · Zwei\n- x\n', P);
  assert.deepEqual([a.start, a.end, a.title, a.session], ['08:00', '08:10', 'Eins', 's1']);
  assert.deepEqual([b.start, b.end, b.title, b.bullets], ['09:00', null, 'Zwei', ['x']]);
});

test('unparseable heading kept as unparsed entry with insights', () => {
  const [e] = parseJournalDay('### Vormittag irgendwas\n- 💡 **Erkenntnis:** Bleibt. #mycel-candidate\n', P);
  assert.deepEqual([e.kind, e.title, e.start, e.end, e.insights], ['unparsed', 'Vormittag irgendwas', null, null, ['Bleibt.']]);
});

test('entries without Projekt line do not collapse', () => {
  const r = parseJournalDay('### 08:00–08:10 · A\n- eins\n\n### 08:00–08:10 · B\n- zwei\n', P);
  assert.equal(r.length, 2);
  assert.notEqual(r[0].id, r[1].id);
  assert.equal(r[0].session, '');
});

test('continuation after Projekt line goes to context', () => {
  const [e] = parseJournalDay('### 08:00–08:10 · A\n- **Projekt:** p · **Session:** `s` · auto\n  weiter\n', P);
  assert.equal(e.context, 'weiter');
});
