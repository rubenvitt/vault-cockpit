import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanAnswers, cleanSheet, freeGap, plain, sheetSchema } from '../src/sheet/blocks.js';
import { createCollector } from '../src/sheet/collect.js';
import { createFlameCalendar } from '../src/sheet/lichtung.js';
import { createSheets } from '../src/sheet/service.js';
import { createSheetStore } from '../src/sheet/store.js';
import { createInbox } from '../src/sheet/inbox.js';
import { createCapture } from '../src/vault/capture.js';
import { createCaptureRouter } from '../src/capture/router.js';
import { createStateStore } from '../src/capture/state.js';
import { fillTracker, trackerValues, weekReviewText, weekTargets } from '../src/sheet/week.js';
import { evaluateRequest } from '../src/sheet/prompts.js';
import { written } from '../src/sheet/apply.js';
import { yearBalance } from '../src/sheet/ritual.js';
import { findFeuer, findFeuersturm, sectionItems } from '../src/cockpit/feuer.js';
import { createEditor } from '../src/vault/edit.js';
import { buildIndex, openIndex } from '../src/vault/index.js';
import { compilePolicy } from '../src/vault/policy.js';
import { renderMarkdown } from '../src/web/markdown-render.js';

const quiet = { info() {}, warn() {}, error() {} };
const DAY = '2026-02-10';
const NOTE = `daily-notes/${DAY}.md`;

/** Zunder im Speicher, mit den Regeln, auf die sich der Bogen verlässt. */
function fakeZunder(tasks) {
  const all = new Map(tasks.map((t) => [t.id, { status: 'open', planned_on: null, day_rank: null, due: null, deferrals: 0, ...t }]));
  const refs = new Map();
  const calls = [];
  const closed = (t) => ['done', 'dropped'].includes(t.status);
  return {
    all, calls, fail: null,
    taskUrl: (id) => `https://tasks.test/#/aufgabe/${id}`,
    guard(name) {
      calls.push(name);
      if (this.fail === name) throw new Error('Zunder antwortet mit HTTP 503');
    },
    async filterTasks(f) {
      this.guard('filter');
      return [...all.values()].filter((t) => (f.planned_on ? t.planned_on === f.planned_on : f.phoenix_fire ? t.phoenix?.fire === f.phoenix_fire : f.phoenix_role ? t.phoenix?.role === f.phoenix_role : f.status.includes(t.status))).map((t) => ({ ...t }));
    },
    async getTask(id) {
      return all.has(id) ? { ...all.get(id) } : null;
    },
    async setStatus(id, status) {
      this.guard('status');
      return Object.assign(all.get(id), { status });
    },
    async updateTask(id, fields) {
      this.guard('update');
      return Object.assign(all.get(id), fields);
    },
    async deferTask(id, until) {
      this.guard('defer');
      const t = all.get(id);
      if (t.deferrals >= 2) throw Object.assign(new Error('Entscheidung'), { code: 'decision_due' });
      return Object.assign(t, { deferrals: t.deferrals + 1, due: until, planned_on: t.planned_on ? until : null });
    },
    async planDay(date, ids) {
      this.guard('plan');
      for (const id of ids) if (!all.has(id) || closed(all.get(id))) throw new Error('Zunder lehnt ab');
      for (const t of all.values()) if (!closed(t) && t.planned_on && t.planned_on <= date) Object.assign(t, { planned_on: null, day_rank: null });
      ids.forEach((id, i) => Object.assign(all.get(id), { planned_on: date, day_rank: `a${i}` }));
    },
    async doneLog() {
      return [{ date: '2026-02-10', minutes: 90, done: [{ title: 'Regal bauen', minutes: 90 }], worked: [] }];
    },
    async createTask({ title, clientRef, due = null, phoenix = null, location = null }) {
      this.guard('create');
      if (refs.has(clientRef)) return { id: refs.get(clientRef), existing: true, task: all.get(refs.get(clientRef)) };
      const id = `new${refs.size + 1}`;
      refs.set(clientRef, id);
      all.set(id, { id, title, status: 'open', planned_on: null, deferrals: 0, due, phoenix, location });
      return { id };
    },
    order: (date) => [...all.values()].filter((t) => t.planned_on === date && !closed(t)).sort((a, b) => a.day_rank.localeCompare(b.day_rank)).map((t) => t.id),
  };
}

const TASKS = [
  { id: 'shelf', ref: 'T-1', title: 'Regal bauen', weight: 'glut', due: DAY },
  { id: 'mail', ref: 'T-2', title: 'Brief beantworten', due: DAY },
  { id: 'tax', ref: 'T-3', title: 'Belege sortieren', planned_on: '2026-02-09', day_rank: 'a0', deferrals: 1 },
  { id: 'old', ref: 'T-4', title: 'Alte Idee prüfen', due: '2026-02-01', weight: 'rauch' },
];

const PLAN = {
  situation: 'Ein ruhiger Tag mit einem Termin am Vormittag.',
  blocks: [
    { id: 'f', kind: 'timeslot', use: 'flame', question: 'Wann am Regal?', reason: 'Der Nachmittag ist frei.', from: '14:00', to: '15:30', suggestion: ['shelf'] },
    { id: 't', kind: 'sort', use: 'tasks', question: 'Was kommt dran?', reason: 'Vier Aufgaben sind zu viel.', suggestion: ['shelf:today', 'mail:today', 'tax:tomorrow', 'old:drop', 'ghost:today'] },
    { id: 'n', kind: 'choice', use: 'note', question: 'Worauf achtest du?', reason: '', options: [{ id: 'a', text: 'Pausen' }, { id: 'b', text: 'Früh anfangen' }], suggestion: ['a'] },
  ],
};
const PLAN_ANSWERS = {
  f: { confirmed: true, value: { from: '14:00', to: '15:30', task: 'shelf' } },
  t: { confirmed: true, value: { buckets: { today: ['shelf', 'mail'], tomorrow: ['tax'], drop: ['old'] } } },
  n: { confirmed: true, value: { option: 'b' } },
};
const EVALUATION = { conclusion: 'Passt in den Tag.', patterns: [], tasks: [{ title: 'Schrauben kaufen', reason: 'Fehlen fürs Regal' }] };

function setup({ tasks = TASKS, notes = {}, claude = null, now = new Date('2026-02-10T07:00:00Z'), enabled = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'vc-sheet-'));
  const dir = mkdtempSync(join(tmpdir(), 'vc-sheets-'));
  mkdirSync(join(root, 'daily-notes'), { recursive: true });
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const policy = compilePolicy({});
  let index;
  buildIndex({ vaultPath: root, dbPath: ':memory:', policy, logger: quiet, persist: (db, vp) => (index = openIndex(db, { vaultPath: vp, policy })) });
  const settings = { get: () => ({ tz: 'Europe/Berlin', zunder: { url: 'https://tasks.test' }, sheet: { enabled, planHour: 5, reviewHour: 18, notesFolder: 'daily-notes' } }) };
  const zunder = fakeZunder(structuredClone(tasks));
  const asked = [];
  const replies = claude ?? [PLAN, EVALUATION];
  const writer = {
    available: () => true,
    async write(req) {
      asked.push(req);
      const r = replies.shift();
      if (!r) throw new Error('keine Antwort');
      if (r instanceof Error) throw r;
      return structuredClone(r);
    },
  };
  const events = [{ title: 'Zahnarzt', start: new Date(`${DAY}T08:00:00Z`), end: new Date(`${DAY}T09:00:00Z`), allDay: false, location: null }];
  const calendars = { configured: () => true, events: async () => ({ events, errors: [] }) };
  const flames = [];
  const flameCalendar = { find: async () => null, create: async (e) => (flames.push(e), `ev${flames.length}`), remove: async () => void flames.pop() };
  const clock = { now };
  const jots = new Map();
  const store = createSheetStore({ dir });
  const editor = createEditor({ vaultPath: root, index });
  const make = () => createSheets({
    store, editor, settings, state: jots, claude: writer, zunder: () => zunder, flameCalendar: () => flameCalendar, now: () => clock.now, logger: quiet,
    collector: createCollector({ index, settings, zunder: () => zunder, calendars, now: () => clock.now, logger: quiet }),
  });
  return { root, dir, index, writer, settings, store, zunder, asked, flames, flameCalendar, calendars, events, jots, clock, make, sheets: make(), note: (p = NOTE) => readFileSync(join(root, p), 'utf8'), writeNote: (t) => writeFileSync(join(root, NOTE), t), hasNote: (p = NOTE) => existsSync(join(root, p)) };
}
const send = (s, sheet, answers, sendId = 'send-0001') => s.sheets.submit({ id: sheet.id, revision: sheet.revision, answers, sendId });

test('cleanSheet: unknown tasks and wrong blocks disappear, required ones appear', () => {
  const ctx = { tasks: [{ id: 'a', title: 'A', deferrals: 0 }, { id: 'r', title: 'R', deferrals: 0, recurring: true }, { id: 'd', title: 'D', deferrals: 2 }], leftover: [], top: [] };
  const out = cleanSheet({ situation: 'x', blocks: [
    { id: '1', kind: 'timeslot', use: 'flame', question: 'q', reason: '', from: '9', to: '10:00', suggestion: ['a'] },
    { id: '2', kind: 'text', use: 'tasks', question: 'q', reason: '' },
    { id: '3', kind: 'choice', use: 'note', question: 'q', reason: '', options: [{ id: 'x', text: 'eins' }] },
    { id: '4', kind: 'sort', use: 'tasks', question: 'q', reason: '', suggestion: ['r:drop', 'zz:today', 'd:tomorrow'] },
  ] }, 'plan', ctx);
  assert.deepEqual(out.blocks.map((b) => b.use), ['tasks']);
  assert.deepEqual(out.blocks[0].suggestion, { today: ['a', 'r', 'd'], tomorrow: [], rest: [], drop: [] });
  assert.deepEqual(cleanSheet(null, 'review', { ...ctx, leftover: ctx.tasks }).blocks[0].suggestion.tomorrow, ['a', 'r']);
  assert.deepEqual(cleanSheet(null, 'plan', ctx).blocks.map((b) => b.use), ['tasks']);
});

test('cleanSheet: Wochenziel und erster Zug kommen ohne Vorauswahl, Vorschläge nur auf Wunsch', () => {
  const ctx = { tasks: [], top: [], goals: [], days: ['2026-02-09'], today: '2026-02-09', now: '08:00' };
  const options = [{ id: 'a', text: 'Ziel A' }, { id: 'b', text: 'Ziel B' }];
  const out = cleanSheet({ situation: '', blocks: [
    { id: 'goal', kind: 'choice', use: 'goal', question: 'Worum geht es?', reason: '', options, suggestion: ['a'] },
    { id: 'firstMove', kind: 'choice', use: 'firstMove', question: 'Erster Zug?', reason: '', options, suggestion: ['b'] },
    { id: 'n', kind: 'choice', use: 'note', question: 'Frage?', reason: '', options, suggestion: ['a'] },
  ] }, 'weekPlan', ctx);
  const by = Object.fromEntries(out.blocks.map((b) => [b.use, b]));
  for (const use of ['goal', 'firstMove']) {
    assert.equal(by[use].ownFirst, true);
    assert.deepEqual(by[use].suggestion, []);
    assert.equal(by[use].options.length, 2);
  }
  assert.equal(by.note.ownFirst, undefined);
  assert.deepEqual(by.note.suggestion, ['a']);
});

test('cleanAnswers: only confirmed values count, unknown IDs are dropped', () => {
  const blocks = cleanSheet(PLAN, 'plan', { tasks: TASKS, leftover: [], top: [] }).blocks;
  assert.deepEqual(cleanAnswers({ t: { value: PLAN_ANSWERS.t.value } }, blocks), {});
  const a = cleanAnswers({ t: { confirmed: true, value: { buckets: { today: ['mail', 'mail', 'ghost'] } } } }, blocks);
  assert.deepEqual(a.t.buckets, { today: ['mail'], tomorrow: [], rest: [], drop: [] });
});

