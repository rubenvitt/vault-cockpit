import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActionError } from '../src/cockpit/actions.js';
import { cleanAnswers } from '../src/sheet/blocks.js';
import { answersFromForm, renderSheet, renderToday, sheetPages, slotOf } from '../src/sheet/page.js';

const ctx = (path = '/heute') => ({ url: new URL(`https://vault.test${path}`), user: 'ruben', tz: 'Europe/Berlin', write: { csrf: 'c', back: path }, flash: null, alert: '' });

const BLOCKS = [
  { id: 'flame', kind: 'timeslot', use: 'flame', question: 'Wann brennt die Flamme?', reason: 'Erste Lücke', options: [{ id: 't1', text: 'Schreiben' }, { id: 't2', text: 'Lesen' }], suggestion: { from: '09:00', to: '10:00', task: 't1' } },
  { id: 'tasks', kind: 'sort', use: 'tasks', question: 'Was kommt dran?', reason: '', options: [{ id: 't1', text: 'Schreiben' }, { id: 't2', text: 'Lesen' }], buckets: [{ id: 'heute', text: 'Heute' }, { id: 'spaeter', text: 'Später' }], suggestion: { heute: ['t1'], spaeter: ['t2'] } },
  { id: 'energy', kind: 'scale', use: 'note', question: 'Energie?', reason: '', min: 1, max: 5 },
  { id: 'mood', kind: 'choice', use: 'note', question: 'Worauf freust du dich?', reason: '', options: [{ id: 'a', text: 'Hund' }, { id: 'b', text: 'Abend' }], suggestion: ['a'] },
  { id: 'list', kind: 'checks', use: 'note', question: 'Was davon?', reason: '', options: [{ id: 'x', text: 'X <b>' }, { id: 'y', text: 'Y' }], suggestion: [] },
  { id: 'res', kind: 'compare', use: 'results', question: 'Wie lief es?', reason: '', options: [{ id: 't1', text: 'Schreiben' }], buckets: [{ id: 'done', text: 'erledigt' }, { id: 'partly', text: 'teilweise' }], suggestion: {} },
  { id: 'free', kind: 'text', use: 'note', question: 'Was noch?', reason: '' },
];
const sheet = (extra = {}) => ({ id: '2026-12-28-plan', date: '2026-12-28', kind: 'plan', revision: 3, free: false, state: 'open', situation: 'Ruhiger Tag <i>', blocks: BLOCKS, answers: {}, entries: [], evaluation: null, ...extra });
const day = (extra = {}) => ({
  date: '2026-12-28', today: '2026-12-28', free: false, goal: 'Fokus <script>', reviewHour: 18,
  tasks: [{ id: 't1', title: 'Schreiben', status: 'open', done: false, flame: true, running: true, url: 'https://zunder.test/#/aufgabe/t1' }],
  done: [{ id: 't3', title: 'Erledigt', status: 'done', done: true, url: null }],
  events: [{ title: 'Zahnarzt', date: '2026-12-28', allDay: false, from: '14:00', to: '14:45', location: 'Praxis' }],
  upcoming: [{ title: 'Silvester', date: '2026-12-31', allDay: false, from: '19:00', to: '23:00', location: null }],
  sources: { zunder: { ok: true }, calendar: { ok: false } },
  inbox: [{ id: 'i1', text: 'Futter', state: 'open' }, { id: 'i2', text: 'weg', state: 'removed' }],
  plan: sheet(), review: null, busy: [], weekly: null, rituals: [],
  ...extra,
});

