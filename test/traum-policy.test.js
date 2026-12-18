import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePolicy, deniedTerm, filterWorkEntry } from '../src/traum/policy.js';

const md = readFileSync(new URL('./fixtures/traum/traum-policy.md', import.meta.url), 'utf8');
const rules = { terms: ['SEW', 'gitlab.innoq'], patterns: [] };
const entry = (over = {}) => ({
  id: 'arbeit/2026-12-10/s/10:00', sphere: 'arbeit', day: '2026-12-10', session: 's', start: '10:00', end: '11:00',
  title: 'Cache-Muster', kind: 'auto', project: 'geheim', context: 'Ein Kontext', bullets: ['a'], insights: ['b'], open: ['c'], ...over,
});

test('parses deny terms from policy format', () => {
  const p = parsePolicy(md);
  assert.deepEqual(p.terms, ['ACME', 'Vorgang #', 'git.example', 'Musterkunde GmbH', 'Projekt Nordlicht']);
  assert.deepEqual(p.patterns, ['raw/kunden/', '/acme/', 'raw/intern-']);
});

test('matches case-insensitive and inside words', () => {
  assert.equal(deniedTerm('Der SEW-Kunde', rules), 'SEW');
  assert.equal(deniedTerm('wegen sew', rules), 'SEW');
  assert.equal(deniedTerm('Harmlos', rules), null);
  assert.equal(deniedTerm('SEW', { terms: [], patterns: [] }), null);
});

test('strips project from work entry', () => {
  const input = entry();
  const out = filterWorkEntry(input, rules);
  assert.equal(out.project, null);
  assert.equal(out.title, 'Cache-Muster');
  assert.equal(input.project, 'geheim');
});

test('drops entry with denied term in open item', () => {
  assert.equal(filterWorkEntry(entry({ open: ['Rückfrage an sew'] }), rules), null);
});

test('drops entry with denied term in title, context, bullets or insights', () => {
  for (const over of [{ title: 'SEW' }, { context: 'bei SEW' }, { bullets: ['SEW'] }, { insights: ['gitlab.innoq/x'] }]) {
    assert.equal(filterWorkEntry(entry(over), rules), null);
  }
});

test('empty policy throws', () => {
  assert.throws(() => parsePolicy(''), /keine Deny-Begriffe/);
  assert.throws(() => parsePolicy('## Deny-Begriffe (x)\n\n , \n'), /keine Deny-Begriffe/);
});

test('renamed deny heading throws', () => {
  assert.throws(() => parsePolicy(md.replace('Deny-Begriffe', 'Sperrbegriffe')), /keine Deny-Begriffe/);
});

test('entry with null fields is filtered without throwing', () => {
  const out = filterWorkEntry(entry({ title: null, context: undefined, bullets: null, insights: undefined, open: null }), { terms: ['null', 'undefined'], patterns: [] });
  assert.equal(out.project, null);
});

test('matches across case of ß and ss', () => {
  assert.equal(deniedTerm('STRASSE', { terms: ['Straße'], patterns: [] }), 'Straße');
  assert.equal(deniedTerm('straße', { terms: ['Strasse'], patterns: [] }), 'Strasse');
});

test('matches NFD text against NFC term', () => {
  assert.equal(deniedTerm('Mu\u0308ller', { terms: ['M\u00fcller'], patterns: [] }), 'M\u00fcller');
});

test('matches multi-word term across newline or double space', () => {
  const r = { terms: ['Musterkunde GmbH'], patterns: [] };
  assert.equal(deniedTerm('Musterkunde\nGmbH', r), 'Musterkunde GmbH');
  assert.equal(deniedTerm('musterkunde  gmbh', r), 'Musterkunde GmbH');
});

test('deny term with umlaut matches ascii spelling', () => {
  assert.equal(deniedTerm('Termin bei Mueller', { terms: ['Müller'], patterns: [] }), 'Müller');
  assert.equal(deniedTerm('GROESSE und SCHOEN', { terms: ['Größe'], patterns: [] }), 'Größe');
});

test('deny term in ascii spelling matches umlaut text', () => {
  assert.equal(deniedTerm('Termin bei MÜLLER', { terms: ['Mueller'], patterns: [] }), 'Mueller');
  assert.equal(deniedTerm('Ku\u0308hlhaus', { terms: ['kuehlhaus'], patterns: [] }), 'kuehlhaus');
});
