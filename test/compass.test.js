import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { findCompass } from '../src/cockpit/compass.js';
import { buildIndex, openIndex } from '../src/vault/index.js';
import { compilePolicy } from '../src/vault/policy.js';
import { compassBlock } from '../src/sheet/page.js';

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