test('Heute: Fokus, Bogen als Kasten, Eingang, Aufgaben, Termine, Schnelleingabe', () => {
  const morning = new Date('2026-12-28T08:00:00Z');
  const html = renderToday(day(), ctx(), { canToggle: true, now: morning });
  assert.match(html, /<h1>Montag<\/h1><span class="meta">28\. Dezember<\/span>/);
  assert.match(html, /Fokus &lt;script&gt;/);
  assert.doesNotMatch(html, /blatt-focus-list/);
  const lists = renderToday(day({ also: ['Steuer <b>', 'Oma'], later: [] }), ctx(), { now: morning });
  assert.match(lists, /<div class="blatt-focus-list"><span class="meta">Außerdem<\/span><ul><li>Steuer &lt;b&gt;<\/li><li>Oma<\/li><\/ul><\/div><\/div>/);
  assert.doesNotMatch(lists, /Bewusst später/);
  assert.match(html, /Gerade nicht erreichbar: Kalender\./);
  assert.match(html, /<article class="blatt-card is-open">[^]*Tagesplanung[^]*bereit[^]*href="\/heute\/bogen\?art=plan&amp;datum=2026-12-28" class="btn wide primary">Tag planen<\/a>/);
  // Eingang ohne Zurückgenommenes, mit den Zielen der App.
  assert.match(html, /Futter/);
  assert.doesNotMatch(html, />weg</);
  assert.match(html, /action="\/aktion\/eingang\/umlenken"[^]*name="ziel" value="task"/);
  // Aufgaben mit Abhaken über /aktion/status, Flamme fett, Erledigtes durchgestrichen.
  assert.match(html, /action="\/aktion\/status" class="tick">[^]*name="status" value="done"[^]*aria-label="Erledigen: Schreiben"/);
  assert.match(html, /Flamme brennt/);
  assert.match(html, /<li class="blatt-task is-done">/);
  assert.match(html, /<span class="blatt-time">14:00–14:45<\/span>/);
  assert.match(html, /Danach[^]*Do 31\.12\. 19:00/);
  assert.match(html, /<form method="post" action="\/aktion\/eingang" class="blatt-capture">/);
  assert.match(html, /href="\/heute" class="nav-link" aria-current="page"/);
  // Ohne Aktionen kein Formular zum Abhaken.
  assert.doesNotMatch(renderToday(day(), ctx(), { now: morning }), /class="tick"/);
  // Ab der Stunde für den Abschluss ist er dran, die Planung bleibt als Zeile.
  const late = renderToday(day(), ctx(), { now: new Date('2026-12-28T18:30:00Z') });
  assert.match(late, /<article class="blatt-card is-open">[^]*Tagesabschluss/);
  assert.match(late, /art=plan&amp;datum=2026-12-28" class="blatt-line"><span>Tagesplanung<\/span><span class="blatt-state">bereit/);
});

test('Heute: am Abend ist der Abschluss dran, Wochenbögen am Montag oben, freier Tag ohne Aufgaben', () => {
  const evening = renderToday(day({ date: '2026-12-27', plan: null }), ctx());
  assert.match(evening, /<article class="blatt-card is-open">[^]*Tagesabschluss[^]*Vorbereiten/);
  assert.match(evening, /href="\/heute\/bogen\?art=plan&amp;datum=2026-12-27" class="blatt-line">/);
  const monday = renderToday(day({ plan: null, weekly: { review: { ok: true, date: '2026-12-21', sheet: null }, plan: { ok: true, date: '2026-12-28', sheet: null, hint: 'Erst der Rückblick' } } }), ctx());
  assert.ok(monday.indexOf('Wochenrückblick') < monday.indexOf('Wochenplanung'));
  assert.match(monday, /<article class="blatt-card is-open">[^]*Wochenrückblick/);
  assert.match(monday, /Erst der Rückblick/);
  const free = renderToday(day({ free: true }), ctx());
  assert.match(free, /Heute ist frei\./);
  assert.doesNotMatch(free, /Aufgaben/);
  assert.match(free, /Ein Satz für den Tag/);
});

test('Bogen: alle Bausteine als Formular, mit Claudes Vorschlag vorbelegt', () => {
  const html = renderSheet(day(), 'plan', ctx('/heute/bogen?art=plan&datum=2026-12-28'));
  assert.match(html, /<form method="post" action="\/aktion\/blatt\/formular" class="bogen">/);
  assert.match(html, /name="id" value="2026-12-28-plan"[^]*name="fassung" value="3"[^]*name="sendung" value="[0-9a-f-]{36}"/);
  assert.match(html, /Ruhiger Tag &lt;i&gt;/);
  assert.match(html, /name="b:flame:from" value="09:00"/);
  assert.match(html, /<option value="t1" selected>Schreiben<\/option>/);
  assert.match(html, /name="b:tasks:sort:t2"><option value="">—<\/option><option value="heute">Heute<\/option><option value="spaeter" selected>/);
  assert.match(html, /name="b:mood:option" value="a" checked/);
  assert.match(html, /X &lt;b&gt;/);
  assert.match(html, /name="b:energy:number" value="5"/);
  assert.match(html, /<textarea id="b:free:text" name="b:free:text"/);
  assert.match(html, /Tag festlegen/);
  assert.match(html, /name="neu" value="1"[^]*Neu vorbereiten/);
});

test('Bogen: checks für Außerdem bieten ein Feld für weitere Punkte, andere für eigene Worte', () => {
  const blocks = [...BLOCKS, { id: 'a', kind: 'checks', use: 'also', question: 'Was noch?', reason: '', options: [{ id: 'a1', text: 'Steuer' }], suggestion: [] }];
  const html = renderSheet(day({ plan: sheet({ blocks }) }), 'plan', ctx());
  assert.match(html, /Weitere Punkte zu: Was noch\?<\/span><textarea name="b:a:remark" rows="2"[^>]*placeholder="Weitere Punkte, je Zeile einer \(optional\)"/);
  assert.match(html, /<textarea name="b:list:remark" rows="1"[^>]*placeholder="Eigene Worte \(optional\)"/);
});

test('Bogen: Formularfelder werden zu Antworten, die der Server annimmt', () => {
  const form = new URLSearchParams([
    ['csrf', 'c'], ['id', 's'],
    ['b:flame:from', '09:00'], ['b:flame:to', '10:30'], ['b:flame:task', 't1'],
    ['b:tasks:sort:t1', 'heute'], ['b:tasks:sort:t2', ''],
    ['b:energy:number', '4'],
    ['b:mood:option', 'a'], ['b:mood:text', '  Der Abend  '],
    ['b:list:options', 'x'], ['b:list:options', 'y'],
    ['b:res:item:t1', 'partly'],
    ['b:free:text', ''],
  ]);
  const answers = answersFromForm(form);
  assert.equal(answers.free, undefined, 'leer bleibt unbeantwortet');
  assert.deepEqual(cleanAnswers(answers, BLOCKS), {
    flame: { from: '09:00', to: '10:30', task: 't1' },
    tasks: { buckets: { heute: ['t1'], spaeter: [] } },
    energy: { number: 4 },
    mood: { text: 'Der Abend' },
    list: { options: ['x', 'y'] },
    res: { items: { t1: 'partly' } },
  });
  // „Keine Flamme“ schlägt die Zeiten; nur die vorgewählte Aufgabe ohne Zeiten ist keine Antwort.
  assert.deepEqual(answersFromForm(new URLSearchParams([['b:flame:task', 't1'], ['b:flame:from', '09:00'], ['b:flame:none', '1']])).flame.value, { none: true });
  assert.deepEqual(answersFromForm(new URLSearchParams([['b:flame:task', 't1']])), {});
});

test('Bogen: Vorbereiten, Warten mit Neuladen, Auswertung mit Rückfrage, Vorschlägen und Rückgängig', () => {
  const none = renderSheet(day({ plan: null }), 'plan', ctx());
  assert.match(none, /action="\/aktion\/blatt\/erstellen"[^]*name="datum" value="2026-12-28"[^]*name="art" value="plan"[^]*Jetzt vorbereiten/);
  const busy = renderSheet(day({ plan: null, busy: ['plan'] }), 'plan', ctx());
  assert.match(busy, /http-equiv="refresh"/);
  assert.match(busy, /stellt den Bogen zusammen/);
  const done = renderSheet(day({ plan: sheet({
    state: 'done',
    evaluation: { conclusion: 'Zu viel vor.', patterns: ['Abends müde'], score: 7, scoreReason: 'ok', question: { text: 'Was streichst du?', options: ['Lesen', 'Sport'], answer: null }, tasks: [{ id: 'v1', title: 'Arzt anrufen', reason: 'seit Tagen', entry: null }] },
    entries: [{ id: 'e1', kind: 'note', title: 'Tagesnotiz', state: 'applied', message: null, path: 'journal/2026-12-28.md' }, { id: 'e2', kind: 'day', title: 'Zunder', state: 'failed', message: 'HTTP 500', path: null }],
  }) }), 'plan', ctx());
  assert.match(done, /<strong>7<\/strong>/);
  assert.match(done, /Zu viel vor\./);
  assert.match(done, /action="\/aktion\/blatt\/rueckfrage"[^]*name="antwort" value="Lesen"/);
  assert.match(done, /action="\/aktion\/blatt\/aufgabe"[^]*name="vorschlag" value="v1"/);
  assert.match(done, /action="\/aktion\/blatt\/zuruecknehmen"[^]*name="eintrag" value="e1"/);
  assert.match(done, /href="\/notiz\?pfad=journal%2F2026-12-28\.md"/);
  assert.match(done, /1 offen[^]*Offenes noch einmal eintragen/);
  assert.doesNotMatch(done, /action="\/aktion\/blatt\/formular"/);
});

test('Wochenbogen und Ritual finden ihren Platz am Tag', () => {
  const d = day({ weekly: { plan: { ok: true, date: '2026-12-28', sheet: null, busy: true }, review: { ok: false, date: '2026-12-21', sheet: null, hint: 'nichts' } }, rituals: [{ kind: 'ashes', date: '2026-12-28', title: 'Aschezeit KW 53', ok: true, busy: false, sheet: null }] });
  assert.equal(slotOf(d, 'weekPlan').busy, true);
  assert.equal(slotOf(d, 'ashes').title, 'Aschezeit KW 53');
  assert.equal(slotOf(d, 'stormPlan'), null);
  assert.match(renderSheet(d, 'ashes', ctx()), /Aschezeit KW 53/);
  assert.match(renderSheet(d, 'weekReview', ctx()), /nichts/);
  assert.match(renderSheet(d, 'stormPlan', ctx()), /steht an diesem Tag nicht an/);
});

test('Seiten: ausgeschaltet als ruhige Seite, unbekannte Art zurück zu Heute, Formular schickt ab', async () => {
  const calls = [];
  const sheets = {
    async today(date, kinds) {
      calls.push([date, kinds]);
      if (date === '2027-02-01') throw new ActionError('Bögen gibt es für eine Woche vor und zurück');
      return day();
    },
    async submit(input) {
      calls.push(input);
      return sheet({ state: 'working' });
    },
  };
  const { pages, actions } = sheetPages({ sheets });
  assert.match((await pages['/heute'](ctx('/heute?datum=2026-12-28'))).html, /Tagesplanung/);
  assert.deepEqual(calls.at(-1), ['2026-12-28', '2']);
  assert.match((await pages['/heute'](ctx('/heute?datum=2027-02-01'))).html, /Bögen gibt es für eine Woche vor und zurück/);
  const off = { async today() { throw new ActionError('aus', 503); } };
  assert.match((await sheetPages({ sheets: off }).pages['/heute'](ctx())).html, /Der Tagesbogen ist ausgeschaltet\./);
  assert.deepEqual(await pages['/heute/bogen'](ctx('/heute/bogen?art=quatsch')), { redirect: '/heute' });
  await assert.rejects(sheetPages({ sheets: { async today() { throw new Error('kaputt'); } } }).pages['/heute'](ctx()), /kaputt/);

  const r = await actions['/aktion/blatt/formular'](new URLSearchParams([['id', 's1'], ['fassung', '3'], ['sendung', 'abcdefgh-1'], ['b:free:text', 'Hallo']]));
  assert.equal(r.message, 'Angekommen');
  assert.deepEqual(calls.at(-1), { id: 's1', revision: '3', sendId: 'abcdefgh-1', answers: { free: { confirmed: true, value: { text: 'Hallo' } } } });
});

// --- Interview im Web, wie in der App ---

const FLIGHT = [
  { id: 'kurs', kind: 'text', use: 'course', question: 'Worum geht es 2027?', reason: '' },
  { id: 'q1', kind: 'choice', use: 'q1', question: 'Thema für Q1?', reason: '', options: [{ id: 'a', text: 'Beratung' }, { id: 'b', text: 'Schreiben' }], suggestion: ['a'] },
  { id: 'q2', kind: 'checks', use: 'q2', question: 'Was trägt Q2?', reason: '', options: [{ id: 'x', text: 'Vorträge' }], suggestion: [] },
  { id: 'nach', kind: 'text', use: 'note', question: 'Was heißt „trägt“?', reason: '' },
];
const flightDay = (interview, extra = {}) => day({
  rituals: [{ kind: 'flightPlan', date: '2026-12-28', title: 'Flug 2027', ok: true, busy: false, sheet: { ...sheet({ id: '2026-12-28-flightPlan', kind: 'flightPlan', blocks: FLIGHT, situation: 'Das Jahr beginnt.' }), interview, draft: { kurs: { text: 'Beratung, weil sie trägt' } }, remarks: { q2: 'eher im Sommer' }, ...extra } }],
});
const HREF = '/heute/bogen?art=flightPlan&datum=2026-12-28';

test('Interview: ein Abschnitt nach dem anderen, ohne feste Zahl, mit dem Bisherigen', () => {
  const iv = { steps: [['kurs'], ['nach'], ['q1', 'q2']], at: 1, bridges: { 1: 'Du sagst „trägt“.' }, refining: null };
  const html = renderSheet(flightDay(iv), 'flightPlan', ctx(HREF));
  assert.match(html, /Abschnitt 2</, 'ohne Gesamtzahl');
  assert.match(html, /Du sagst „trägt“\./);
  assert.doesNotMatch(html, /Das Jahr beginnt\./);
  assert.match(html, /Bisher 1 beantwortet[^]*Worum geht es 2027\?[^]*Beratung, weil sie trägt/);
  assert.match(html, /action="\/aktion\/blatt\/formular-abschnitt"[^]*name="abschnitt" value="1"[^]*name="art" value="flightPlan"/);
  assert.match(html, /name="b:nach:text"/);
  assert.doesNotMatch(html, /name="b:q1:option"/, 'nur die Fragen dieses Abschnitts');
  assert.match(html, /href="\/heute\/bogen\?art=flightPlan&amp;datum=2026-12-28&amp;abschnitt=0" class="btn">Zurück/);
  assert.match(html, /Weiter<\/button>/);

  // Der letzte schickt ab; eigene Worte stehen bei Fragen mit Optionen, nicht beim Text.
  const last = renderSheet(flightDay({ ...iv, at: 2 }), 'flightPlan', ctx(`${HREF}&abschnitt=2`));
  assert.match(last, /Abschnitt 3, der letzte/);
  assert.match(last, /action="\/aktion\/blatt\/formular"/);
  assert.match(last, /Flug festlegen/);
  assert.match(last, /name="b:q2:remark"[^>]*>eher im Sommer<\/textarea>/);
  assert.doesNotMatch(last, /b:q1:remark|b:kurs:remark/);
  // Vorspringen geht nicht über den ersten offenen hinaus.
  assert.match(renderSheet(flightDay(iv), 'flightPlan', ctx(`${HREF}&abschnitt=2`)), /Abschnitt 2</);
});

test('Interview: solange Claude den Abschnitt anpasst, wartet die Seite mit Neuladen', () => {
  const iv = { steps: [['kurs'], ['q1', 'q2']], at: 1, bridges: {}, refining: 1 };
  const wait = renderSheet(flightDay(iv), 'flightPlan', ctx(HREF));
  assert.match(wait, /http-equiv="refresh"/);
  assert.match(wait, /Claude liest deine Antworten/);
  assert.doesNotMatch(wait, /<form method="post" action="\/aktion\/blatt\/formular/);
  const skip = renderSheet(flightDay(iv), 'flightPlan', ctx(`${HREF}&abschnitt=1&warten=0`));
  assert.doesNotMatch(skip, /http-equiv="refresh"/);
  assert.match(skip, /name="b:q1:option"/);
});

test('Interview: Weiter sichert den Abschnitt und führt zum nächsten; eigene Worte allein bestätigen nichts', async () => {
  const calls = [];
  const sheets = { async step(input) { calls.push(input); return { interview: { steps: [['kurs'], ['nach'], ['q1', 'q2']] } }; } };
  const { actions } = sheetPages({ sheets });
  const r = await actions['/aktion/blatt/formular-abschnitt'](new URLSearchParams([['id', 's1'], ['fassung', '3'], ['abschnitt', '0'], ['art', 'flightPlan'], ['datum', '2026-12-28'], ['b:kurs:text', 'Beratung'], ['b:q2:remark', 'eher im Sommer']]));
  assert.deepEqual(calls[0], { id: 's1', revision: '3', step: 0, answers: { kurs: { confirmed: true, value: { text: 'Beratung' } }, q2: { confirmed: false, value: { remark: 'eher im Sommer' } } } });
  assert.equal(r.redirect, `${HREF}&abschnitt=1`);
  const odd = await actions['/aktion/blatt/formular-abschnitt'](new URLSearchParams([['abschnitt', '0'], ['art', 'quatsch']]));
  assert.equal(odd.redirect, '/heute');
});
