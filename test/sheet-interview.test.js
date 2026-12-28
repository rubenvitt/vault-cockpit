import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanRemarks, fullAnswer, remarkLines } from '../src/sheet/blocks.js';
import { applyRefinement, MAX_ADDED, refineRequest, startInterview } from '../src/sheet/interview.js';

const text = (id, use) => ({ id, kind: 'text', use, question: `Frage ${id}?`, reason: '' });

/** Ein Feuersturm-Rückblick mit vorbereiteten Bausteinen, Abschnitt 1 beantwortet. */
function storm() {
  const blocks = [text('r', 'led'), text('d', 'different'), text('l', 'learned'), text('c', 'course'), text('x', 'next')];
  const sheet = { kind: 'stormReview', blocks, draft: { r: { text: 'Zur Beratung' } }, remarks: {}, situation: '', prep: { system: 'S', input: '{}', ctx: {} } };
  sheet.interview = startInterview(sheet.kind, blocks);
  return sheet;
}
const uses = (sheet) => sheet.interview.steps.map((ids) => ids.map((id) => sheet.blocks.find((b) => b.id === id).use));

test('interview: the guide sets the order, not the count', () => {
  const sheet = storm();
  assert.deepEqual(uses(sheet), [['led'], ['different', 'learned'], ['course', 'next']]);
  const req = refineRequest(sheet, 1);
  const input = JSON.parse(req.input);
  assert.deepEqual(input.after.map((b) => b.use), ['course', 'next']);
  assert.deepEqual(input.later, []);
  assert.equal(input.canAsk, true);
  assert.deepEqual(req.schema.required, ['bridge', 'blocks', 'more', 'join', 'groups']);
  assert.match(req.system, /verenge nicht/, 'der Rahmen gilt weiter dem ganzen Leben');
});

test('interview: an open answer gets its own section of follow-ups before the next one', () => {
  const sheet = storm();
  const more = [
    { id: 'f1', kind: 'text', use: 'note', question: 'Was heißt „zur Beratung“ genau?', reason: '' },
    { id: 'f2', kind: 'choice', use: 'note', question: 'Allein oder mit jemandem?', reason: '', options: [{ id: 'a', text: 'Allein' }, { id: 'b', text: 'Zu zweit' }] },
    { id: 'f3', kind: 'text', use: 'note', question: 'Eine dritte ist zu viel', reason: '' },
    { id: 'f4', kind: 'text', use: 'course', question: 'Kein Zweck außer note', reason: '' },
  ];
  assert.equal(applyRefinement(sheet, 1, { bridge: 'Beratung, aber wie?', blocks: [], more, join: false }), true);
  assert.deepEqual(uses(sheet), [['led'], ['note', 'note'], ['different', 'learned'], ['course', 'next']]);
  assert.deepEqual(sheet.interview.steps[1], ['f1', 'f2']);
  assert.equal(sheet.interview.bridges[1], 'Beratung, aber wie?');
  assert.deepEqual(sheet.interview.refined, [1, 2], 'der Abschnitt danach ist schon überarbeitet');
  assert.equal(sheet.interview.added, 1);
  assert.deepEqual(sheet.blocks.map((b) => b.id), ['r', 'f1', 'f2', 'd', 'l', 'c', 'x'], 'ältere Apps sehen die Nachfragen an ihrer Stelle');
});

test('interview: Claude may fold the following section in; nothing of the guide gets lost', () => {
  const sheet = storm();
  const blocks = [
    { id: 'd', kind: 'text', use: 'different', question: 'Was ist anders?', reason: '' },
    { id: 'c', kind: 'choice', use: 'course', question: 'Stimmt der Kurs?', reason: '', options: [{ id: 'y', text: 'Ja' }, { id: 'n', text: 'Nein' }] },
  ];
  applyRefinement(sheet, 1, { bridge: '', blocks, more: [], join: true });
  assert.deepEqual(uses(sheet), [['led'], ['different', 'learned', 'course', 'next']]);
  assert.equal(sheet.blocks.find((b) => b.id === 'c').kind, 'choice');
  assert.equal(sheet.blocks.find((b) => b.id === 'l').question, 'Frage l?', 'nicht Geliefertes bleibt wie vorbereitet');
});

