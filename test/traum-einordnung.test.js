import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEinordnung, digestEinordnung, findCandidates, searchWords } from '../src/traum/einordnung.js';
import { createTraumState } from '../src/traum/state.js';

const rules = { terms: ['Geheimkunde'] };
const point = (id, text) => ({ id, text, day: '2026-12-20', status: 'offen' });
const freshState = () => createTraumState({ file: join(mkdtempSync(join(tmpdir(), 'traum-einordnung-')), 's.json') });

test('searchWords picks the two longest distinctive words', () => {
  assert.deepEqual(searchWords('Den Screenshot-Workflow reparieren, sobald VCP-12 gemergt ist'), ['Screenshot-Workflow', 'reparieren']);
  assert.deepEqual(searchWords('CI abwarten'), ['abwarten']);
});

test('findCandidates looks up named refs and searches, skips deny terms and stops on an outage', async () => {
  const calls = [];
  const zunder = {
    async getTask(ref) {
      calls.push(['get', ref]);
      if (ref === 'ZUN-404') throw new Error('Aufgabe nicht gefunden');
      return { ref, title: `Aufgabe ${ref}`, status: 'review' };
    },
    async search(q) {
      calls.push(['search', q]);
      return [{ ref: 'ZUN-7', title: 'Workflow reparieren', status: 'done' }, { ref: 'ZUN-8', title: 'Bei Geheimkunde nachfragen', status: 'open' }];
    },
  };
  const r = await findCandidates({
    zunder, rules,
    points: [point('a', 'PR zu VCP-12 wartet, ZUN-404 auch, Workflow reparieren'), point('b', 'Geheimkunde anrufen')],
  });
  assert.equal(r.error, null);
  assert.deepEqual(r.candidates.a.map((c) => `${c.ref}:${c.status}`), ['VCP-12:review', 'ZUN-7:done']);
  assert.equal(r.candidates.b, undefined, 'Punkt mit Deny-Begriff geht nicht an Zunder');
  assert.ok(!calls.some(([, q]) => /Geheimkunde/.test(q)));

  const down = await findCandidates({ zunder: { search: async () => { throw new Error('fetch failed'); } }, rules, points: [point('a', 'Workflow reparieren dringend')] });
  assert.equal(down.error, 'fetch failed');

  let n = 0;
  await findCandidates({ zunder: { search: async () => { n += 1; return []; } }, rules, maxCalls: 2, points: ['eins', 'zwei', 'drei'].map((w) => point(w, `Workflow ${w}-reparieren dringend`)) });
  assert.equal(n, 2, 'höchstens maxCalls Aufrufe');
});

test('digest and apply: kinds become statuses, unclear stays open, links keep the ref', () => {
  const state = freshState();
  state.upsertOpen(['a', 'b', 'c', 'd', 'e'].map((id) => point(id, id)));
  const { items, ignored } = digestEinordnung({
    raw: [
      { id: 'a', art: 'laeuft', beleg: 'PR offen', aufgabe: '' },
      { id: 'b', art: 'unklar', beleg: '', aufgabe: '' },
      { id: 'c', art: 'aufgabe', beleg: '', aufgabe: 'ZUN-1' },
      { id: 'd', art: 'aufgabe', beleg: '', aufgabe: '' },
      { id: 'e', art: 'quatsch', beleg: 'x', aufgabe: '' },
      { id: 'a', art: 'erledigt', beleg: 'zweimal', aufgabe: '' },
    ],
    offered: new Set(['a', 'b', 'c', 'd', 'e']),
    refs: new Set(['ZUN-1']),
    mask: (t) => t,
  });
  assert.equal(ignored, 1);
  const prevs = [];
  const out = applyEinordnung({ items, state, classified: (id, prev) => prevs.push({ id, prev }) });
  assert.deepEqual(out, { laeuft: 1, erledigt: 0, hinfaellig: 0, unklar: 1, verknuepft: ['ZUN-1'] });
  const s = (id) => state.openItem(id);
  assert.deepEqual([s('a').status, s('b').status, s('b').einordnung, s('c').status, s('c').ref, s('d').status], ['laeuft', 'offen', 'unklar', 'uebernommen', 'ZUN-1', 'offen']);
  state.restoreOpen(prevs);
  assert.deepEqual(['a', 'b', 'c'].map((id) => [s(id).status, s(id).einordnung, s(id).ref]), [['offen', undefined, undefined], ['offen', undefined, undefined], ['offen', undefined, undefined]]);
});
