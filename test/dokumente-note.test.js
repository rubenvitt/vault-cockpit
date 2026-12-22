import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDocumentNote, parseDeadlines, yamlScalar, NoteError, addMonths, linkTarget } from '../src/dokumente/note.js';
import { parseNote } from '../src/vault/markdown.js';

const ID = '0123456789abcdef0123456789abcdef';
const base = {
  id: ID,
  title: 'Leasingvertrag Dienstwagen',
  category: 'vertrag',
  area: 'Arbeitnehmer',
  captured: new Date('2026-12-14T23:30:00Z'), // in Berlin schon der 15.
  publicUrl: 'https://cockpit.example/',
};

test('Dokument-Notiz: Frontmatter und Text laut Spec', () => {
  const md = renderDocumentNote({
    ...base,
    fields: { vertragspartner: 'ALD Automotive', gueltig_ab: '2025-04-01', km_pro_jahr: 25000, privatnutzung: true, regel: '1 % vom Listenpreis: brutto' },
    summary: '- Laufzeit 36 Monate\n- 25 000 km pro Jahr',
    deadlines: [
      { date: '2027-12-31', title: 'Kündigungsfrist Leasing', task: { ref: 'VCP-9', url: 'https://z/#/aufgabe/1' } },
      { date: '2027-04-01', title: 'HU', repeat: 'jaehrlich' },
    ],
    tags: ['#Auto', 'dokument', 'auto'],
    replaces: '[[Leasingvertrag alt]]',
  });
  assert.equal(md, [
    '---',
    'type: dokument',
    'title: Leasingvertrag Dienstwagen',
    `dokument_id: ${JSON.stringify(ID)}`,
    'kategorie: vertrag',
    'bereich: Arbeitnehmer',
    'vertragspartner: ALD Automotive',
    'gueltig_ab: 2025-04-01',
    'km_pro_jahr: 25000',
    'privatnutzung: true',
    'regel: "1 % vom Listenpreis: brutto"',
    'fristen:',
    '  - datum: 2027-12-31',
    '    titel: Kündigungsfrist Leasing',
    '    aufgabe: VCP-9',
    '  - datum: 2027-04-01',
    '    titel: HU',
    '    wiederholung: jaehrlich',
    'ersetzt: "[[Leasingvertrag alt]]"',
    'tags: [dokument, auto]',
    'erfasst: 2026-12-15',
    '---',
    '',
    '# Leasingvertrag Dienstwagen',
    '',
    '- Laufzeit 36 Monate\n- 25 000 km pro Jahr',
    '',
    'Ersetzt [[Leasingvertrag alt]].',
    '',
    '## Fristen',
    '',
    '- 2027-12-31: Kündigungsfrist Leasing → [VCP-9](https://z/#/aufgabe/1)',
    '- 2027-04-01: HU (jährlich)',
    '',
    '## Original',
    '',
    `Verschlüsselt abgelegt. Öffnen in Laterne: https://cockpit.example/dokumente#${ID}`,
    '',
  ].join('\n'));

  // Der Vault-Parser liest es wie gewollt.
  const note = parseNote(md);
  assert.equal(note.frontmatter.type, 'dokument');
  assert.equal(note.frontmatter.dokument_id, ID);
  assert.equal(note.frontmatter.regel, '1 % vom Listenpreis: brutto');
  assert.deepEqual(note.tags, ['dokument', 'auto']);
  assert.equal(note.dates.created, '2026-12-15');
  assert.equal(note.title, 'Leasingvertrag Dienstwagen');
});