test('interview: no folding over answers, and only so many follow-up sections', () => {
  const sheet = storm();
  sheet.draft.c = { text: 'Schon beantwortet' };
  applyRefinement(sheet, 1, { bridge: '', blocks: [], more: [], join: true });
  assert.equal(sheet.interview.steps.length, 3);

  const many = storm();
  many.interview.added = MAX_ADDED;
  applyRefinement(many, 1, { bridge: '', blocks: [], more: [text('f', 'note')], join: false });
  assert.equal(many.interview.steps.length, 3);
  assert.equal(JSON.parse(refineRequest(many, 1).input).canAsk, false);

  const ashes = { ...storm(), kind: 'ashes' };
  ashes.blocks = [text('m', 'moment'), text('k', 'keep')];
  ashes.interview = startInterview('ashes', ashes.blocks);
  ashes.draft = { m: { text: 'x' } };
  applyRefinement(ashes, 1, { bridge: '', blocks: [], more: [text('f', 'note')], join: false });
  assert.equal(ashes.interview.steps.length, 2, 'ohne note keine Nachfragen');
});

test('free text: every question takes own words, without changing what the answer does', () => {
  const blocks = [
    { id: 's', kind: 'scale', use: 'energy', question: 'Energie?', min: 1, max: 10 },
    { id: 'k', kind: 'checks', use: 'keep', question: 'Was nimmst du mit?', options: [{ id: 'a', text: 'Abende' }] },
    { id: 't', kind: 'text', use: 'moment', question: 'Moment?' },
  ];
  const raw = { s: { confirmed: false, value: { number: 3, remark: '  eher müde, aber zufrieden ' } }, k: { confirmed: true, value: { options: ['a'], remark: 'und die Morgen' } }, t: { confirmed: true, value: { text: 'x', remark: 'nicht hier' } } };
  const remarks = cleanRemarks(raw, blocks);
  assert.deepEqual(remarks, { s: 'eher müde, aber zufrieden', k: 'und die Morgen' }, 'auch ohne bestätigte Wahl; Textbausteine sind schon Freitext');
  assert.equal(fullAnswer(blocks[1], { options: ['a'] }, remarks.k), 'Abende – Dazu: und die Morgen');
  assert.equal(fullAnswer(blocks[0], undefined, remarks.s), 'Dazu: eher müde, aber zufrieden');
  assert.deepEqual(remarkLines({ blocks, remarks }), ['- Energie? eher müde, aber zufrieden', '- Was nimmst du mit? und die Morgen']);
});

test('interview: Claude splits what depends on an earlier answer; the later part is adapted again', () => {
  const sheet = storm();
  applyRefinement(sheet, 1, { bridge: '', blocks: [], more: [], join: true, groups: [['d'], ['l', 'c', 'zz', 'd'], []] });
  assert.deepEqual(uses(sheet), [['led'], ['different'], ['learned', 'course', 'next']], 'Unbekanntes und Doppeltes fällt weg, Vergessenes kommt zum letzten');
  assert.deepEqual(sheet.interview.refined, [1], 'der abgetrennte Abschnitt wird nach der Antwort noch einmal angepasst');
  assert.deepEqual(sheet.blocks.map((b) => b.id), ['r', 'd', 'l', 'c', 'x']);

  const plain = storm();
  applyRefinement(plain, 1, { bridge: '', blocks: [], more: [], join: false, groups: [] });
  assert.deepEqual(uses(plain), [['led'], ['different', 'learned'], ['course', 'next']], 'ohne Aufteilung ein Abschnitt');
});

test('interview: storm planning asks for the direction before what shows it', () => {
  const blocks = [text('d', 'direction'), text('e', 'evidence'), text('u', 'updrafts')];
  const steps = startInterview('stormPlan', blocks).steps;
  assert.deepEqual(steps, [['d'], ['e', 'u']]);
});

test('texts: what Claude writes for Ruben to read is not cut', async () => {
  const { cleanBlock } = await import('../src/sheet/blocks.js');
  const { bridgeOf } = await import('../src/sheet/interview.js');
  const reason = 'Am 27.12. schreibst du, dass du dich bewegen willst und es heute versuchst. Der Ära-Blick nennt Sport als wiederholbare Routine und ein überall zugängliches System als erreichbar. Im Quartal liegen monatliche INNOQ-Präsenztage und der Open Space im Februar, dazu zwei Reisen.';
  const question = 'Thema des ersten Feuersturms, etwa Januar bis März? Nur dieses ist festgelegt, die drei folgenden sind Vermutungen, die du später anpasst.';
  const b = cleanBlock({ id: 'q1', kind: 'text', use: 'q1', question, reason }, 'flightPlan', {});
  assert.equal(b.reason, reason);
  assert.equal(b.question, question);
  const bridge = 'Du nennst Sport als Routine und ein System, das auch am Wochenende und im Urlaub erreichbar ist. Das ordnet die vier Feuerstürme, und es erklärt, warum der erste Sturm mit dem Alltag beginnt statt mit einem Projekt.';
  assert.equal(bridgeOf({ bridge }), bridge);
});