test('plan: answers reach Zunder, calendar and note; every entry can be undone', async () => {
  const s = setup();
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  assert.equal(sheet.source, 'claude');
  assert.doesNotMatch(JSON.stringify(sheet), /ghost/);
  await send(s, sheet, PLAN_ANSWERS);
  await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.equal(done.state, 'done');
  assert.deepEqual(done.entries.map((e) => [e.kind, e.state]), [['drop', 'applied'], ['defer', 'applied'], ['flame', 'applied'], ['day', 'applied'], ['note', 'applied']]);
  assert.deepEqual(s.zunder.order(DAY), ['shelf', 'mail']);
  assert.equal(s.zunder.all.get('old').status, 'dropped');
  assert.equal(s.zunder.all.get('tax').planned_on, '2026-02-11');
  assert.equal(s.flames[0].start, '2026-02-10T13:00:00.000Z');
  const text = s.note();
  assert.match(text, /^# Dienstag, 10\.02\.2026$/m);
  assert.match(text, /## 🎯 TOP 3\n1\. Regal bauen\n2\. Brief beantworten\n/);
  assert.match(text, /## 📅 Termine\n- 09:00–10:00 Zahnarzt\n/);
  assert.match(text, /- \[ \] 14:00–15:30 — Regal bauen/);
  assert.match(text, /- Worauf achtest du\? Früh anfangen/);
  assert.ok(text.indexOf('TOP 3') < text.indexOf('Notizen') && text.indexOf('Notizen') < text.indexOf('Tages-Review'));

  for (const e of [...done.entries].reverse()) await s.sheets.undo(sheet.id, e.id);
  assert.deepEqual(s.flames, []);
  assert.equal(s.zunder.all.get('old').status, 'open');
  assert.equal(s.zunder.all.get('tax').planned_on, '2026-02-09');
  assert.equal(s.zunder.all.get('tax').deferrals, 1);
  assert.equal(s.zunder.all.get('shelf').planned_on, null);
  assert.doesNotMatch(s.note(), /TOP 3|Zahnarzt|Früh anfangen/);
  assert.match(s.note(), /## 📝 Notizen/);
});

test('plan: tasks planned meanwhile keep their place, closed ones fall out', async () => {
  const s = setup();
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  s.zunder.all.set('late', { id: 'late', title: 'Neu', status: 'open', planned_on: DAY, day_rank: 'b', deferrals: 0 });
  s.zunder.all.get('mail').status = 'done';
  s.zunder.all.get('tax').status = 'done';
  await send(s, sheet, PLAN_ANSWERS);
  await s.sheets.idle();
  assert.deepEqual(s.zunder.order(DAY), ['shelf', 'late']);
  const defer = s.sheets.get(sheet.id).entries.find((e) => e.kind === 'defer');
  assert.deepEqual([defer.state, defer.message], ['applied', 'War in Zunder inzwischen abgeschlossen.']);
});

test('submit: the same delivery counts once, another one is refused', async () => {
  const s = setup();
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  await Promise.all([send(s, sheet, PLAN_ANSWERS), send(s, sheet, PLAN_ANSWERS)]);
  await s.sheets.idle();
  assert.equal(s.zunder.calls.filter((c) => c === 'plan').length, 1);
  assert.equal(s.flames.length, 1);
  await assert.rejects(send(s, sheet, {}, 'send-0002'), { status: 409 });
});

test('submit: a replaced sheet refuses old answers and stays on disk', async () => {
  const s = setup({ claude: [PLAN, PLAN] });
  const first = await s.sheets.create({ date: DAY, kind: 'plan' });
  const second = await s.sheets.create({ date: DAY, kind: 'plan', renew: true });
  assert.equal(second.revision, 2);
  await assert.rejects(send(s, first, PLAN_ANSWERS), { status: 409 });
  assert.ok(existsSync(join(s.dir, `${DAY}-plan~1.json`)));
});

test('a failed step is kept, the rest goes on, retry finishes it', async () => {
  const s = setup();
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  s.zunder.fail = 'plan';
  await send(s, sheet, PLAN_ANSWERS);
  await s.sheets.idle();
  const day = () => s.sheets.get(sheet.id).entries.find((e) => e.kind === 'day');
  assert.equal(day().state, 'failed');
  assert.match(day().message, /503/);
  assert.match(s.note(), /Regal bauen/);
  s.zunder.fail = null;
  await s.sheets.retry(sheet.id);
  await s.sheets.idle();
  assert.equal(day().state, 'applied');
  assert.equal(s.flames.length, 1);
});

test('after a restart unfinished answers are applied', async () => {
  const s = setup();
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  const raw = s.store.get(sheet.id);
  const { planEntries } = await import('../src/sheet/apply.js');
  raw.answers = cleanAnswers(PLAN_ANSWERS, raw.blocks);
  s.store.save({ ...raw, submittedAt: 'x', state: 'working', entries: planEntries(raw) });
  const again = s.make();
  again.resume();
  await again.idle();
  assert.equal(again.get(sheet.id).state, 'done');
  assert.deepEqual(s.zunder.order(DAY), ['shelf', 'mail']);
});

test('decision_due is reported, never forced', async () => {
  const s = setup({ tasks: TASKS.map((t) => (t.id === 'tax' ? { ...t, deferrals: 2 } : t)) });
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  await send(s, sheet, PLAN_ANSWERS);
  await s.sheets.idle();
  const e = s.sheets.get(sheet.id).entries.find((x) => x.kind === 'defer');
  assert.equal(e.state, 'failed');
  assert.match(e.message, /in Zunder entscheiden/);
});

test('without Claude there is a short sheet and answers are applied anyway', async () => {
  const s = setup({ claude: [new Error('weg'), new Error('weg')] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  assert.equal(sheet.source, 'short');
  await send(s, sheet, { tasks: { confirmed: true, value: { buckets: { today: ['mail'] } } } });
  await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.equal(done.state, 'done');
  assert.match(done.evaluationError, /weg/);
  // „tax“ war eingeplant und lag in keinem Fach: bleibt im Tag.
  assert.deepEqual(s.zunder.order(DAY), ['mail', 'tax']);
});

const REVIEW = {
  situation: 'Das Regal steht.',
  blocks: [
    { id: 'r', kind: 'compare', use: 'results', question: 'Was wurde daraus?', reason: '', suggestion: ['shelf:reached'] },
    { id: 'g', kind: 'text', use: 'good', question: 'Was half beim Regal?', reason: '' },
  ],
};
const VERDICT = { conclusion: 'Der Block am Nachmittag trug.', patterns: ['Nachmittags gelingt Handwerk.'], tasks: [{ title: 'Schrauben kaufen', reason: 'Fehlen' }], score: 14, scoreReason: 'Ein Vorhaben erreicht.', question: { text: 'War die Pause geplant?', options: ['Ja', 'Nein'] } };

test('review: note keeps raw captures, evaluation is appended, question refines it', async () => {
  const existing = `---\ntype: daily-note\n---\n# Tag\n\n## 📝 Notizen\n- früh wach\n\n## 🔥 Tages-Review\n<!-- Platzhalter -->\n- unterwegs notiert\n\n## Anderes\nbleibt\n`;
  const s = setup({ notes: { [NOTE]: existing }, claude: [REVIEW, VERDICT, { ...VERDICT, conclusion: 'Neues Fazit.', score: 6, tasks: [] }], now: new Date('2026-02-10T19:00:00Z') });
  s.zunder.all.get('shelf').status = 'done';
  s.zunder.all.get('shelf').planned_on = DAY;
  const sheet = await s.sheets.create({ date: DAY, kind: 'review' });
  assert.deepEqual(sheet.blocks.map((b) => b.use), ['results', 'good', 'leftover', 'blocked', 'tomorrow']);
  await send(s, sheet, {
    r: { confirmed: true, value: { items: { shelf: 'reached' } } },
    g: { confirmed: true, value: { text: '# Ruhe\nund Zeit' } },
  });
  await s.sheets.idle();
  let done = s.sheets.get(sheet.id);
  assert.equal(done.evaluation.score, 10);
  assert.match(s.note(), /- unterwegs notiert\n\n### Ergebnis\n- 🎯 TOP 3: 1\/3 erreicht\n- 📋 Erledigt: 1\n- 🕯️ Flammen: 90 min/);
  assert.match(s.note(), /### Was lief gut\?\n\\# Ruhe\nund Zeit/);
  assert.match(s.note(), /### Tages-Score\n\*\*10\/10\*\*/);
  assert.match(s.note(), /## Anderes\nbleibt/);

  await s.sheets.accept(sheet.id, done.evaluation.tasks[0].id);
  assert.equal(s.zunder.all.get('new1').title, 'Schrauben kaufen');
  await s.sheets.answer(sheet.id, 'Ja');
  await s.sheets.idle();
  done = s.sheets.get(sheet.id);
  assert.equal(done.evaluation.question.answer, 'Ja');
  assert.match(s.asked.at(-1).input, /War die Pause geplant/);
  assert.equal(s.note().match(/### Fazit/g).length, 1);
  assert.match(s.note(), /Neues Fazit\./);
  assert.ok(done.evaluation.tasks.some((t) => t.entry));

  await s.sheets.undo(sheet.id, done.entries.find((e) => e.kind === 'note').id);
  assert.equal(s.note().replace(/\n+/g, '\n'), existing.replace(/\n+/g, '\n'));
});

test('undo refuses when the section was edited, and a finished review is never overwritten', async () => {
  const s = setup();
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  await send(s, sheet, PLAN_ANSWERS);
  await s.sheets.idle();
  s.writeNote(s.note().replace('1. Regal bauen', '1. Regal bauen, aber anders'));
  const note = s.sheets.get(sheet.id).entries.find((e) => e.kind === 'note');
  await assert.rejects(s.sheets.undo(sheet.id, note.id), { status: 409, message: /seitdem geändert/ });
  assert.match(s.note(), /aber anders/);

  const finished = '## 🔥 Tages-Review\n### Ergebnis\n- schon fertig\n';
  const r = setup({ notes: { [NOTE]: finished }, claude: [REVIEW, VERDICT] });
  const review = await r.sheets.create({ date: DAY, kind: 'review' });
  await send(r, review, { g: { confirmed: true, value: { text: 'neu' } } });
  await r.sheets.idle();
  assert.equal(r.note(), finished);
  assert.match(r.sheets.get(review.id).entries.find((e) => e.kind === 'note').message, /schon ein Review/);
});

test('written: template skeleton counts as empty', () => {
  assert.equal(written('### Ergebnis\n- \n\n### TOP 3\n1. [ ] \n<!-- x\ny -->'), false);
  assert.equal(written('- [ ] etwas'), true);
});

test('rest week: no Zunder, no evaluation, empty answers leave no trace', async () => {
  const rest = "---\ntype: aschezeit\nstatus: aktiv\nzeitraum: '09.02.2026 – 15.02.2026'\n---\n";
  const s = setup({ notes: { 'pausen/Pause.md': rest }, claude: [{ situation: 'Ein Termin am Vormittag.', blocks: [] }] });
  const view = await s.sheets.today(null, '2');
  assert.equal(view.free, true);
  assert.deepEqual(view.tasks, []);
  const sheet = await s.sheets.create({ date: DAY, kind: 'review' });
  assert.deepEqual(sheet.blocks.map((b) => b.use), ['note']);
  await send(s, sheet, {});
  await s.sheets.idle();
  assert.equal(s.sheets.get(sheet.id).state, 'done');
  assert.deepEqual(s.zunder.calls, []);
  assert.equal(s.hasNote(), false);
  assert.equal(s.asked.length, 1);
  s.clock.now = new Date('2026-02-16T07:00:00Z');
  assert.equal((await s.sheets.today(null, '2')).free, false);
});

test('rest day: the sheet knows the last days, the rest note and what earlier free days asked', async () => {
  const rest = "---\ntype: aschezeit\nstatus: aktiv\nzeitraum: '07.02.2026 – 15.02.2026'\n---\n## Was lässt du los?\n\nAbends Mails\n";
  const notes = {
    'pausen/Pause.md': rest,
    'daily-notes/2026-02-08.md': '## 📝 Notizen\n- 10:00 Lange am See\n',
    'daily-notes/2026-02-09.md': '## 🔥 Tages-Review\nRuhig, viel gelesen\n',
    [NOTE]: '## 📝 Notizen\n- 07:30 Gut geschlafen\n',
  };
  const s = setup({ notes, claude: [{ situation: '', blocks: [] }] });
  s.store.save({ id: '2026-02-09-review', date: '2026-02-09', kind: 'review', free: true, submittedAt: '2026-02-09T20:00:00Z', blocks: [{ id: 'q', kind: 'text', use: 'note', question: 'Was war schön?' }], answers: { q: { text: 'Der See' } } });
  await s.sheets.create({ date: DAY, kind: 'plan' });
  const input = JSON.parse(s.asked[0].input);
  assert.deepEqual(input.lastDays.map((d) => d.date), ['2026-02-08', '2026-02-09']);
  assert.match(input.lastDays[0].notes, /See/);
  assert.match(input.restNote, /Abends Mails/);
  assert.match(input.notesOfTheDay, /Gut geschlafen/);
  assert.deepEqual(input.earlier, [{ date: '2026-02-09', kind: 'review', asked: [{ question: 'Was war schön?', answer: 'Der See' }] }]);
  assert.equal(input.tasks, undefined, 'am freien Tag keine Aufgaben');
});

test('rituals: ashes see how the weeks went and the days since the storm ended', async () => {
  const notes = { ...RITUAL_NOTES, '20-phoenix/reviews/R.md': '---\ntype: feuersturm-review\nfeuersturm: "[[Feuersturm 2026-Q1]]"\n---\n', 'daily-notes/2026-02-09.md': '## 📝 Notizen\n- Ausgeschlafen\n', 'daily-notes/2026-02-05.md': '## 📝 Notizen\n- noch im Sturm\n' };
  const s = setup({ notes, claude: [] });
  await s.sheets.create({ date: DAY, kind: 'ashes' });
  const input = JSON.parse(s.asked[0].input);
  assert.deepEqual(input.weeks, [{ week: 'W1', text: 'Holz gekauft' }]);
  assert.deepEqual(input.lastDays.map((d) => d.date), ['2026-02-09']);
  assert.match(s.asked[0].system, /lastDays/);
});

test('tick prepares what is due once, and nothing while switched off', async () => {
  const s = setup({ claude: [PLAN, REVIEW] });
  await s.sheets.tick();
  await s.sheets.tick();
  assert.equal(s.asked.length, 1);
  s.clock.now = new Date('2026-02-10T17:30:00Z');
  await s.sheets.tick();
  assert.equal(s.asked.length, 2);
  const off = setup({ enabled: false });
  await off.sheets.tick();
  assert.equal(off.asked.length, 0);
  await assert.rejects(off.sheets.today(null, '2'), { status: 503 });
});

test('store: snapshot restores into an empty folder', async () => {
  const s = setup();
  await s.sheets.create({ date: DAY, kind: 'plan' });
  const other = createSheetStore({ dir: mkdtempSync(join(tmpdir(), 'vc-sheets-')) });
  other.replaceWith(s.store.snapshot());
  assert.deepEqual(other.get(`${DAY}-plan`), s.store.get(`${DAY}-plan`));
  assert.equal(other.get('../../etc/passwd'), null);
});

test('flame calendar: writes only to its calendar and finds an earlier attempt', async () => {
  const calls = [];
  let events = [];
  const fetch = async (_url, init) => {
    const { params } = JSON.parse(init.body);
    calls.push(params);
    const structuredContent = params.name === 'create_event' ? { events: [{ event_id: 'e1' }] } : { events };
    return { ok: true, json: async () => ({ result: { structuredContent } }) };
  };
  const cal = createFlameCalendar({ url: 'https://cal.test/', token: 't', calendarId: 'c1', tz: 'Europe/Berlin', fetch });
  const e = { title: 'Flamme', start: '2026-02-10T13:00:00.000Z', end: '2026-02-10T14:30:00.000Z', notes: '' };
  assert.equal(await cal.create(e), 'e1');
  assert.equal(calls[1].arguments.calendar_id, 'c1');
  events = [{ event_id: 'e0', title: 'Flamme', start: '2026-02-10T14:00:00+01:00', end: '2026-02-10T15:30:00+01:00', calendar: { id: 'c1' } }];
  assert.equal(await cal.create(e), 'e0');
  assert.equal(calls.filter((c) => c.name === 'create_event').length, 1);
});

test('rest: task loses its date on purpose and gets it back on undo', async () => {
  const s = setup();
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  await send(s, sheet, { t: { confirmed: true, value: { buckets: { today: ['shelf'], rest: ['tax'] } } } });
  await s.sheets.idle();
  assert.deepEqual([s.zunder.all.get('tax').planned_on, s.zunder.all.get('tax').undated_ack], [null, true]);
  await s.sheets.undo(sheet.id, s.sheets.get(sheet.id).entries.find((e) => e.kind === 'rest').id);
  assert.equal(s.zunder.all.get('tax').planned_on, '2026-02-09');
});

test('note: foreign and generated text stays inert, own words keep their links', async () => {
  const image = '![x](https://evil.test/?q=1) <img src=x>';
  const s = setup({
    tasks: [{ id: 'shelf', title: image, due: DAY }],
    claude: [{ ...REVIEW, blocks: [...REVIEW.blocks, { id: 'n', kind: 'text', use: 'note', question: image, reason: '' }] }, { ...VERDICT, conclusion: image, scoreReason: image }],
  });
  const sheet = await s.sheets.create({ date: DAY, kind: 'review' });
  await send(s, sheet, { r: { confirmed: true, value: { items: { shelf: 'partly' } } }, g: { confirmed: true, value: { text: 'siehe [[Werkstatt]]' } }, n: { confirmed: true, value: { text: 'ok' } } });
  await s.sheets.idle();
  assert.equal(s.note().match(/evil/g).length, 4);
  assert.doesNotMatch(s.note(), /!\[|</);
  assert.doesNotMatch(JSON.stringify(renderMarkdown(plain(image))), /<img|<a[^>]*>x/);
  assert.match(s.note(), /siehe \[\[Werkstatt\]\]/);
});

test('jot: lands once in the note of its day and can be taken back', async () => {
  const s = setup();
  const jot = { text: 'Schnee im Garten\nund Ruhe', cid: 'erfassung-0001', at: '2026-02-09T20:15:00Z' };
  await s.sheets.jot(jot);
  await s.sheets.jot(jot);
  await s.sheets.jot({ text: 'Zweites', cid: 'erfassung-0002', at: '2026-02-09T21:00:00Z' });
  const path = 'daily-notes/2026-02-09.md';
  assert.match(s.note(path), /## 📝 Notizen\n- 21:15 Schnee im Garten\n  und Ruhe\n- 22:00 Zweites\n\n## 🔥/);
  s.sheets.unjot('erfassung-0001');
  assert.match(s.note(path), /## 📝 Notizen\n- 22:00 Zweites\n\n## 🔥/);
  assert.throws(() => s.sheets.unjot('erfassung-0001'), { status: 404 });
  await s.sheets.jot(jot);
  assert.doesNotMatch(s.note(path), /Schnee/);
});

test('freeGap: keeps distance to events, skips the past, prefers 90 minutes', () => {
  const at = (from, to) => ({ from, to, allDay: false });
  assert.deepEqual(freeGap([]), { from: '09:00', to: '10:30' });
  assert.deepEqual(freeGap([at('10:15', '11:00'), at('13:30', '14:00')]), { from: '11:15', to: '12:45' });
  assert.deepEqual(freeGap([at('10:15', '17:50')]), { from: '09:00', to: '10:00' });
  assert.deepEqual(freeGap([], '15:03'), { from: '15:15', to: '16:45' });
  assert.equal(freeGap([], '17:30'), null);
  assert.equal(freeGap([at('09:30', '17:30'), at('10:00', '11:00')]), null);
});

test('plan without a flame from Claude still asks for one when there is room', () => {
  const ctx = { tasks: TASKS, leftover: [], top: [], gap: { from: '11:15', to: '12:45' } };
  const flame = cleanSheet({ situation: '', blocks: [] }, 'plan', ctx).blocks.find((b) => b.use === 'flame');
  assert.deepEqual(flame.suggestion, { from: '11:15', to: '12:45', task: TASKS[0].id });
});

test('jot: a crash between note and memory does not double the line', async () => {
  const s = setup();
  const jot = { text: 'Schnee', cid: 'erfassung-0003', at: '2026-02-09T20:15:00Z' };
  await s.sheets.jot(jot);
  s.jots.set('erlebtes:erfassung-0003', { ...s.jots.get('erlebtes:erfassung-0003'), pending: true });
  await s.sheets.jot(jot);
  assert.equal(s.note('daily-notes/2026-02-09.md').match(/Schnee/g).length, 1);
});

test('jot, plan, jot: both lines stay, undoing the plan leaves them alone', async () => {
  const s = setup({ now: new Date(`${DAY}T07:00:00Z`) });
  await s.sheets.jot({ text: 'Vorher', cid: 'erfassung-0004', at: `${DAY}T06:00:00Z` });
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  await send(s, sheet, { t: PLAN_ANSWERS.t });
  await s.sheets.idle();
  await s.sheets.jot({ text: 'Nachher', cid: 'erfassung-0005', at: `${DAY}T06:30:00Z` });
  const entry = s.sheets.get(sheet.id).entries.find((e) => e.kind === 'note');
  assert.equal(entry.state, 'applied');
  await s.sheets.undo(sheet.id, entry.id);
  for (const word of ['Vorher', 'Nachher']) assert.equal(s.note().match(new RegExp(word, 'g')).length, 1);
  assert.doesNotMatch(s.note(), /TOP 3/);
});

test('flame undo: an event that was there before and a changed marker both stay', async () => {
  const s = setup();
  s.flameCalendar.find = async () => 'fremd';
  s.flameCalendar.remove = async () => assert.fail('fremder Termin');
  const sheet = await s.sheets.create({ date: DAY, kind: 'plan' });
  await send(s, sheet, PLAN_ANSWERS);
  await s.sheets.idle();
  assert.equal(s.flames.length, 0);
  const flame = s.sheets.get(sheet.id).entries.find((e) => e.kind === 'flame');
  assert.equal(flame.message, 'Stand schon im Kalender.');
  const task = [...s.zunder.all.values()].find((t) => t.phoenix?.role === 'flamme');
  task.phoenix = { role: 'schritt', fire: '2026-W09' };
  await s.sheets.undo(sheet.id, flame.id);
  assert.equal(task.phoenix.role, 'schritt');
});

test('no flame suggestion without a calendar, on Mondays only after noon', async () => {
  const flame = (sheet) => sheet.blocks.find((b) => b.use === 'flame');
  const down = setup({ claude: [new Error('aus')] });
  down.events.splice(0);
  down.calendars.events = async () => ({ events: [], errors: ['weg'] });
  assert.equal(flame(await down.sheets.create({ date: DAY, kind: 'plan' })), undefined);
  const monday = setup({ claude: [new Error('aus')] });
  assert.equal(flame(await monday.sheets.create({ date: '2026-02-16', kind: 'plan' })).suggestion.from, '12:00');
});

// --- Wochenbögen (erfundener Feuersturm; W1 beginnt am 09.02.2026) ---

const STORM = 'phoenix/feuerstürme/Feuersturm 2026-Q1.md';
const WEEK = {
  [STORM]: `---
type: feuersturm
status: aktiv
start: '2026-02-09'
ende: '2026-05-03'
---

# Feuersturm

## Ziele (max. 3)

### Ziel 1: Werkstatt einrichten

### Ziel 2: Chor

## Wochen-Tracker (Lead-Metriken)

| Woche | Werkstatt | Score | Review |
|-------|-----------|-------|--------|
| W1 |  |  |  |

## Schluss

Bleibt stehen.
`,
};
const MONDAY = new Date('2026-02-09T07:00:00Z');
const WEEK_PLAN = {
  situation: 'Eine ruhige Woche.',
  blocks: [
    { id: 'g', kind: 'choice', use: 'goal', question: 'Worum geht es?', reason: '', options: [{ id: 'a', text: 'Das Regal steht.' }, { id: 'b', text: 'Belege fertig.' }], suggestion: ['a'] },
    { id: 'z', kind: 'choice', use: 'alignment', question: 'Welches Ziel?', reason: '', options: [{ id: 'x', text: 'Erfunden' }], suggestion: ['g1'] },
    { id: 's', kind: 'checks', use: 'steps', question: 'Welche Schritte?', reason: '', options: [{ id: 's1', text: 'Holz kaufen', date: '2026-02-10' }, { id: 's2', text: 'Bohren | dübeln', date: '2026-02-12' }, { id: 's3', text: 'Falsche Woche', date: '2026-03-12' }], suggestion: ['s1'] },
    { id: 'f1', kind: 'timeslot', use: 'flame', question: 'Am Regal?', reason: '', date: DAY, from: '14:00', to: '15:30', suggestion: ['shelf'] },
    { id: 'f2', kind: 'timeslot', use: 'flame', question: 'Noch einmal?', reason: '', date: DAY, from: '16:00', to: '17:30', suggestion: ['shelf'] },
    { id: 'f3', kind: 'timeslot', use: 'flame', question: 'Am Freitag?', reason: '', date: '2026-02-13', from: '14:00', to: '15:30', suggestion: ['tax'] },
  ],
};
const WEEK_ANSWERS = {
  g: { confirmed: true, value: { option: 'a' } },
  z: { confirmed: true, value: { option: 'g1' } },
  s: { confirmed: true, value: { options: ['s1', 's2'] } },
  f1: { confirmed: true, value: { from: '14:00', to: '15:30', task: 'shelf' } },
  f3: { confirmed: true, value: { none: true } },
};
const FEUER = 'phoenix/feuer/Feuer W1 - 2026-Q1.md';
const REVIEW_NOTE = 'phoenix/reviews/Feuer-Review W1 - 2026-Q1.md';

test('week plan: note, steps and flames; the day shows goal and flame, resend and undo are exact', async () => {
  const s = setup({ notes: WEEK, now: MONDAY, claude: [WEEK_PLAN, EVALUATION, new Error('aus')] });
  assert.equal((await s.sheets.today(DAY, '2')).weekly.plan.ok, true);
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  assert.equal(sheet.id, '2026-02-09-weekPlan');
  assert.deepEqual(sheet.blocks.map((b) => b.id), ['g', 'z', 's', 'f1', 'f3', 'firstMove', 'also', 'later']);
  assert.deepEqual(sheet.blocks[1].options.map((o) => o.text), ['Ziel 1: Werkstatt einrichten', 'Ziel 2: Chor', 'Keinem direkt']);
  assert.match(sheet.blocks[3].question, /^Di 10\.02\.: /);
  await assert.rejects(send(s, sheet, { s: WEEK_ANSWERS.s }), /worum es diese Woche geht/);
  await send(s, sheet, WEEK_ANSWERS);
  await send(s, sheet, WEEK_ANSWERS);
  await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.deepEqual(done.entries.map((e) => [e.kind, e.state]), [['step', 'applied'], ['step', 'applied'], ['flame', 'applied'], ['weekNote', 'applied']]);
  const note = s.note(FEUER);
  assert.match(note, /woche: W1\nzeitraum: "09\.02\.2026 – 15\.02\.2026"\nstatus: aktiv\nalignment: "Ziel 1: Werkstatt einrichten"/);
  assert.match(note, /\| Di 10\.02\. \| Holz kaufen `new1` \|/);
  assert.match(note, /\| Do 12\.02\. \| Bohren \/ dübeln `new2` \|/);
  assert.match(note, /\| 1 \| Di 10\.02\. \| 14:00–15:30 \| Regal bauen `shelf` \|/);
  assert.deepEqual([s.zunder.all.get('new1').due, s.zunder.all.get('new1').phoenix], [DAY, { role: 'feuer_schritt', fire: '2026-W07' }]);
  assert.equal(s.flames.length, 1);
  assert.equal(s.flames[0].start, '2026-02-10T13:00:00.000Z');

  const day = await s.sheets.today(DAY, '2');
  assert.equal(day.goal, 'Das Regal steht.');
  assert.ok(day.tasks.some((t) => t.id === 'shelf' && t.flame));
  // Die Flamme der Woche genügt: Der Tagesbogen drängt keine zweite auf.
  assert.equal((await s.sheets.create({ date: DAY, kind: 'plan' })).blocks.some((b) => b.use === 'flame'), false);

  for (const e of done.entries) await s.sheets.undo(sheet.id, e.id);
  assert.equal(s.hasNote(FEUER), false);
  assert.equal((await s.sheets.today(DAY, '2')).goal, null);
  assert.equal(s.flames.length, 0);
  assert.deepEqual([s.zunder.all.get('shelf').planned_on, s.zunder.all.get('shelf').phoenix, s.zunder.all.get('new1').status], [null, null, 'dropped']);
});

test('week plan: kein vorformulierter Fokus beim Öffnen; Claude bietet nur an', async () => {
  const s = setup({ notes: WEEK, now: MONDAY, claude: [WEEK_PLAN] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  const goal = sheet.blocks.find((b) => b.use === 'goal');
  assert.deepEqual([goal.ownFirst, goal.suggestion], [true, []]);
  const { system } = s.asked[0];
  assert.match(system, /schreibt Ruben selbst/);
  assert.match(system, /Empfiehl keine davon/);
  assert.doesNotMatch(system, /Wochenziel/);
  const short = await setup({ notes: WEEK, now: MONDAY, claude: [new Error('aus')] }).sheets.create({ date: DAY, kind: 'weekPlan' });
  assert.match(short.blocks.find((b) => b.use === 'goal').question, /^Fokus/);
});

test('week plan: liest Richtung und Aufwinde des neuen Feuersturms, sonst die alten Ziele', async () => {
  const storm = WEEK[STORM].replace(/## Ziele \(max\. 3\)[\s\S]*?(?=## Wochen-Tracker)/, '## 🧭 Richtung\n\nDie Werkstatt trägt sich.\n\n## Aufwinde\n\n- Werkbank steht\n  - Unterpunkt\n- [ ] Erste Auftragsarbeit\n1. Chor jede Woche\n\n');
  const s = setup({ notes: { [STORM]: storm }, now: MONDAY, claude: [{ situation: '', blocks: [{ id: 'z', kind: 'choice', use: 'alignment', question: 'Welches Ziel?', reason: '', suggestion: ['g2'] }] }] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  const alignment = sheet.blocks.find((b) => b.use === 'alignment');
  assert.equal(alignment.question, 'Auf welchen Aufwind zahlt das ein?');
  assert.deepEqual(alignment.options.map((o) => o.text), ['Werkbank steht', 'Erste Auftragsarbeit', 'Chor jede Woche', 'Keinem direkt']);
  assert.deepEqual(alignment.suggestion, ['g2']);
  const input = JSON.parse(s.asked[0].input);
  assert.match(input.stormGoals, /## Richtung\n\nDie Werkstatt trägt sich\.\n\n## Aufwinde\n\n- Werkbank steht/);
  assert.doesNotMatch(input.stormGoals, /Wochen-Tracker/);
  // Kurzbogen ohne Claude: dieselbe Frage.
  const short = await setup({ notes: { [STORM]: storm }, now: MONDAY, claude: [new Error('aus')] }).sheets.create({ date: DAY, kind: 'weekPlan' });
  assert.equal(short.blocks.find((b) => b.use === 'alignment').question, 'Auf welchen Aufwind zahlt das ein?');
  // Altes Format: wie bisher.
  const old = await setup({ notes: WEEK, now: MONDAY, claude: [new Error('aus')] }).sheets.create({ date: DAY, kind: 'weekPlan' });
  assert.equal(old.blocks.find((b) => b.use === 'alignment').question, 'Auf welches Ziel zahlt das ein?');
  assert.deepEqual(old.blocks.find((b) => b.use === 'alignment').options.map((o) => o.text), ['Ziel 1: Werkstatt einrichten', 'Ziel 2: Chor', 'Keinem direkt']);
});

test('week plan: die Rückfrage nach der Planung zielt auf Konflikte und Überfüllung', () => {
  const sheet = { kind: 'weekPlan', date: '2026-02-09', day: { goal: null, events: [], tasks: [], sources: {} }, top: [], log: null, situation: '' };
  const { system } = evaluateRequest(sheet, { recent: [], answers: [] });
  assert.match(system, /Konflikt/);
  assert.match(system, /Überfüllung/);
  assert.match(system, /Formuliere keinen Fokus vor/);
  assert.doesNotMatch(evaluateRequest({ ...sheet, kind: 'plan' }, { recent: [], answers: [] }).system, /Überfüllung/);
  const asked = evaluateRequest({ ...sheet, evaluation: { question: { text: 'Mittwoch ist voll?', answer: 'So lassen' } } }, { recent: [], answers: [] });
  assert.match(asked.system, /`question` weglassen/);
});

test('week plan: Außerdem und Bewusst später landen als eigene Abschnitte in der Feuer-Notiz', async () => {
  const notes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, kind: 'text', use: 'note', question: `Frage ${i}?`, reason: '' }));
  const plan = { situation: '', blocks: [
    ...WEEK_PLAN.blocks,
    { id: 'a', kind: 'checks', use: 'also', question: 'Was steht außerdem an?', reason: '', options: [{ id: 'a1', text: 'Steuer <b>abgeben</b>' }, { id: 'a2', text: 'Geburtstag Oma' }], suggestion: ['a1'] },
    ...notes,
  ] };
  const s = setup({ notes: WEEK, now: MONDAY, claude: [plan, EVALUATION] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  // Freie Fragen weichen, Pflichtbausteine bleiben.
  assert.deepEqual(sheet.blocks.filter((b) => b.use !== 'note').map((b) => b.use), ['goal', 'alignment', 'steps', 'flame', 'flame', 'also', 'firstMove', 'later']);
  assert.ok(sheet.blocks.length <= 11);
  await send(s, sheet, {
    g: WEEK_ANSWERS.g,
    a: { confirmed: true, value: { options: ['a1'] } },
    later: { confirmed: true, value: { text: 'Keller ausräumen\n- ## Chor-Noten sortieren\n\n' } },
  });
  await s.sheets.idle();
  const note = s.note(FEUER);
  assert.match(note, /## Erster Zug\n\n## Außerdem\n\n- Steuer ‹b›abgeben‹\/b›\n\n## Bewusst später\n\n- Keller ausräumen\n- ## Chor-Noten sortieren\n\n## Tägliche Schritte\n/);
  assert.match(note, /## Feuer-Ziel\n\nDas Regal steht\.\n/);
  const feuer = findFeuer(s.index, { monday: '2026-02-09' });
  assert.deepEqual([feuer.goal, feuer.also, feuer.later], ['Das Regal steht.', '- Steuer ‹b›abgeben‹/b›', '- Keller ausräumen\n- ## Chor-Noten sortieren']);
});

test('week plan: Freitext bei checks für Außerdem sind weitere Punkte, auch ohne Haken; Tag zeigt die Listen', async () => {
  const plan = { situation: '', blocks: [
    ...WEEK_PLAN.blocks,
    { id: 'a', kind: 'checks', use: 'also', question: 'Was steht außerdem an?', reason: '', options: [{ id: 'a1', text: 'Steuer abgeben' }], suggestion: [] },
    { id: 'l', kind: 'checks', use: 'later', question: 'Was bleibt liegen?', reason: '', options: [{ id: 'l1', text: 'Keller' }], suggestion: [] },
  ] };
  const s = setup({ notes: WEEK, now: MONDAY, claude: [plan, EVALUATION] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  await send(s, sheet, {
    g: WEEK_ANSWERS.g,
    a: { confirmed: true, value: { options: ['a1'], remark: '- Reifen **wechseln**\n\n2. ## Arzt anrufen' } },
    // Nur eigene Punkte, kein Kandidat angehakt: der Vorschlag bleibt unbestätigt.
    l: { confirmed: false, value: { options: [], remark: 'Chor' } },
  });
  await s.sheets.idle();
  const note = s.note(FEUER);
  assert.match(note, /## Außerdem\n\n- Steuer abgeben\n- Reifen \*\*wechseln\*\*\n- ## Arzt anrufen\n\n## Bewusst später\n\n- Chor\n\n## Tägliche Schritte\n/);
  assert.doesNotMatch(note, /## Notizen[\s\S]*Reifen/);
  const day = await s.sheets.today(DAY, '2');
  assert.deepEqual([day.also, day.later], [['Steuer abgeben', 'Reifen wechseln', '## Arzt anrufen'], ['Chor']]);
});

test('sectionItems: Punkte ohne Aufzählungszeichen und Kästchen, eingerückte Zeilen hängen am Punkt davor', () => {
  assert.deepEqual(sectionItems('- a\n* [x] b\n  weiter\n\n1. c\nd'), ['a', 'b weiter', 'c', 'd']);
  assert.deepEqual(sectionItems(null), []);
});

test('findFeuer: alte Feuer-Notizen ohne Außerdem und Bewusst später gehen weiter', async () => {
  const feuer = '---\ntype: 1-wochen-feuer\nwoche: W1\nzeitraum: "09.02.2026 – 15.02.2026"\nstatus: aktiv\n---\n\n## Feuer-Ziel\n\nDas Regal steht.\n\n## Erster Zug\n\nHolz.\n\n## Tägliche Schritte\n';
  const s = setup({ notes: { ...WEEK, [FEUER]: feuer }, now: MONDAY });
  const found = findFeuer(s.index, { monday: '2026-02-09' });
  assert.deepEqual([found.goal, found.firstMove, found.also, found.later], ['Das Regal steht.', 'Holz.', null, null]);
});

test('week plan: a failed step holds the note back until the retry', async () => {
  const s = setup({ notes: WEEK, now: MONDAY, claude: [WEEK_PLAN, EVALUATION, EVALUATION] });
  const { createTask } = s.zunder;
  s.zunder.createTask = async () => { throw new Error('Zunder antwortet nicht'); };
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  await send(s, sheet, { g: WEEK_ANSWERS.g, s: WEEK_ANSWERS.s });
  await s.sheets.idle();
  assert.equal(s.sheets.get(sheet.id).entries.find((e) => e.kind === 'weekNote').state, 'failed');
  assert.equal(s.hasNote(FEUER), false);
  s.zunder.createTask = createTask;
  await s.sheets.retry(sheet.id);
  await s.sheets.idle();
  assert.ok(s.sheets.get(sheet.id).entries.every((e) => e.state === 'applied'));
  assert.match(s.note(FEUER), /Holz kaufen `new1`/);
});

test('week plan: follows a review finished on Tuesday, never one still being written', async () => {
  const feuer = '---\ntype: 1-wochen-feuer\nwoche: W1\nzeitraum: "09.02.2026 – 15.02.2026"\nstatus: aktiv\n---\n\n## Feuer-Ziel\n\nDas Regal steht.\n';
  const s = setup({ notes: { ...WEEK, [FEUER]: feuer }, now: new Date('2026-02-16T07:00:00Z'), claude: [new Error('aus')] });
  await s.sheets.tick();
  const review = s.store.get('2026-02-09-weekReview');
  s.store.save({ ...review, state: 'working', submittedAt: 'x' });
  await s.sheets.tick();
  assert.equal(s.store.get('2026-02-16-weekPlan'), null);
  // Fertig, aber ohne Notiz: Die Planung wüsste nichts vom Rückblick.
  s.store.save({ ...review, state: 'done', submittedAt: 'x', entries: [{ id: 'weekNote-1', kind: 'weekNote', state: 'failed' }] });
  await s.sheets.tick();
  assert.equal(s.store.get('2026-02-16-weekPlan'), null);
  s.store.save({ ...review, state: 'done', submittedAt: 'x', entries: [{ id: 'weekNote-1', kind: 'weekNote', state: 'applied' }] });
  s.clock.now = new Date('2026-02-17T07:00:00Z');
  await s.sheets.tick();
  assert.ok(s.store.get('2026-02-16-weekPlan'));
});

test('week: the Sunday before prepares the coming week; missed, the first working day does', async () => {
  const s = setup({ notes: WEEK, now: new Date('2026-02-15T07:00:00Z') });
  await s.sheets.tick();
  assert.ok(s.store.get('2026-02-16-weekPlan'), 'Sonntag vor der Woche');
  const late = setup({ notes: WEEK, now: new Date('2026-02-17T07:00:00Z') });
  await late.sheets.tick();
  assert.ok(late.store.get('2026-02-16-weekPlan'));
  const saturday = setup({ notes: WEEK, now: new Date('2026-02-14T07:00:00Z') });
  await saturday.sheets.tick();
  assert.equal(saturday.store.get('2026-02-16-weekPlan'), null, 'samstags noch nicht');
});

test('week plan: no flame in the past', async () => {
  const s = setup({ notes: WEEK, now: new Date('2026-02-10T18:00:00Z'), claude: [WEEK_PLAN] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  assert.deepEqual(sheet.blocks.filter((b) => b.use === 'flame').map((b) => b.id), ['f3']);
});

test('week plan: an edited note survives undo, an existing one is never replaced', async () => {
  const s = setup({ notes: WEEK, now: MONDAY, claude: [WEEK_PLAN, EVALUATION] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  await send(s, sheet, { g: WEEK_ANSWERS.g });
  await s.sheets.idle();
  writeFileSync(join(s.root, FEUER), `${s.note(FEUER)}\nVon Hand ergänzt.\n`);
  await assert.rejects(s.sheets.undo(sheet.id, 'weekNote-1'), /seitdem geändert/);
  assert.match(s.note(FEUER), /Von Hand/);
  const other = setup({ notes: { ...WEEK, [FEUER]: '---\ntype: 1-wochen-feuer\nzeitraum: "09.02.2026 – 15.02.2026"\n---\n' }, now: MONDAY });
  await assert.rejects(other.sheets.create({ date: DAY, kind: 'weekPlan' }), /schon eine Feuer-Notiz/);
});

test('week plan: without a running Feuersturm it says so and writes nothing', async () => {
  const s = setup({ now: MONDAY });
  const { plan } = (await s.sheets.today(null, '2')).weekly;
  assert.equal(plan.ok, false);
  assert.match(plan.hint, /kein Feuersturm/);
  await assert.rejects(s.sheets.create({ date: DAY, kind: 'weekPlan' }), /kein Feuersturm/);
  await s.sheets.tick();
  assert.equal(s.store.get('2026-02-09-weekPlan'), null);
});

test('week review: prepared on Monday, writes note, status and tracker without a score; the plan follows', async () => {
  const feuer = '---\ntype: 1-wochen-feuer\nwoche: W1\nzeitraum: "09.02.2026 – 15.02.2026"\nstatus: aktiv\n---\n\n# Anderer Titel\n\n## Feuer-Ziel\n\nDas Regal steht.\n\n- Belege `b1` ⏳ 1× verschoben\n\n## Bewusst später\n\n- Steuer (4.1.)\n- Keller\n';
  const fire = '2026-W07';
  const tasks = [
    { id: 'a1', title: 'Holz kaufen', status: 'done', phoenix: { role: 'feuer_schritt', fire } },
    { id: 'b1', title: 'Belege', phoenix: { role: 'feuer_schritt', fire } },
    { id: 'late', title: 'Alte Idee', deferrals: 3 },
    { id: 'keep', title: 'Behalten', deferrals: 2 },
  ];
  const review = { situation: 'Das Holz ist da.', blocks: [
    { id: 'st', kind: 'choice', use: 'goalStatus', question: 'Ziel?', reason: '', suggestion: ['partly'] },
    { id: 'd', kind: 'choice', use: 'decision', question: 'Und jetzt?', reason: '', options: [{ id: 'x', text: 'Egal' }], suggestion: ['change'] },
    { id: 'o', kind: 'checks', use: 'outputs', question: 'Was ist entstanden?', reason: '', options: [{ id: 'o1', text: 'Holz <img src=x> gekauft' }], suggestion: ['o1'] },
  ] };
  const s = setup({ notes: { ...WEEK, [FEUER]: feuer }, tasks, now: new Date('2026-02-16T07:00:00Z'), claude: [review, new Error('aus'), EVALUATION, WEEK_PLAN] });
  await s.sheets.tick();
  const sheet = s.sheets.get('2026-02-09-weekReview');
  assert.equal(s.store.get('2026-02-16-weekPlan'), null);
  // Kein Score und keine Zielerreichung mehr: goalStatus nimmt der Server nicht an.
  assert.deepEqual(sheet.blocks.map((b) => b.use).sort(), ['area', 'decision', 'deferred', 'different', 'later', 'outputs', 'results']);
  const decision = sheet.blocks.find((b) => b.use === 'decision');
  assert.deepEqual([decision.options.map((o) => o.text), decision.suggestion], [['Weiter', 'Ändern', 'Lassen'], ['change']]);
  const later = sheet.blocks.find((b) => b.use === 'later');
  assert.deepEqual([later.question, later.options.map((o) => o.text)], ['Was von „Bewusst später“ ist jetzt dran?', ['Steuer (4.1.)', 'Keller']]);
  assert.equal(sheet.blocks.find((b) => b.use === 'different').reason, 'Fokus: Das Regal steht.');
  await send(s, sheet, {
    d: { confirmed: true, value: { option: 'change' } },
    o: { confirmed: true, value: { options: ['o1'] } },
    results: { confirmed: true, value: { items: { a1: 'reached', b1: 'missed' } } },
    different: { confirmed: true, value: { text: 'Das Holz liegt in der Werkstatt.' } },
    area: { confirmed: true, value: { text: 'Freundschaften.' } },
    later: { confirmed: true, value: { options: ['l1'] } },
    deferred: { confirmed: true, value: { buckets: { keep: ['keep'], drop: ['late'] } } },
  });
  for (let n = 0; n < 5; n += 1) await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.deepEqual(done.entries.map((e) => [e.kind, e.state]), [['drop', 'applied'], ['weekNote', 'applied'], ['closeWeek', 'applied'], ['tracker', 'applied'], ['evaluation', 'applied']]);
  const note = s.note(REVIEW_NOTE);
  assert.match(note, /feuer: "\[\[Feuer W1 - 2026-Q1\]\]"/);
  assert.match(note, /entscheidung: ändern\n/);
  assert.doesNotMatch(note, /score|Score|ziel_status/);
  assert.match(note, /## Fokus\n\nDas Regal steht\.\n/);
  assert.match(note, /## Was ist jetzt anders\?\n\nDas Holz liegt in der Werkstatt\./);
  assert.match(note, /## Weiter, ändern oder lassen\?\n\n\*\*Ändern\*\*\n/);
  assert.match(note, /## Welcher Lebensbereich kommt zu kurz\?\n\nFreundschaften\./);
  assert.match(note, /## Bewusst später\n\n- Steuer \(4\.1\.\): jetzt dran\n- Keller: bleibt später/);
  assert.match(note, /- Belege `b1`: ⏳ 2× verschoben/);
  assert.match(note, /## Fazit\nPasst in den Tag\./);
  assert.doesNotMatch(note, /<img/);
  assert.match(s.note(FEUER), /status: abgeschlossen/);
  // Eine alte Score-Spalte bleibt leer.
  assert.match(s.note(STORM), /\| W1 \| – \| – \| \[\[Feuer-Review W1 - 2026-Q1\]\] \|/);
  assert.match(s.note(STORM), /Bleibt stehen\./);
  assert.equal(s.store.get('2026-02-16-weekPlan')?.week.storm.number, 2);
  // Die Planung bekommt die Entscheidung, den kurzen Bereich und „Bewusst später“ des Rückblicks.
  const plan = s.asked.find((r) => r.input.includes('"days":["2026-02-16"')).input;
  assert.match(plan, /\*\*Ändern\*\*/);
  assert.match(plan, /Freundschaften/);
  assert.match(plan, /Steuer \(4\.1\.\): jetzt dran/);
  // Der Rückblick fragt ohne Score und nennt den Fokus beim Namen.
  const asked = s.asked.find((r) => r.input.includes('"focusOfTheWeek":"Das Regal steht."'));
  assert.match(asked.system, /Keine Scores/);
  assert.doesNotMatch(asked.system, /Wochenziel|goalStatus/);
  assert.match(asked.input, /"later":\[\{"id":"l1","text":"Steuer \(4\.1\.\)"/);

  for (const id of ['tracker-4', 'closeWeek-3', 'weekNote-2']) await s.sheets.undo(sheet.id, id);
  assert.equal(s.hasNote(REVIEW_NOTE), false);
  assert.match(s.note(FEUER), /status: aktiv/);
  assert.equal(s.note(STORM).replace(/\n+/g, '\n'), WEEK[STORM].replace(/\n+/g, '\n'));
});

test('weekly sheets are part of the backup; ISO week 53 and Sundays are handled', async () => {
  const s = setup({ notes: WEEK, now: MONDAY, claude: [new Error('aus')] });
  await s.sheets.create({ date: DAY, kind: 'weekPlan' });
  const other = createSheetStore({ dir: mkdtempSync(join(tmpdir(), 'vc-sheets-')) });
  other.replaceWith(s.store.snapshot());
  assert.equal(other.get('2026-02-09-weekPlan').source, 'short');
  assert.deepEqual(weekTargets('2026-12-28'), { weekPlan: '2026-12-28', weekReview: '2026-12-21' });
  assert.deepEqual(weekTargets('2027-01-03'), { weekPlan: '2027-01-04', weekReview: '2026-12-28' });
});

test('Morgenbogen mittwochs: Stimmt der Fokus noch? Ändern ersetzt nur das Feuer-Ziel', async () => {
  const feuer = '---\ntype: 1-wochen-feuer\nwoche: W1\nzeitraum: "09.02.2026 – 15.02.2026"\nstatus: aktiv\n---\n\n## Feuer-Ziel\n\nDas **Regal** steht.\n\n- Unterpunkt\n\n## Erster Zug\n\nHolz.\n\n## Außerdem\n\n- Steuer\n';
  const notes = { ...WEEK, [FEUER]: feuer };
  // 05:30 in Berlin ist Mittwoch, egal was UTC sagt; der Morgenbogen entsteht zur planHour.
  const s = setup({ notes, now: new Date('2026-02-11T04:30:00Z'), claude: [PLAN, EVALUATION] });
  await s.sheets.tick();
  const sheet = s.sheets.get('2026-02-11-plan');
  const [focus] = sheet.blocks;
  assert.deepEqual([focus.use, focus.kind, focus.question, focus.reason, focus.placeholder], ['focus', 'choice', 'Stimmt der Fokus noch?', 'Das Regal steht.', 'Neuer Fokus']);
  assert.deepEqual(focus.options, [{ id: 'keep', text: 'Ja, weiter' }]);
  assert.deepEqual(focus.suggestion, []);
  // Claude darf den Baustein nicht selbst wählen.
  assert.doesNotMatch(JSON.stringify(sheetSchema('plan')), /"focus"/);

  await send(s, sheet, { focus: { confirmed: true, value: { text: '## Der Keller\nist leer.' } } });
  await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.deepEqual(done.entries.map((e) => [e.kind, e.state]), [['focus', 'applied']]);
  assert.equal(s.note(FEUER), feuer.replace('## Feuer-Ziel\n\nDas **Regal** steht.\n\n- Unterpunkt\n', '## Feuer-Ziel\nDer Keller ist leer.\n'));
  assert.equal((await s.sheets.today('2026-02-11', '2')).goal, 'Der Keller ist leer.');
  await s.sheets.undo(sheet.id, 'focus-1');
  assert.match(s.note(FEUER), /## Feuer-Ziel\nDas \*\*Regal\*\* steht\.\n\n- Unterpunkt\n\n## Erster Zug/);
});

test('Morgenbogen: „Ja, weiter“ und Überspringen ohne Folgen, kein Fokus-Baustein an anderen Tagen oder ohne Fokus', async () => {
  const feuer = '---\ntype: 1-wochen-feuer\nwoche: W1\nzeitraum: "09.02.2026 – 15.02.2026"\nstatus: aktiv\n---\n\n## Feuer-Ziel\n\nDas Regal steht.\n';
  const s = setup({ notes: { ...WEEK, [FEUER]: feuer }, now: new Date('2026-02-11T07:00:00Z'), claude: [new Error('aus')] });
  const sheet = await s.sheets.create({ date: '2026-02-11', kind: 'plan' });
  assert.equal(sheet.blocks[0].use, 'focus');
  await send(s, sheet, { focus: { confirmed: true, value: { option: 'keep' } } });
  await s.sheets.idle();
  assert.deepEqual(s.sheets.get(sheet.id).entries, []);
  assert.equal(s.note(FEUER), feuer);
  assert.equal(s.hasNote('daily-notes/2026-02-11.md'), false);
  const tuesday = await setup({ notes: { ...WEEK, [FEUER]: feuer }, now: MONDAY, claude: [new Error('aus')] }).sheets.create({ date: DAY, kind: 'plan' });
  assert.equal(tuesday.blocks.some((b) => b.use === 'focus'), false);
  const none = await setup({ notes: WEEK, now: new Date('2026-02-11T07:00:00Z'), claude: [new Error('aus')] }).sheets.create({ date: '2026-02-11', kind: 'plan' });
  assert.equal(none.blocks.some((b) => b.use === 'focus'), false);
  const review = await s.sheets.create({ date: '2026-02-11', kind: 'review' });
  assert.equal(review.blocks.some((b) => b.use === 'focus'), false);
});

test('week review: a sheet from before 2027 still writes its answers, but no score', () => {
  const block = (id, kind, use, extra = {}) => ({ id, kind, use, question: '?', reason: '', ...extra });
  const sheet = {
    kind: 'weekReview',
    day: { goal: 'Das Regal steht.', feuer: { path: 'p/Feuer W1 - 2026-Q1.md' } },
    week: { monday: '2026-02-09', sunday: '2026-02-15', minutes: [], storm: { number: 1, label: '2026-Q1', title: 'Feuersturm 2026-Q1' } },
    top: [],
    blocks: [block('st', 'choice', 'goalStatus'), block('results', 'compare', 'results', { options: [{ id: 'a1', text: 'Holz' }] }), block('adjust', 'text', 'adjust')],
    answers: { st: { option: 'partly' }, results: { items: { a1: 'reached' } }, adjust: { text: 'Früher anfangen.' } },
    remarks: {},
  };
  const note = weekReviewText(sheet);
  assert.match(note, /ziel_status: teilweise/);
  assert.match(note, /## Fokus\n\nDas Regal steht\.\n\n→ ⚠️ teilweise/);
  assert.match(note, /## Anpassungen für nächste Woche\n\nFrüher anfangen\./);
  assert.doesNotMatch(note, /score|Score/);
  assert.deepEqual([trackerValues(sheet).status, trackerValues(sheet).score, trackerValues(sheet).entscheidung], ['⚠️', undefined, undefined]);
});

test('fillTracker keeps foreign cells, adds a missing row, leaves odd rows alone', () => {
  const table = '| Woche | Sport | Score |\n|---|---|---|\n| W1 | 2/3 | 70/100 |';
  assert.equal(fillTracker(table, 1, { score: '50/100' }), null);
  assert.equal(fillTracker(table, 2, { score: '50/100' }), `${table}\n| W2 | – | 50/100 |`);
  assert.equal(fillTracker('| Woche | Score |\n|---|---|\n| W1 | [[a|b]] |  |', 1, { score: '1' }), null);
  assert.equal(fillTracker('Kein Text', 1, {}), null);
});

// --- Eingang ---

function setupInbox({ claude = [], ...options } = {}) {
  const s = setup({ claude, ...options });
  mkdirSync(join(s.root, 'inbox'), { recursive: true });
  const state = createStateStore();
  const editor = createEditor({ vaultPath: s.root, index: s.index });
  const router = createCaptureRouter({ capture: createCapture({ vaultPath: s.root, folder: 'inbox' }), zunder: s.zunder, state, now: () => s.clock.now, logger: quiet });
  const make = () => createInbox({
    state, editor, sheets: s.sheets, zunder: () => s.zunder, now: () => s.clock.now, logger: quiet, claude: s.writer, settings: s.settings,
    async capture({ text, title, captureId }) {
      const r = await router.route({ text, title, source: 'cockpit', captureId });
      if (r.path) s.index.refresh(r.path);
      return r;
    },
  });
  const inbox = make();
  const add = async (text, cid, target) => {
    inbox.add({ text, cid, target, at: '2026-02-10T06:30:00Z' });
    await inbox.idle();
    return inbox.list(DAY).find((i) => i.id === cid);
  };
  return { ...s, state, inbox, add, makeInbox: make };
}

test('inbox: sorts by itself, keeps the source text, resending files nothing twice', async () => {
  const s = setupInbox({ claude: [
    { target: 'task', sure: true, title: 'Schrauben kaufen', due: '2026-02-12' },
    { target: 'moment', sure: true },
    { target: 'note', sure: true },
    { target: 'task', sure: false, title: 'Unklar' },
    new Error('aus'),
  ] });
  const before = s.zunder.all.size;
  const task = await s.add('Ich muss Donnerstag noch Schrauben kaufen', 'c1');
  assert.deepEqual([task.state, task.target], ['filed', 'task']);
  assert.match(task.where, /^Aufgabe · /);
  assert.deepEqual([s.zunder.all.size, s.zunder.all.get('new1').title, s.zunder.all.get('new1').due], [before + 1, 'Schrauben kaufen', '2026-02-12']);
  await s.add('Ich muss Donnerstag noch Schrauben kaufen', 'c1');
  assert.equal(s.zunder.all.size, before + 1);

  assert.equal((await s.add('Spaziergang am See', 'c2')).where, 'Tagesnotiz');
  assert.match(s.note(), /- 07:30 Spaziergang am See/);
  const note = await s.add('Regal könnte höher sein', 'c3');
  assert.equal(note.error, null);
  assert.match(s.note(note.path), /Regal könnte höher sein/);
  // Unsicheres und Unerreichbares bleibt sichtbar offen, auch am nächsten Tag.
  assert.deepEqual([(await s.add('Hm', 'c4')).state, (await s.add('Noch was', 'c5')).state], ['open', 'open']);
  s.clock.now = new Date('2026-02-11T07:00:00Z');
  assert.deepEqual(s.inbox.list('2026-02-11').map((i) => i.id).sort(), ['c4', 'c5']);
});

test('inbox: redirecting takes the old filing back, changed ones stay put', async () => {
  const s = setupInbox({ claude: [{ target: 'note', sure: true }] });
  const note = await s.add('Fenster putzen', 'c1');
  const task = await s.inbox.move('c1', 'task');
  assert.equal(s.hasNote(note.path), false);
  assert.deepEqual([task.target, s.zunder.all.get('new1').title], ['task', 'Fenster putzen']);
  await s.inbox.move('c1', 'moment');
  assert.equal(s.zunder.all.get('new1').status, 'dropped');
  assert.match(s.note(), /Fenster putzen/);
  // Zurück zur Notiz: eine neue, nicht die gemerkte alte.
  const again = await s.inbox.move('c1', 'note');
  assert.ok(s.hasNote(again.path));
  assert.doesNotMatch(s.note(), /Fenster putzen/);
  writeFileSync(join(s.root, again.path), 'Von Hand geändert');
  await assert.rejects(s.inbox.move('c1', 'task'), /seitdem geändert/);
  await assert.rejects(s.inbox.remove('c1'), /seitdem geändert/);
  assert.equal(s.inbox.list(DAY)[0].state, 'filed');
});

test('inbox: explicit targets need no Claude, failures stay open, a restart finishes the rest', async () => {
  const s = setupInbox({ claude: [] });
  const { createTask } = s.zunder;
  s.zunder.createTask = async () => { throw new Error('Zunder antwortet nicht'); };
  const failed = await s.add('Müll rausbringen', 'c1', 'task');
  assert.deepEqual([failed.state, failed.error], ['open', 'Zunder antwortet nicht']);
  s.zunder.createTask = createTask;
  assert.equal((await s.inbox.move('c1', 'task')).state, 'filed');
  assert.equal(s.asked.length, 0);
  await s.inbox.remove('c1');
  assert.equal(s.zunder.all.get('new1').status, 'dropped');
  assert.deepEqual(s.inbox.list(DAY), []);
  s.state.set('eingang:c2', { id: 'c2', text: 'Nach dem Neustart', at: '2026-02-10T06:00:00Z', moves: 0, state: 'sorting', wanted: 'moment' });
  const next = s.makeInbox();
  next.resume();
  await next.idle();
  assert.match(s.note(), /Nach dem Neustart/);
  assert.throws(() => s.inbox.add({ text: ' ', cid: 'c3' }), /leer/);
});

test('inbox: an answer waits for the open sheet, unknown questions do not count', async () => {
  const sheet = { situation: 'Ruhig.', blocks: [{ id: 'q', kind: 'text', use: 'note', question: 'Was brauchst du für den Zahnarzt?', reason: '' }] };
  const s = setupInbox({ claude: [sheet, { target: 'answer', sure: true, question: `${DAY}-plan/q` }, { target: 'answer', sure: true, question: 'erfunden' }] });
  await s.sheets.create({ date: DAY, kind: 'plan' });
  const item = await s.add('Die Versichertenkarte', 'c1');
  assert.deepEqual([item.state, item.answer, item.where], ['answer', { sheet: `${DAY}-plan`, block: 'q' }, 'Was brauchst du für den Zahnarzt?']);
  assert.equal((await s.inbox.taken('c1')).state, 'filed');
  assert.equal((await s.inbox.move('c1', 'moment')).where, 'Tagesnotiz');
  assert.equal((await s.add('Und noch etwas', 'c2')).state, 'open');
});

const OLD_STORM = '20-phoenix/feuerstürme/Feuersturm 2026-Q1.md';
const CYCLE = '20-phoenix/zyklen/Zyklus 2026-H1.md';
const RITUAL_NOTES = {
  [OLD_STORM]: '---\ntype: feuersturm\nstatus: aktiv\nstart: "2025-11-17"\nende: "2026-02-08"\nzyklus: "[[Zyklus 2026-H1]]"\n---\n# Feuersturm\n\n## Richtung\n\nBis Ende Januar will ich eine Werkstatt haben, weil ich bauen will.\n\n## Woran man es sieht\n\nDas Regal steht.\n\n## Aufwinde\n\n- Holz besorgen\n- **Werkbank** aufbauen\n- Chor\n\n## 12-Wochen-Review\n',
  '20-phoenix/reviews/Feuer-Review W1 - 2026-Q1.md': '---\ntype: feuer-review\nfeuersturm: "[[Feuersturm 2026-Q1]]"\nwoche: W1\nscore: 60\n---\n## Was lief gut?\n\nHolz gekauft\n',
  '20-phoenix/reviews/Feuer-Review W12 - 2026-Q1.md': '---\ntype: feuer-review\nfeuersturm: "[[Feuersturm 2026-Q1]]"\nwoche: W12\nscore: 80\n---\n',
  [CYCLE]: '---\ntype: phönix-zyklus\nstatus: aktiv\nende: "2026-02-15"\nära: "[[Ära 1]]"\n---\n# Zyklus\n\n## Zyklus-Ziele\n\n### Werkstatt\n\n## Phasen\n\n| Phase | Start | Ende | Status |\n|---|---|---|---|\n| Sturm 1 | 17.11.2025 | 08.02.2026 | 🔥 läuft |\n| Asche 1 | 09.02.2026 | 15.02.2026 | – |\n\n## Reviews & Bilanzen\n\n- alt\n- [[Zyklus-Retro Zyklus 2026-H1]] — *wird am Ende erstellt*\n',
  '20-phoenix/Ära 1.md': '---\ntype: phönix-ära\n---\n# Ära\nVision: Ruhe.\n\n## Flüge\n\n| # | Flug | Kurs | Status | Link |\n|---|---|---|---|---|\n| 1 | 2026 | | 🔥 Aktiv | [[Zyklus 2026-H1]] |\n| 2 | 2027 | | 🔲 Geplant | |\n\n## Jährliche Zwischenbilanz\n\n### Jahr 1 (2026)\n\n> Wird beim Ära-Blick ausgefüllt.\n\n### Jahr 2 (2027)\n',
};
const said = (text) => ({ confirmed: true, value: { text } });
const STORM_REVIEW = '20-phoenix/reviews/Feuersturm-Review Feuersturm 2026-Q1.md';

test('rituals: storm review asks for the direction without a score, then ashes, then the Ära-Blick; each written, linked and reversible', async () => {
  const s = setup({ notes: RITUAL_NOTES, claude: [
    { situation: 'Zwölf Wochen.', blocks: [
      { id: 'w', kind: 'text', use: 'led', question: 'Wohin hat dich die Werkstatt geführt?', reason: '' },
      { id: 'a', kind: 'checks', use: 'updrafts', question: 'Was hat getragen?', reason: '', options: [{ id: 'x', text: 'Erfunden' }], suggestion: ['u1', 'x'] },
      { id: 'v', kind: 'choice', use: 'verdict', question: 'Insgesamt?', reason: '', suggestion: ['erfolgreich'] },
      { id: 'r', kind: 'compare', use: 'results', question: 'Ziele?', reason: '', suggestion: ['g1:reached'] },
    ] },
    EVALUATION,
  ] });
  const kinds = async () => (await s.sheets.today(null, '2')).rituals.map((r) => r.kind);
  assert.deepEqual(await kinds(), ['stormReview']);
  await assert.rejects(s.sheets.create({ date: DAY, kind: 'eraReview' }), /steht gerade nicht an/);
  await assert.rejects(s.sheets.create({ date: DAY, kind: 'cycleRetro' }), /gibt es nicht/);

  const review = await s.sheets.create({ date: DAY, kind: 'stormReview' });
  assert.equal(review.id, '2026-02-08-stormReview');
  assert.deepEqual(review.blocks.map((b) => b.use), ['led', 'updrafts', 'different', 'learned', 'course', 'next'], 'kein Urteil, keine Ziele');
  const byUse = Object.fromEntries(review.blocks.map((b) => [b.use, b]));
  assert.deepEqual(byUse.updrafts.options.map((o) => o.text), ['Holz besorgen', 'Werkbank aufbauen', 'Chor']);
  assert.deepEqual(byUse.updrafts.suggestion, ['u1']);
  const input = JSON.parse(s.asked[0].input);
  assert.equal(input.direction, 'Bis Ende Januar will ich eine Werkstatt haben, weil ich bauen will.');
  assert.equal(input.missingWeeks.length, 10);
  assert.equal('average' in input || 'trend' in input || 'course' in input && Array.isArray(input.course), false, 'kein Score');
  assert.doesNotMatch(s.asked[0].system, /verdict|results \(compare/);
  await send(s, review, { w: said('In die Werkstatt\n## Kein Titel'), a: { confirmed: true, value: { options: ['u2'] } }, [byUse.next.id]: said('Möbel') });
  await s.sheets.idle();
  const note = s.note(STORM_REVIEW);
  assert.match(note, /## Richtung\n\nBis Ende Januar will ich eine Werkstatt haben/);
  assert.match(note, /## Wohin die Richtung geführt hat\n\nIn die Werkstatt\n\\## Kein Titel/);
  assert.match(note, /- \[ \] Holz besorgen\n- \[x\] Werkbank aufbauen/);
  assert.match(note, /## Fazit/);
  assert.doesNotMatch(note, /score|Score|bilanz|Ø/);
  assert.match(s.note(OLD_STORM), /status: abgeschlossen/);
  assert.match(s.note(OLD_STORM), /## 12-Wochen-Review\n+- \[\[Feuersturm-Review Feuersturm 2026-Q1\]\]/);
  assert.doesNotMatch(s.asked[1].system, /`score` \(0–10\)/);

  // Abgeschickt bleibt es noch zum Nachlesen stehen; die Ruhewoche kommt dazu, und weil der Zyklus
  // in zwei Wochen endet und kein Sturm mehr läuft, schon der Ära-Blick.
  assert.deepEqual(await kinds(), ['stormReview', 'ashes', 'eraReview']);
  const ashes = await s.sheets.create({ date: DAY, kind: 'ashes' });
  assert.equal(ashes.source, 'short');
  const energy = ashes.blocks.find((b) => b.use === 'energy');
  await send(s, ashes, { [energy.id]: { confirmed: true, value: { number: 6 } } });
  await s.sheets.idle();
  const rest = '20-phoenix/aschezeiten/Aschezeit 2026-02.md';
  assert.match(s.note(rest), /energie_start: 6/);
  assert.doesNotMatch(s.note(rest), /Loslassen|Fazit/);
  assert.equal(s.asked.length, 3, 'keine Auswertung der Ruhewoche');

  s.clock.now = new Date('2026-02-16T08:00:00Z');
  assert.deepEqual(await kinds(), ['eraReview'], 'ohne Flug keine Sturmplanung');
  const era = await s.sheets.create({ date: '2026-02-16', kind: 'eraReview' });
  assert.deepEqual(era.blocks.map((b) => [b.use, b.question]), [
    ['real', 'Was ist wahr geworden oder näher gerückt?'], ['notMore', 'Was willst du nicht mehr, oder nicht mehr so?'],
    ['reachable', 'Was ist unter heutigen Umständen erreichbar?'], ['course', 'Welchen Kurs nimmt der nächste Flug?'],
  ]);
  await send(s, era, { real: said('Die Werkstatt steht'), course: said('2027 geht es um Möbel, weil ich bauen will.') });
  await s.sheets.idle();
  const done = s.sheets.get(era.id);
  assert.deepEqual(done.entries.map((e) => [e.kind, e.state]), [['ritualNote', 'applied'], ['ritualLink', 'applied'], ['ritualTable', 'applied'], ['ritualYear', 'applied'], ['ritualClose', 'applied']]);
  const file = '20-phoenix/flüge/Ära-Blick 2026.md';
  assert.match(s.note(file), /type: ära-blick\n[\s\S]*jahr: 2026\nzyklus: "\[\[Zyklus 2026-H1\]\]"\nära: "\[\[Ära 1\]\]"/);
  assert.match(s.note(file), /## Feuerstürme\n\n- \[\[Feuersturm 2026-Q1\]\]/);
  assert.match(s.note(file), /## Welchen Kurs nimmt der nächste Flug\?\n\n2027 geht es um Möbel/);
  assert.match(s.note(CYCLE), /- alt\n- \[\[Zyklus-Retro Zyklus 2026-H1\]\] — \*wird am Ende erstellt\*\n- \[\[Ära-Blick 2026\]\]/);
  assert.match(s.note(CYCLE), /\| 08\.02\.2026 \| ✅ abgeschlossen → \[\[Feuersturm 2026-Q1\]\] · \[\[Feuersturm-Review Feuersturm 2026-Q1\\\|Rückblick\]\] \|/);
  assert.match(s.note(CYCLE), /\| 15\.02\.2026 \| 🌑 läuft → \[\[Aschezeit 2026-02\]\] \|/);
  const eraNote = '20-phoenix/Ära 1.md';
  assert.match(s.note(eraNote), /\| 2026 \| \| ✅ Abgeschlossen \| \[\[Zyklus 2026-H1\]\] · \[\[Ära-Blick 2026\\\|Ära-Blick\]\] \|/);
  assert.match(s.note(eraNote), /### Jahr 1 \(2026\)\n\n> Aus dem \[\[Ära-Blick 2026\|Ära-Blick\]\] vom 16\.02\.2026\.\n\n- \*\*Wahr geworden:\*\* Die Werkstatt steht\n- \*\*Kurs:\*\* 2027 geht es um Möbel, weil ich bauen will\.\n\n### Jahr 2 \(2027\)\n?$/);
  assert.doesNotMatch(s.note(eraNote), /ausgefüllt/);
  assert.match(s.note(CYCLE), /status: abgeschlossen/);
  for (const e of [...done.entries].reverse()) await s.sheets.undo(era.id, e.id);
  assert.equal(s.hasNote(file), false);
  assert.match(s.note(eraNote), /🔥 Aktiv \| \[\[Zyklus 2026-H1\]\] \|/);
  assert.match(s.note(eraNote), /### Jahr 1 \(2026\)\n\n> Wird beim Ära-Blick ausgefüllt\./);
  assert.match(s.note(CYCLE), /status: aktiv/);
});

test('rituals: an old storm with goals and scores still gets a review without score; a stored cycle retro breaks nothing', async () => {
  const old = '---\ntype: feuersturm\nstatus: aktiv\nstart: "2025-11-17"\nende: "2026-02-08"\nzyklus: "[[Zyklus 2026-H1]]"\n---\n# Feuersturm\n\n## Ziele (max. 3)\n\n### Ziel 1: Regal\n\n**Lag-Metrik**: 4 Bretter\n\n## Wochen-Tracker (Lead-Metriken)\n\n| Woche | Score |\n|---|---|\n| W1 | 60/100 |\n\n## 12-Wochen-Review\n';
  const s = setup({ notes: { ...RITUAL_NOTES, [OLD_STORM]: old }, claude: [] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'stormReview' });
  assert.equal(sheet.blocks.some((b) => b.kind === 'compare' || b.use === 'updrafts'), false);
  await send(s, sheet, { led: said('Regal steht halb') });
  await s.sheets.idle();
  assert.equal(s.sheets.get(sheet.id).entries.every((e) => e.state === 'applied'), true);
  assert.doesNotMatch(s.note(STORM_REVIEW), /score|Ø|## Richtung/);

  // Eine Zyklus-Retro von vor 2027, mitten im Eintragen liegen geblieben.
  const retro = { ...structuredClone(s.store.get(sheet.id)), id: '2026-02-15-cycleRetro', kind: 'cycleRetro', date: '2026-02-15', state: 'working', submittedAt: null, sendId: null, entries: [{ id: 'ritualNote-1', kind: 'ritualNote', title: 'Retro-Notiz des Zyklus', state: 'pending', error: null }] };
  s.store.save(retro);
  const again = s.make();
  again.resume();
  await again.idle();
  assert.equal(again.get(retro.id).kind, 'cycleRetro');
  await assert.rejects(again.submit({ id: retro.id, revision: retro.revision, answers: {}, sendId: 'send-0002' }), /gibt es nicht mehr/);
  s.clock.now = new Date('2026-02-16T08:00:00Z');
  assert.deepEqual((await again.today(null, '2')).rituals.map((r) => r.kind), ['ashes', 'eraReview']);
});

test('rituals: the year balance keeps own lines, adds a missing year and runs only once', () => {
  const sheet = { ritual: { year: '2027', today: '2027-12-28' }, blocks: [{ id: 'a', use: 'reachable' }, { id: 'b', use: 'notMore' }], answers: { a: { text: 'Sport\nund Ruhe' }, b: { text: 'Hetze' } } };
  const own = '### Jahr 3 (2027)\n\nSchon notiert.\n\n### Jahr 4 (2028)';
  const filled = yearBalance(own, sheet, 'Ära-Blick 2027');
  assert.equal(filled, '### Jahr 3 (2027)\n\nSchon notiert.\n\n> Aus dem [[Ära-Blick 2027|Ära-Blick]] vom 28.12.2027.\n\n- **Nicht mehr:** Hetze\n- **Erreichbar:** Sport und Ruhe\n\n### Jahr 4 (2028)');
  assert.equal(yearBalance(filled, sheet, 'Ära-Blick 2027'), filled);
  assert.match(yearBalance('### Jahr 1 (2026)\n\nfertig', sheet, 'Ära-Blick 2027'), /fertig\n\n### 2027\n\n> Aus dem \[\[Ära-Blick 2027\|Ära-Blick\]\]/);
});

test('rituals: the Ära-Blick also follows a flight', async () => {
  const flight = '20-phoenix/flüge/Flug 2026.md';
  const s = setup({ notes: {
    '20-phoenix/Ära 1.md': RITUAL_NOTES['20-phoenix/Ära 1.md'].replace('[[Zyklus 2026-H1]]', '[[Flug 2026]]'),
    [flight]: '---\ntype: flug\nstatus: aktiv\nstart: "2026-01-01"\nende: "2026-02-08"\nära: "[[Ära 1]]"\n---\n# Flug 2026\n\n## Kurs\n\n2026 geht es um Ruhe.\n\n## Ära-Blick\n',
    [CYCLE]: RITUAL_NOTES[CYCLE].replace('ende: "2026-02-15"', 'ende: "2026-01-31"'),
    '20-phoenix/zyklen/Zyklus-Retro Zyklus 2026-H1.md': '---\ntype: zyklus-retro\nzyklus: "[[Zyklus 2026-H1]]"\n---\n',
  }, claude: [] });
  const [era] = (await s.sheets.today(null, '2')).rituals;
  assert.deepEqual([era.kind, era.date, era.title, era.ok], ['eraReview', '2026-02-08', 'Flug 2026', true]);
  const sheet = await s.sheets.create({ date: DAY, kind: 'eraReview' });
  await send(s, sheet, { notMore: said('Hetze') });
  await s.sheets.idle();
  const note = s.note('20-phoenix/flüge/Ära-Blick 2026.md');
  assert.match(note, /flug: "\[\[Flug 2026\]\]"/);
  assert.match(s.note(flight), /status: abgeschlossen/);
  assert.match(s.note(flight), /## Ära-Blick\n+- \[\[Ära-Blick 2026\]\]/);
  assert.match(s.note('20-phoenix/Ära 1.md'), /✅ Abgeschlossen \| \[\[Flug 2026\]\] · \[\[Ära-Blick 2026\\\|Ära-Blick\]\]/);
});

test('rituals: an old cycle retro counts as the Ära-Blick', async () => {
  const s = setup({ notes: {
    [CYCLE]: RITUAL_NOTES[CYCLE].replace('ende: "2026-02-15"', 'ende: "2026-02-05"'),
    '20-phoenix/zyklen/Zyklus-Retro Zyklus 2026-H1.md': '---\ntype: zyklus-retro\nzyklus: "[[Zyklus 2026-H1]]"\n---\n',
  }, claude: [] });
  await assert.rejects(s.sheets.create({ date: DAY, kind: 'eraReview' }), /schon eine Notiz/);
});

test('rituals: done elsewhere, the prepared sheet disappears; a broken one does not stop the day', async () => {
  const s = setup({ notes: RITUAL_NOTES, claude: [] });
  await s.sheets.create({ date: DAY, kind: 'stormReview' });
  const path = '20-phoenix/reviews/Feuersturm-Review Feuersturm 2026-Q1.md';
  writeFileSync(join(s.root, path), '---\ntype: feuersturm-review\nfeuersturm: "[[Feuersturm 2026-Q1]]"\n---\n');
  s.index.refresh(path);
  assert.deepEqual((await s.sheets.today(null, '2')).rituals.map((r) => r.kind), ['ashes', 'eraReview']);
  const { getNote } = s.index;
  s.index.getNote = (p) => { if (p === OLD_STORM || p === path) throw new Error('kaputt'); return getNote(p); };
  await s.sheets.tick();
  assert.equal(s.store.get(`${DAY}-plan`).state, 'open');
  assert.equal(s.store.get('2026-02-08-ashes'), null);
});

test('rituals: prepared on their own, and kept out of the history of the day', async () => {
  const s = setup({ notes: RITUAL_NOTES, claude: [] });
  await s.sheets.tick();
  assert.equal(s.store.get('2026-02-08-stormReview').state, 'open');
  s.store.save({ ...s.store.get('2026-02-08-stormReview'), submittedAt: '2026-02-09T08:00:00Z' });
  assert.deepEqual(s.store.recent(DAY, 5), []);
  assert.deepEqual(s.store.recent(DAY, 5, { week: true }), []);
});

test('rituals: late answers use the day of sending and fresh facts; undoing the note undoes what builds on it', async () => {
  const s = setup({ notes: RITUAL_NOTES, claude: [] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'stormReview' });
  s.clock.now = new Date('2026-02-12T08:00:00Z');
  const week = '20-phoenix/reviews/Feuer-Review W2 - 2026-Q1.md';
  writeFileSync(join(s.root, week), '---\ntype: feuer-review\nfeuersturm: "[[Feuersturm 2026-Q1]]"\nwoche: W2\nscore: 100\n---\n');
  s.index.refresh(week);
  await send(s, sheet, { good: said('Feste Zeiten') });
  await s.sheets.idle();
  const path = '20-phoenix/reviews/Feuersturm-Review Feuersturm 2026-Q1.md';
  assert.match(s.note(path), /date: 2026-02-12/);
  assert.match(s.note(path), /\[\[Feuer-Review W2 - 2026-Q1\]\]/);
  await s.sheets.undo(sheet.id, s.sheets.get(sheet.id).entries.find((e) => e.kind === 'ritualNote').id);
  assert.equal(s.hasNote(path), false);
  assert.match(s.note(OLD_STORM), /status: aktiv/);
  assert.equal(s.note(OLD_STORM).includes('[[Feuersturm-Review'), false);
  assert.match(s.note(CYCLE), /🔥 läuft/);
});

test('rituals: an empty rest week still gets its note; failures stay visible; restart finishes old ones', async () => {
  const s = setup({ notes: { ...RITUAL_NOTES, '20-phoenix/reviews/R.md': '---\ntype: feuersturm-review\nfeuersturm: "[[Feuersturm 2026-Q1]]"\n---\n' }, claude: [] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'ashes' });
  await send(s, sheet, {});
  await s.sheets.idle();
  assert.equal(s.hasNote('20-phoenix/aschezeiten/Aschezeit 2026-02.md'), true);

  const saved = s.store.get(sheet.id);
  saved.entries.at(-1).state = 'failed';
  s.store.save(saved);
  s.clock.now = new Date('2026-02-20T08:00:00Z');
  assert.deepEqual((await s.sheets.today(null, '2')).rituals.map((r) => r.kind), ['ashes', 'eraReview']);

  s.store.save({ ...saved, state: 'working' });
  s.clock.now = new Date('2026-04-20T08:00:00Z');
  const again = s.make();
  again.resume();
  await again.idle();
  assert.equal(s.store.get(sheet.id).state, 'done');
});

test('interview: ashes run section by section; Claude sharpens the next one with the answers so far', async () => {
  const notes = { ...RITUAL_NOTES, '20-phoenix/reviews/R.md': '---\ntype: feuersturm-review\nfeuersturm: "[[Feuersturm 2026-Q1]]"\n---\n' };
  const s = setup({ notes, claude: [
    { situation: 'Zwölf Wochen Werkstatt.', blocks: [
      { id: 'e', kind: 'scale', use: 'energy', question: 'Energie?', reason: '' },
      { id: 'm', kind: 'text', use: 'moment', question: 'Welcher Moment?', reason: '' },
      { id: 'k', kind: 'text', use: 'keep', question: 'Was nimmst du mit?', reason: '' },
    ] },
    { bridge: 'Du nennst die Abende in der Werkstatt.', blocks: [
      { id: 'k', kind: 'checks', use: 'keep', question: 'Was davon nimmst du mit?', reason: '', options: [{ id: 'a', text: 'Abende in der Werkstatt' }, { id: 'b', text: 'Holz selbst holen' }] },
      { id: 'zz', kind: 'text', use: 'moment', question: 'Schon beantwortet', reason: '' },
      { id: 'n', kind: 'text', use: 'note', question: 'Eine Nachfrage, die ashes nicht kennt', reason: '' },
    ] },
    new Error('Claude ist weg'),
  ] });
  const sheet = await s.sheets.create({ date: DAY, kind: 'ashes' });
  const { steps } = sheet.interview;
  const at = (n) => steps[n].map((id) => sheet.blocks.find((b) => b.id === id).use);
  assert.deepEqual([at(0), at(1), at(2)], [['energy', 'moment'], ['learned', 'keep', 'letGo'], ['recovery', 'avoid', 'outlook']]);
  assert.equal(sheet.blocks.length, 8, 'ältere Apps sehen alles auf einer Seite');
  assert.equal(sheet.prep, undefined, 'der Auftrag bleibt auf dem Server');

  const first = await s.sheets.step({ id: sheet.id, revision: sheet.revision, step: 0, answers: { e: { confirmed: true, value: { number: 4, remark: 'aber müde' } }, m: said('Abends allein in der Werkstatt') } });
  assert.equal(first.interview.at, 1);
  assert.equal(first.interview.refining, 1);
  await s.sheets.idle();
  const refineReq = JSON.parse(s.asked[1].input);
  assert.deepEqual(refineReq.answered, [{ question: 'Energie?', answer: '4 von 10 – Dazu: aber müde' }, { question: 'Welcher Moment?', answer: 'Abends allein in der Werkstatt' }]);
  assert.deepEqual(refineReq.next.map((b) => b.use), ['learned', 'keep', 'letGo']);
  assert.match(s.asked[1].system, /Interview/);

  const view = s.sheets.get(sheet.id);
  assert.equal(view.interview.refining, null);
  assert.equal(view.interview.bridges[1], 'Du nennst die Abende in der Werkstatt.');
  const keep = view.blocks.find((b) => b.use === 'keep');
  assert.deepEqual([keep.id, keep.kind, keep.options.length], ['k', 'checks', 2]);
  assert.deepEqual(view.interview.steps[1].map((id) => view.blocks.find((b) => b.id === id).use), ['learned', 'keep', 'letGo'], 'nur Zwecke des Abschnitts, nichts Fremdes');
  assert.equal(view.blocks.filter((b) => b.use === 'moment').length, 1);
  assert.deepEqual(view.draft.e, { number: 4 });

  // Fällt Claude aus, bleibt der vorbereitete Abschnitt.
  const before = view.blocks.find((b) => b.use === 'recovery');
  await s.sheets.step({ id: sheet.id, revision: sheet.revision, step: 1, answers: { k: { confirmed: true, value: { options: ['a'], remark: 'und die Morgen' } } } });
  await s.sheets.idle();
  const later = s.sheets.get(sheet.id);
  assert.deepEqual(later.blocks.find((b) => b.use === 'recovery'), before);
  assert.equal(later.interview.refining, null);

  // Zurückblättern ändert die Antworten, überarbeitet aber nichts mehr.
  await s.sheets.step({ id: sheet.id, revision: sheet.revision, step: 0, answers: { e: { confirmed: true, value: { number: 5 } } } });
  assert.equal(s.asked.length, 3);
  assert.deepEqual(s.sheets.get(sheet.id).draft, { e: { number: 5 }, k: { options: ['a'] } });

  await send(s, later, { [before.id]: said('Lange Spaziergänge') });
  await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.deepEqual(Object.keys(done.answers).sort(), [before.id, 'e', 'k'].sort(), 'frühere Abschnitte zählen beim Absenden mit');
  const ashesNote = s.note('20-phoenix/aschezeiten/Aschezeit 2026-02.md');
  assert.match(ashesNote, /- Was davon nimmst du mit\? und die Morgen/, 'Freitext landet in den Notizen');
  assert.equal(ashesNote.includes('aber müde'), false, 'beim Zurückblättern ohne Freitext geschickt: weg');
  await assert.rejects(s.sheets.step({ id: sheet.id, revision: sheet.revision, step: 2, answers: {} }), /schon abgeschickt/);
});

test('interview: only the bigger sheets; a day sheet stays one page', async () => {
  const s = setup();
  const plan = await s.sheets.create({ date: DAY, kind: 'plan' });
  assert.equal(plan.interview, null);
  await assert.rejects(s.sheets.step({ id: plan.id, revision: plan.revision, step: 0, answers: {} }), /kein Interview/);
});

// --- Planung von Feuersturm und Flug (Übergang 2026/27) ---

const ERA = '20-phoenix/Ära 1.md';
const FLIGHT_2027 = '20-phoenix/flüge/Flug 2027.md';
const PLANNING = {
  [ERA]: '---\ntype: phönix-ära\n---\n# Ära\n\n## Flüge\n\n| # | Flug | Kurs | Status | Link |\n|---|---|---|---|---|\n| 2 | 2026 | | 🔥 Aktiv | [[Zyklus 2026-H2]] |\n| 3 | 2027 | *offen* | 🔲 Geplant | |\n',
  '20-phoenix/zyklen/Zyklus 2026-H2.md': '---\ntype: phönix-zyklus\nstatus: aktiv\nstart: "2026-06-29"\nende: "2026-12-27"\nära: "[[Ära 1]]"\n---\n# Zyklus\n\n## Reviews & Bilanzen\n',
  '20-phoenix/_archiv/Zyklus 2026-H2/Feuersturm 2026-Q4/Feuersturm 2026-Q4.md': '---\ntype: feuersturm\nstatus: abgeschlossen\nstart: "2026-09-28"\nende: "2026-12-20"\nzyklus: "[[Zyklus 2026-H2]]"\n---\n# Feuersturm\n\n## Ziele (max. 3)\n\n### Ziel 1: Sichtbar\n',
  '20-phoenix/_archiv/Zyklus 2026-H2/Feuersturm 2026-Q4/Feuersturm-Review Feuersturm 2026-Q4.md': '---\ntype: feuersturm-review\ndate: 2026-12-22\nfeuersturm: "[[Feuersturm 2026-Q4]]"\n---\n## Verbesserungen\n\nSport klein halten.\n',
};
const FLIGHT_NOTE = '---\ntype: flug\nstatus: aktiv\nstart: 2027-01-01\nende: 2027-12-31\nära: "[[Ära 1]]"\n---\n# Flug 2027\n\n## Kurs\n\n2027 geht es um Beratung, weil sie trägt.\n\n## Themen je Sturm\n\n| Sturm | Thema | Status |\n|-------|-------|--------|\n| 2027-Q1 | Beratung sichtbar | festgelegt |\n| 2027-Q2 | – | Vermutung |\n\n## Ära-Blick\n';
const PRE_XMAS = new Date('2026-12-23T08:00:00Z');

test('storm plan: own sentence first, the note in the format the week reads, the flight knows it; undo is exact', async () => {
  const s = setup({ now: PRE_XMAS, notes: { ...PLANNING, [FLIGHT_2027]: FLIGHT_NOTE }, claude: [{
    situation: 'Das Quartal beginnt nach den Feiertagen.',
    blocks: [
      { id: 'd', kind: 'choice', use: 'direction', question: 'Wohin?', reason: '', options: [{ id: 'a', text: 'Bis Ende März will ich einen Vortrag halten, weil er sichtbar macht.' }, { id: 'b', text: 'Etwas anderes' }], suggestion: ['a'] },
      { id: 's', kind: 'choice', use: 'start', question: 'Ab wann?', reason: 'Bis 3.1. ist frei.', options: [{ id: 'x', text: 'erfunden' }], suggestion: ['2027-01-04'] },
      { id: 't', kind: 'checks', use: 'travel', question: 'Reisen?', reason: '', options: [{ id: 't1', text: '11.–17.1.: Bruchsal' }, { id: 't2', text: '8.–14.3.: Köln' }], suggestion: ['t1', 't2'] },
      { id: 'f', kind: 'choice', use: 'firstMove', question: 'Erster Zug?', reason: '', options: [{ id: 'm1', text: 'Michael fragen' }, { id: 'm2', text: 'CfP lesen' }], suggestion: ['m1'] },
    ],
  }] });
  const rituals = (await s.sheets.today(null, '2')).rituals;
  const offer = rituals.find((r) => r.kind === 'stormPlan');
  assert.deepEqual([offer.date, offer.title, offer.ok], ['2026-12-20', 'Feuersturm 2027-Q1', true]);
  assert.equal(rituals.some((r) => r.kind === 'flightPlan'), false, 'die Flugplanung wartet auf den Ära-Blick');

  const sheet = await s.sheets.create({ date: '2026-12-23', kind: 'stormPlan' });
  assert.equal(sheet.free, true);
  const byUse = Object.fromEntries(sheet.blocks.map((b) => [b.use, b]));
  assert.deepEqual([byUse.direction.ownFirst, byUse.direction.suggestion], [true, []], 'nichts vorgewählt');
  assert.deepEqual([byUse.firstMove.ownFirst, byUse.firstMove.suggestion], [true, []]);
  assert.equal(byUse.start, undefined, 'der Beginn folgt aus dem Rhythmus');
  assert.equal(byUse.updrafts.kind, 'text', 'Aufwinde schreibt Ruben selbst');
  const input = JSON.parse(s.asked[0].input);
  assert.deepEqual([input.start, input.end, input.starts], ['2027-01-04', '2027-03-28', undefined], 'der erste Sturm beginnt mit dem Flug');
  assert.equal(input.flight.course, '2027 geht es um Beratung, weil sie trägt.');
  assert.match(input.lastReview, /Sport klein halten/);
  assert.equal(input.events[0].title, 'Zahnarzt');
  assert.match(s.asked[0].system, /Formuliere keine Ziele vor/);
  assert.match(s.asked[0].system, /Bleib nicht bei einem Thema hängen/, 'Richtung als Wahl, Rahmen fürs ganze Leben');

  await assert.rejects(send(s, sheet, { f: { confirmed: true, value: { option: 'm1' } } }), /Richtung/);
  await send(s, sheet, {
    d: said('Bis Ende März will ich als Berater einen Vortrag halten, weil er mich sichtbar macht.'),
    s: { confirmed: true, value: { option: '2027-01-04' } },
    [byUse.updrafts.id]: said('- Vortrag gliedern\n* Probe mit Alisa\n3. Einreichen'),
    t: { confirmed: true, value: { options: ['t1'], remark: '- ## 2.–5.2.: Dienst' } },
    [byUse.later.id]: said('Lifeline Hub'),
    [byUse.load.id]: { confirmed: true, value: { option: 'fits' } },
    f: { confirmed: true, value: { option: 'm1' } },
    [byUse.firstTask.id]: { confirmed: true, value: { options: ['task'] } },
  }, 'send-0002');
  await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.deepEqual(done.entries.map((e) => [e.kind, e.state]), [['ritualNote', 'applied'], ['ritualTable', 'applied'], ['ritualTask', 'applied']]);
  const first = s.zunder.all.get(s.store.get(sheet.id).entries[2].after.task);
  assert.deepEqual([first.title, first.due, first.status], ['Michael fragen', '2027-01-04', 'open'], 'fällig zum Beginn des Feuersturms');
  assert.equal(s.asked.length, 1, 'keine Auswertung');
  const path = '20-phoenix/feuerstürme/Feuersturm 2027-Q1.md';
  const note = s.note(path);
  assert.match(note, /^---\ntype: feuersturm\nstatus: aktiv\nzeitraum: "04\.01\.2027 – 28\.03\.2027"\nstart: 2027-01-04\nende: 2027-03-28\nflug: "\[\[Flug 2027\]\]"\nära: "\[\[Ära 1\]\]"\ntags:\n  - phönix-progression\n  - feuersturm\n---\n/);
  assert.match(note, /## Richtung\n\nBis Ende März will ich als Berater einen Vortrag halten, weil er mich sichtbar macht\.\n\n## Woran man es sieht\n\n## Aufwinde\n\n- Vortrag gliedern\n- Probe mit Alisa\n- Einreichen\n\n## Reisewochen\n\n- 11\.–17\.1\.: Bruchsal\n- \\## 2\.–5\.2\.: Dienst\n\n## Außerdem\n\n## Bewusst später\n\n- Lifeline Hub\n\n## Erster Zug\n\nMichael fragen\n\n## Notizen\n\n- Ist das zu viel für zwölf Wochen\? Passt so\n/);
  assert.match(s.note(FLIGHT_2027), /\| 2027-Q1 \| Beratung sichtbar \| 🔥 geplant → \[\[Feuersturm 2027-Q1\]\] \|/);
  const storm = findFeuersturm(s.index, '2027-01-04');
  assert.deepEqual([storm.title, storm.number, storm.feuerFolder, storm.reviewFolder], ['Feuersturm 2027-Q1', 1, '20-phoenix/feuer', '20-phoenix/reviews']);
  assert.equal(findFeuersturm(s.index, '2027-03-22').number, 12);

  // Steht noch zum Nachlesen da, wird aber nicht noch einmal angeboten.
  assert.deepEqual((await s.sheets.today(null, '2')).rituals.filter((r) => r.kind === 'stormPlan').map((r) => r.ok), [false]);
  for (const e of [...done.entries].reverse()) await s.sheets.undo(sheet.id, e.id);
  assert.equal(s.hasNote(path), false);
  assert.equal(first.status, 'dropped', 'die Aufgabe geht mit zurück');
  assert.match(s.note(FLIGHT_2027), /\| 2027-Q1 \| Beratung sichtbar \| festgelegt \|/);
});

test('storm plan: the first move becomes a task only when ticked; the load question always comes, once', async () => {
  const s = setup({ now: PRE_XMAS, notes: { ...PLANNING, [FLIGHT_2027]: FLIGHT_NOTE }, claude: [{
    situation: '',
    blocks: [
      { id: 'd', kind: 'choice', use: 'direction', question: 'Wohin?', reason: '', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }] },
      { id: 'l1', kind: 'choice', use: 'load', question: 'Zu viel für zwölf Wochen?', reason: 'Fünf Aufwinde und drei Reisewochen.', options: [{ id: 'x', text: 'erfunden' }, { id: 'y', text: 'auch' }], suggestion: ['fits'] },
      { id: 'l2', kind: 'choice', use: 'load', question: 'Noch einmal?', reason: '', options: [{ id: 'x', text: 'a' }, { id: 'y', text: 'b' }] },
      { id: 'ft', kind: 'checks', use: 'firstTask', question: 'Anders gefragt', reason: '', options: [{ id: 'z', text: 'erfunden' }], suggestion: ['task'] },
    ],
  }] });
  const sheet = await s.sheets.create({ date: '2026-12-23', kind: 'stormPlan' });
  const load = sheet.blocks.filter((b) => b.use === 'load');
  assert.equal(load.length, 1, 'einmal');
  assert.deepEqual([load[0].reason, load[0].options.map((o) => o.id), load[0].suggestion], ['Fünf Aufwinde und drei Reisewochen.', ['fits', 'less'], []], 'Optionen setzt der Server, nichts vorgewählt');
  const tick = sheet.blocks.find((b) => b.use === 'firstTask');
  assert.deepEqual([tick.question, tick.options.map((o) => o.id), tick.suggestion], ['Soll der erste Zug in Zunder stehen?', ['task'], []]);
  const steps = sheet.interview.steps.map((ids) => ids.map((id) => sheet.blocks.find((b) => b.id === id).use));
  assert.deepEqual(steps.at(-1), ['load', 'firstMove', 'firstTask'], 'erst wenn der Rahmen steht');
  await send(s, sheet, { d: said('Bis Ende März will ich …'), [sheet.blocks.find((b) => b.use === 'firstMove').id]: said('Michael fragen'), ft: { confirmed: true, value: { options: [] } } });
  await s.sheets.idle();
  assert.deepEqual(s.sheets.get(sheet.id).entries.map((e) => e.kind), ['ritualNote', 'ritualTable'], 'nicht angehakt: keine Aufgabe');
  assert.equal([...s.zunder.all.values()].some((t) => t.title === 'Michael fragen'), false);
});

test('storm plan: not while a storm runs or before its review, and never on the day of the review', async () => {
  const s = setup({ now: new Date('2026-12-15T08:00:00Z'), notes: { ...PLANNING, [FLIGHT_2027]: FLIGHT_NOTE, '20-phoenix/_archiv/Zyklus 2026-H2/Feuersturm 2026-Q4/Feuersturm-Review Feuersturm 2026-Q4.md': '' }, claude: [] });
  const kinds = async () => (await s.make().today(null, '2')).rituals.map((r) => r.kind);
  assert.equal((await kinds()).includes('stormPlan'), false, 'läuft noch bis zum 20.12.');
  s.clock.now = new Date('2026-12-21T08:00:00Z');
  assert.equal((await kinds()).includes('stormPlan'), false, 'erst der Rückblick');
  const review = '20-phoenix/reviews/Feuersturm-Review Feuersturm 2026-Q4.md';
  mkdirSync(join(s.root, '20-phoenix/reviews'), { recursive: true });
  writeFileSync(join(s.root, review), '---\ntype: feuersturm-review\ndate: 2026-12-21\nfeuersturm: "[[Feuersturm 2026-Q4]]"\n---\n');
  s.index.refresh(review);
  assert.equal((await kinds()).includes('stormPlan'), false, 'nicht am Tag des Rückblicks');
  s.clock.now = new Date('2026-12-22T08:00:00Z');
  assert.equal((await kinds()).includes('stormPlan'), true);
  // Eine App von vor 2027 kennt die Art nicht und bekommt sie nicht.
  assert.equal((await s.make().today()).rituals.some((r) => r.kind === 'stormPlan'), false);
});

test('storm plan: a sheet prepared before its flight existed is prepared again once the flight is there', async () => {
  const s = setup({ now: PRE_XMAS, notes: { ...PLANNING, [FLIGHT_2027]: FLIGHT_NOTE }, claude: [] });
  const sheet = await s.sheets.create({ date: '2026-12-23', kind: 'stormPlan' });
  const stale = s.store.get(sheet.id);
  s.store.save({ ...stale, ritual: { ...stale.ritual, flight: null } });
  await s.sheets.tick();
  const again = s.store.get(sheet.id);
  assert.deepEqual([again.revision, again.ritual.flight], [2, 'Flug 2027']);
  await s.sheets.tick();
  assert.equal(s.store.get(sheet.id).revision, 2, 'nur einmal');
});

test('flight plan: after the Ära-Blick, a note with course and four storms, the year in the era table', async () => {
  const s = setup({ now: PRE_XMAS, notes: PLANNING, claude: [] });
  const offered = async () => (await s.make().today(null, '2')).rituals.filter((r) => r.kind === 'flightPlan');
  assert.deepEqual(await offered(), []);
  await assert.rejects(s.sheets.create({ date: '2026-12-23', kind: 'flightPlan' }), /steht gerade nicht an/);
  const blick = '20-phoenix/flüge/Ära-Blick 2026.md';
  mkdirSync(join(s.root, '20-phoenix/flüge'), { recursive: true });
  writeFileSync(join(s.root, blick), '---\ntype: ära-blick\njahr: 2026\nzyklus: "[[Zyklus 2026-H2]]"\n---\n## Welchen Kurs nimmt der nächste Flug?\n\nBeratung.\n');
  s.index.refresh(blick);
  assert.deepEqual((await offered()).map((r) => [r.date, r.title, r.ok]), [['2027-01-01', 'Flug 2027', true]]);

  const sheet = await s.sheets.create({ date: '2026-12-23', kind: 'flightPlan' });
  assert.deepEqual(sheet.blocks.map((b) => b.use), ['course', 'q1', 'q2', 'q3', 'q4', 'dates', 'outside', 'load']);
  assert.equal(sheet.blocks.at(-1).question, 'Ist das zu viel für ein Jahr?');
  await assert.rejects(send(s, sheet, { q1: said('Beratung') }), /Kurs/);
  await send(s, sheet, { course: said('2027 geht es um Beratung | Sichtbarkeit, weil sie trägt.'), q1: said('Beratung sichtbar'), q3: said('Umzug?'), dates: said('1.–14.8. Urlaub\nKonferenz im Mai'), outside: said('Software mit Michael'), load: said('Q3 und Q4 zusammen sind zu viel, Umzug fällt weg') }, 'send-0003');
  await s.sheets.idle();
  const done = s.sheets.get(sheet.id);
  assert.deepEqual(done.entries.map((e) => [e.kind, e.state]), [['ritualNote', 'applied'], ['ritualTable', 'applied']]);
  const note = s.note(FLIGHT_2027);
  assert.match(note, /^---\ntype: flug\nstatus: aktiv\nzeitraum: "2027"\nstart: 2027-01-01\nende: 2027-12-31\nära: "\[\[Ära 1\]\]"\n/);
  assert.match(note, /## Kurs\n\n2027 geht es um Beratung \| Sichtbarkeit, weil sie trägt\.\n/);
  assert.match(note, /\| 2027-Q1 \| Beratung sichtbar \| festgelegt \|\n\| 2027-Q2 \| – \| Vermutung \|\n\| 2027-Q3 \| Umzug\? \| Vermutung \|/);
  assert.match(note, /## Feste Termine\n\n- 1\.–14\.8\. Urlaub\n- Konferenz im Mai\n\n## Was draußen bleibt\n\n- Software mit Michael\n\n## Notizen\n\n- Ist das zu viel für ein Jahr\? Q3 und Q4 zusammen sind zu viel, Umzug fällt weg\n\n## Ära-Blick\n$/);
  assert.match(s.note(ERA), /\| 3 \| 2027 \| 2027 geht es um Beratung \/ Sichtbarkeit, weil sie trägt\. \| 🔲 Geplant \| \[\[Flug 2027\]\] \|/);
  assert.deepEqual((await offered()).map((r) => r.ok), [false]);

  // Der nächste Feuersturm zahlt auf diesen Flug ein.
  const plan = (await s.make().today(null, '2')).rituals.find((r) => r.kind === 'stormPlan');
  assert.equal(plan.ok, true);
  for (const e of [...done.entries].reverse()) await s.sheets.undo(sheet.id, e.id);
  assert.equal(s.hasNote(FLIGHT_2027), false);
  assert.match(s.note(ERA), /\| 3 \| 2027 \| \*offen\* \| 🔲 Geplant \| \|/);
});

test('storm review of a planned storm: the flight row is closed, the rest week leaves the flight alone', async () => {
  const storm = '20-phoenix/feuerstürme/Feuersturm 2027-Q1.md';
  const s = setup({ now: new Date('2027-03-29T08:00:00Z'), notes: {
    [ERA]: PLANNING[ERA],
    [FLIGHT_2027]: FLIGHT_NOTE.replace('| Beratung sichtbar | festgelegt |', '| Beratung sichtbar | 🔥 geplant → [[Feuersturm 2027-Q1]] |'),
    [storm]: '---\ntype: feuersturm\nstatus: aktiv\nstart: 2027-01-04\nende: 2027-03-28\nflug: "[[Flug 2027]]"\n---\n# Feuersturm: 2027-Q1\n\n## Richtung\n\nBis Ende März will ich einen Vortrag halten.\n\n## Aufwinde\n\n- Gliedern\n- Proben\n- Einreichen\n\n## 12-Wochen-Review\n\n## Aschezeit danach\n',
  }, claude: [] });
  const review = await s.sheets.create({ date: '2027-03-29', kind: 'stormReview' });
  assert.deepEqual(review.blocks.find((b) => b.use === 'updrafts').options.map((o) => o.text), ['Gliedern', 'Proben', 'Einreichen']);
  await send(s, review, { led: said('Vortrag gehalten'), course: said('Ja') });
  await s.sheets.idle();
  assert.match(s.note('20-phoenix/reviews/Feuersturm-Review Feuersturm 2027-Q1.md'), /## Stimmt der Kurs noch\?\n\nJa/);
  assert.match(s.note(FLIGHT_2027), /\| 2027-Q1 \| Beratung sichtbar \| ✅ abgeschlossen → \[\[Feuersturm 2027-Q1\]\] · \[\[Feuersturm-Review Feuersturm 2027-Q1\\\|Rückblick\]\] \|/);
  const ashes = await s.sheets.create({ date: '2027-03-29', kind: 'ashes' });
  await send(s, ashes, {}, 'send-0004');
  await s.sheets.idle();
  assert.deepEqual(s.sheets.get(ashes.id).entries.map((e) => e.kind), ['ritualNote', 'ritualLink']);
});
