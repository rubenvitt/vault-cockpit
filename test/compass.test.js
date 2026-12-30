import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { findCompass } from '../src/cockpit/compass.js';
import { phoenixOverview } from '../src/cockpit/phoenix.js';
import { buildIndex, openIndex } from '../src/vault/index.js';
import { compilePolicy } from '../src/vault/policy.js';
import { compassBlock, renderPhoenix } from '../src/sheet/page.js';

const quiet = { info() {}, warn() {}, error() {} };

function indexOf(notes) {
  const root = mkdtempSync(join(tmpdir(), 'vc-compass-'));
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const policy = compilePolicy({});
  let index;
  buildIndex({ vaultPath: root, dbPath: ':memory:', policy, logger: quiet, persist: (db, vp) => (index = openIndex(db, { vaultPath: vp, policy })) });
  return index;
}

const FLIGHT = '---\ntype: flug\nstatus: aktiv\nzeitraum: "2030"\nstart: 2030-01-01\nende: 2030-12-31\n---\n# Flug 2030\n\n## Kurs\n\n2030 geht es um **Ruhe**, weil [[Ära 9|die Ära]] sie braucht.\n\n## Themen je Sturm\n';
const STORM = '---\ntype: feuersturm\nstatus: aktiv\nstart: 2030-01-07\nende: 2030-03-31\nflug: "[[Flug 2030]]"\n---\n# Feuersturm: 2030-Q1\n\n## Richtung\n\nBis Ende März will ich zweimal die Woche laufen.\n\n## Woran man es sieht\n\nZwei Läufe.\n\n## Aufwinde\n\n- Erster Lauf (W2)\n- Zehn Kilometer (W8)\n\n## Reisewochen\n\n- keine\n';
const OLD = '---\ntype: feuersturm\nstatus: abgeschlossen\nstart: 2029-09-24\nende: 2029-12-16\n---\n# Alt\n\n## Richtung\n\nAlt.\n';
const NOTES = { 'p/flüge/Flug 2030.md': FLIGHT, 'p/feuerstürme/Feuersturm 2030-Q1.md': STORM, 'p/_archiv/Feuersturm 2029-Q4.md': OLD };

test('compass: running flight and storm with week number, plain course, upwinds', () => {
  const index = indexOf(NOTES);
  const c = findCompass(index, { date: '2030-01-23', monday: '2030-01-21' });
  assert.deepEqual(c.flight, { path: 'p/flüge/Flug 2030.md', title: 'Flug 2030', course: '2030 geht es um Ruhe, weil die Ära sie braucht.', startsOn: null });
  assert.equal(c.storm.label, '2030-Q1');
  assert.equal(c.storm.number, 3);
  assert.equal(c.storm.weeks, 12);
  assert.equal(c.storm.direction, 'Bis Ende März will ich zweimal die Woche laufen.');
  assert.deepEqual(c.storm.upwinds, ['Erster Lauf (W2)', 'Zehn Kilometer (W8)']);
  assert.equal(c.storm.startsOn, null);
});

test('compass: in the week before, the next flight and storm count as starting soon', () => {
  const index = indexOf(NOTES);
  const c = findCompass(index, { date: '2029-12-30', monday: '2029-12-24' });
  assert.equal(c.flight.startsOn, '2030-01-01');
  assert.equal(c.storm.number, null);
  assert.equal(c.storm.startsOn, '2030-01-07');
});

test('compass: nothing near, nothing shown; a closed storm does not count', () => {
  const index = indexOf(NOTES);
  assert.equal(findCompass(index, { date: '2029-11-01', monday: '2029-10-29' }), null);
  assert.equal(compassBlock(null), '');
});

test('compass block: one summary line, rows link to their notes, missing levels drop out', () => {
  const index = indexOf(NOTES);
  const html = compassBlock(findCompass(index, { date: '2030-01-23', monday: '2030-01-21' }));
  assert.match(html, /<summary>.*Flug 2030 → 2030-Q1 · Woche 3 von 12/);
  assert.match(html, /href="\/notiz\?pfad=p%2Ffl%C3%BCge%2FFlug%202030\.md"/);
  assert.match(html, /<li>Zehn Kilometer \(W8\)<\/li>/);
  const stormOnly = compassBlock({ flight: null, storm: { path: 'x.md', title: 'Feuersturm X', label: 'X', direction: null, upwinds: [], number: null, weeks: 12, startsOn: '2030-01-07' } });
  assert.match(stormOnly, /X · beginnt am 7\. Januar/);
  assert.doesNotMatch(stormOnly, /Kurs/);
});

// --- Phönix-Übersicht --------------------------------------------------------