test('Dokument-Notiz: ohne Fristen kein Abschnitt, Tags nur dokument', () => {
  const md = renderDocumentNote({ ...base, area: null, captured: '2026-12-14' });
  assert.doesNotMatch(md, /fristen|## Fristen|bereich/);
  assert.match(md, /\ntags: \[dokument\]\nerfasst: 2026-12-14\n/);
});

test('YAML-Quoting: Sonderzeichen, Leerzeichen, Schlüsselwörter, Zahlen als Text', () => {
  for (const s of ['a: b', 'a #b', '[x]', '{x}', 'a, b', '&a', '*a', '!a', 'a | b', '>a', "it's", '50%', '@x', '`x`', ' x', 'x ', 'yes', 'No', 'null', '~', '2025', '1.5', '-x', '', '2025-13-01']) {
    const y = yamlScalar(s);
    assert.ok(y.startsWith('"'), `${JSON.stringify(s)} → ${y}`);
    assert.equal(JSON.parse(y), s);
  }
  for (const s of ['Arbeitnehmer', 'Kündigung zum 31.12.', 'ALD Automotive GmbH', '2027-12-31']) assert.equal(yamlScalar(s), s);
  assert.equal(yamlScalar(12.5), '12.5');
  assert.equal(yamlScalar(false), 'false');
  assert.throws(() => yamlScalar('a\nb'), NoteError);
  assert.throws(() => yamlScalar(Number.NaN), NoteError);
});

test('YAML-Quoting: " und \\ kommen über den Vault-Parser lesbar zurück', () => {
  const md = renderDocumentNote({
    ...base,
    title: 'Vertrag "Plus" \\ Test',
    fields: { hinweis: 'sag "hi" und \'tschüss\'', pfad: 'C:\\Daten' },
    deadlines: [{ date: '2027-01-01', title: 'Frist "A"' }],
  });
  const { frontmatter } = parseNote(md);
  assert.equal(frontmatter.title, 'Vertrag "Plus" \\ Test');
  assert.equal(frontmatter.pfad, 'C:\\Daten');
  // Mit ' und " zugleich: " wird zu ', damit kein Escape nötig ist.
  assert.equal(frontmatter.hinweis, "sag 'hi' und 'tschüss'");
  assert.equal(parseDeadlines(md)[0].title, 'Frist "A"');
  assert.equal(yamlScalar('sag "hi"'), `'sag "hi"'`);
});

test('Dokument-Notiz: reservierte und ungültige Feldnamen, Zeilenumbrüche', () => {
  for (const key of ['type', 'title', 'dokument_id', 'fristen', 'tags', 'erfasst', 'typ', 'titel']) {
    assert.throws(() => renderDocumentNote({ ...base, fields: { [key]: 'x' } }), /reserviert/, key);
  }
  for (const key of ['Gross', '1a', 'a-b', 'ä', 'a'.repeat(42)]) {
    assert.throws(() => renderDocumentNote({ ...base, fields: { [key]: 'x' } }), /ungültig/, key);
  }
  assert.throws(() => renderDocumentNote({ ...base, fields: { a: { b: 1 } } }), /nur Text/);
  assert.throws(() => renderDocumentNote({ ...base, title: 'a\nb' }), /Zeilenumbrüche/);
  assert.throws(() => renderDocumentNote({ ...base, tags: ['a b'] }), /Tag/);
  assert.throws(() => renderDocumentNote({ ...base, deadlines: [{ date: '2027-02-30', title: 'x' }] }), /kein Datum/);
});

test('parseDeadlines liest die Fristen aus dem Notiztext und aus Objekten', () => {
  const md = renderDocumentNote({
    ...base,
    fields: { danach: 'x' },
    deadlines: [
      { date: '2027-12-31', title: 'Kündigung: spätestens', task: { ref: 'VCP-9' } },
      { date: '2027-04-01', title: 'HU', repeat: 'monatlich' },
    ],
  });
  assert.deepEqual(parseDeadlines(md), [
    { date: '2027-12-31', title: 'Kündigung: spätestens', task: 'VCP-9', repeat: null },
    { date: '2027-04-01', title: 'HU', task: null, repeat: 'monatlich' },
  ]);
  assert.deepEqual(parseDeadlines('# ohne Frontmatter'), []);
  assert.deepEqual(parseDeadlines('---\ntype: dokument\n---\n'), []);
  assert.deepEqual(parseDeadlines({ fristen: [{ datum: '2027-01-01', titel: 'A', aufgabe: 'X-1' }, 'kaputt', { datum: 'bald' }] }), [
    { date: '2027-01-01', title: 'A', task: 'X-1', repeat: null },
  ]);
});

test('Hilfen: Monate addieren, Verweise', () => {
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2027-11-15', 14), '2029-01-15');
  assert.equal(linkTarget('[[Ordner/Notiz|Alias]]'), 'Ordner/Notiz');
  assert.equal(linkTarget('Notiz.md'), 'Notiz');
  assert.throws(() => linkTarget('a]]b'), NoteError);
});