const ERA = '---\ntype: phönix-ära\n---\n# Ära 9\n\n## Langzeitvision\n\n> *Stand: gestern*\n\nIch lebe **ruhig**.\n\n## Kernwerte\n';
const FLIGHT_FULL = `${FLIGHT.replace('---\n# Flug', 'ära: "[[Ära 9]]"\n---\n# Flug')}\n| Sturm | Thema | Status |\n|-------|-------|--------|\n| 2030-Q1 | Laufen | 🔥 geplant |\n| 2030-Q2 | Schwimmen | Vermutung |\n\n## Feste Termine\n\n- 01.05. Fest\n\n## Was draußen bleibt\n\n- Marathon\n`;
const WEEK = (n, start, goal) => `---\ntype: 1-wochen-feuer\nfeuersturm: "[[Feuersturm 2030-Q1]]"\nwoche: W${n}\nzeitraum: "${start} – x"\n---\n# W${n}\n\n## Feuer-Ziel\n\n${goal}\n`;
const WEEK_REVIEW = '---\ntype: feuer-review\nfeuersturm: "[[Feuersturm 2030-Q1]]"\nfeuer: "[[Feuer W1 - 2030-Q1]]"\nwoche: W1\nentscheidung: weiter\n---\n# R\n';
const OLD_REVIEW = '---\ntype: feuersturm-review\nfeuersturm: "[[Feuersturm 2029-Q4]]"\n---\n# R\n';
const FULL = {
  ...NOTES,
  'p/flüge/Flug 2030.md': FLIGHT_FULL,
  'p/Ära 9.md': ERA,
  'p/feuer/Feuer W2 - 2030-Q1.md': WEEK(2, '14.01.2030', 'Zweiter Lauf'),
  'p/feuer/Feuer W1 - 2030-Q1.md': WEEK(1, '07.01.2030', 'Schuhe **kaufen**'),
  'p/reviews/Feuer-Review W1 - 2030-Q1.md': WEEK_REVIEW,
  'p/_archiv/Feuersturm-Review Feuersturm 2029-Q4.md': OLD_REVIEW,
};

test('phoenix overview: era vision without the quote, flight themes and dates, storm weeks with decisions, past storms', () => {
  const o = phoenixOverview(indexOf(FULL), { date: '2030-01-16', monday: '2030-01-14' });
  assert.deepEqual(o.era, { path: 'p/Ära 9.md', title: 'Ära 9', vision: 'Ich lebe ruhig.' });
  assert.deepEqual(o.flight.themes, [{ storm: '2030-Q1', theme: 'Laufen', status: '🔥 geplant' }, { storm: '2030-Q2', theme: 'Schwimmen', status: 'Vermutung' }]);
  assert.deepEqual([o.flight.dates, o.flight.outside], [['01.05. Fest'], ['Marathon']]);
  assert.equal(o.storm.number, 2);
  assert.equal(o.storm.sign, 'Zwei Läufe.');
  assert.deepEqual(o.storm.travel, ['keine']);
  assert.deepEqual(o.storm.fires.map((w) => [w.number, w.start, w.goal, w.review?.decision ?? null]), [[1, '2030-01-07', 'Schuhe kaufen', 'weiter'], [2, '2030-01-14', 'Zweiter Lauf', null]]);
  assert.deepEqual(o.past.map((p) => [p.label, p.start, p.end, p.review?.path]), [['2029-Q4', '2029-09-24', '2029-12-16', 'p/_archiv/Feuersturm-Review Feuersturm 2029-Q4.md']]);
});

test('phoenix page: levels top down, current week bold, past storm links its review; empty vault says so', () => {
  const ctx = { url: new URL('https://vault.test/phoenix'), user: 'r', tz: 'Europe/Berlin', write: { csrf: 'c', back: '/phoenix' }, flash: null, alert: '' };
  const html = renderPhoenix(phoenixOverview(indexOf(FULL), { date: '2030-01-16', monday: '2030-01-14' }), ctx);
  assert.ok(html.indexOf('Feuersturm 2030-Q1') < html.indexOf('>Flug 2030<') && html.indexOf('>Flug 2030<') < html.indexOf('Ära 9'));
  assert.match(html, /Woche 2 von 12<\/span>/);
  assert.match(html, /class="phoenix-row is-current"[^>]*><span><b>W2<\/b> Zweiter Lauf/);
  assert.match(html, /<b>W1<\/b> Schuhe kaufen<\/span><span class="meta">7\.1\. · weiter/);
  assert.match(html, /href="\/notiz\?pfad=p%2F_archiv%2FFeuersturm-Review%20Feuersturm%202029-Q4\.md"/);
  const empty = renderPhoenix({ date: '2030-01-16', era: null, flight: null, storm: null, past: [] }, ctx);
  assert.match(empty, /noch keine Notizen/);
});
