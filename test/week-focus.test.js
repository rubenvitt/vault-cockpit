import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWeekFocusPush, plainFocus, MAX_FOCUS_CHARS } from '../src/cockpit/week-focus.js';
import { createZunderClient } from '../src/capture/zunder.js';

// Mittwoch der KW 52/2026, Ortszeit Berlin.
const WED = new Date('2026-12-23T10:00:00+01:00');

const feuer = ({ zeitraum = '21.12.2026 – 27.12.2026', goal = '**Am Mi 23.12. hältst du den Workshop** mit fertigen Folien.', path = 'phoenix/Feuer W52.md', status = 'aktiv' } = {}) => ({
  path,
  title: 'Feuer W52',
  type: '1-wochen-feuer',
  status,
  frontmatter: { zeitraum },
  content: `# Feuer\n\n## Feuer-Ziel\n\n${goal}\n\n## Erster Zug\n\nLaptop auf.\n`,
});

function fakeIndex(notes) {
  const listeners = new Set();
  return {
    notes,
    notesOfType: (type) => notes.filter((n) => n.type === type),
    getNote: (path) => ({ content: notes.find((n) => n.path === path)?.content ?? null }),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit: () => listeners.forEach((fn) => fn({ full: false, paths: ['phoenix/Feuer W52.md'] })),
    listeners,
  };
}

function fakeZunder({ fail = null } = {}) {
  const calls = [];
  return {
    calls,
    fail,
    async setWeekFocus(args) {
      if (this.fail) throw new Error(this.fail);
      calls.push(args);
      return args.text ? { ...args, updated_at: 'x' } : null;
    },
  };
}

function quietLogger() {
  const warnings = [];
  return { warnings, warn: (m) => warnings.push(m), log: () => {} };
}

function setup({ notes = [feuer()], zunder = fakeZunder(), at = WED, policy = null } = {}) {
  const index = fakeIndex(notes);
  const clock = { now: at };
  let client = zunder;
  const logger = quietLogger();
  const push = createWeekFocusPush({
    index,
    settings: { get: () => ({ tz: 'Europe/Berlin' }) },
    zunder: () => client,
    publicUrl: 'https://laterne.test/',
    policy,
    now: () => clock.now,
    logger,
    debounceMs: 0,
  });
  return { push, index, clock, logger, setClient: (c) => (client = c) };
}

test('plainFocus: Markdown wird schlichter Text, eine Zeile, höchstens 500 Zeichen', () => {
  assert.equal(plainFocus('**Am Mi** hältst du den [[Workshop|Workshop X]] mit *fertigen* Folien.'), 'Am Mi hältst du den Workshop X mit fertigen Folien.');
  assert.equal(plainFocus('Siehe [Plan](https://x.test) und `code`, snake_case_bleibt.'), 'Siehe Plan und code, snake_case_bleibt.');
  assert.equal(plainFocus('  \n '), null);
  assert.equal(plainFocus(null), null);
  const long = plainFocus('x'.repeat(600));
  assert.equal(long.length, MAX_FOCUS_CHARS);
  assert.ok(long.endsWith('…'));
});

test('schiebt den Fokus der laufenden Woche mit Link und nur bei Änderung', async () => {
  const zunder = fakeZunder();
  const { push, index } = setup({ zunder });
  const first = await push.round();
  assert.equal(first.status, 'sent');
  assert.deepEqual(zunder.calls, [
    { week: '2026-W52', text: 'Am Mi 23.12. hältst du den Workshop mit fertigen Folien.', url: 'https://laterne.test/?woche=2026-W52' },
  ]);
  assert.equal((await push.round()).status, 'unchanged');
  assert.equal(zunder.calls.length, 1);

  // In Obsidian geändert: neuer Text geht hinüber.
  index.notes[0] = feuer({ goal: 'Neuer Fokus.' });
  await push.round();
  assert.equal(zunder.calls.at(-1).text, 'Neuer Fokus.');

  // Abschnitt geleert: text null, ohne Link.
  index.notes[0] = feuer({ goal: '' });
  await push.round();
  assert.deepEqual(zunder.calls.at(-1), { week: '2026-W52', text: null });
  assert.equal((await push.round()).status, 'unchanged');
  assert.equal(zunder.calls.length, 3);
});

test('ohne Feuer-Notiz geht text null; ohne Zunder passiert nichts', async () => {
  const zunder = fakeZunder();
  const { push, setClient } = setup({ notes: [], zunder });
  setClient(null);
  assert.equal((await push.round()).status, 'unconfigured');
  assert.equal(zunder.calls.length, 0);
  setClient(zunder);
  await push.round();
  assert.deepEqual(zunder.calls, [{ week: '2026-W52', text: null }]);
});

test('für die laufende Woche zählt ersatzweise die aktive Feuer-Notiz', async () => {
  const zunder = fakeZunder();
  const { push } = setup({ notes: [feuer({ zeitraum: 'irgendwann' })], zunder });
  await push.round();
  assert.equal(zunder.calls[0].week, '2026-W52');
  assert.match(zunder.calls[0].text, /Workshop/);
});

test('Wochenwechsel: die neue Woche geht hinüber, ohne Notiz mit text null', async () => {
  const zunder = fakeZunder();
  const { push, clock } = setup({ notes: [feuer({ status: 'abgeschlossen' })], zunder });
  await push.round();
  // Sonntag 23:59 ist noch KW 52 …
  clock.now = new Date('2026-12-27T23:59:00+01:00');
  assert.equal((await push.round()).status, 'unchanged');
  // … Montag 0:01 schon KW 53.
  clock.now = new Date('2026-12-28T00:01:00+01:00');
  await push.round();
  assert.deepEqual(zunder.calls.at(-1), { week: '2026-W53', text: null });
});

test('ein neuer Zunder-Zugang bekommt den Stand erneut', async () => {
  const a = fakeZunder();
  const b = fakeZunder();
  const { push, setClient } = setup({ zunder: a });
  await push.round();
  setClient(b);
  await push.round();
  assert.equal(a.calls.length, 1);
  assert.equal(b.calls.length, 1);
});

test('Zunder lehnt ab oder ist weg: einmal warnen, später erneut versuchen', async () => {
  const zunder = fakeZunder({ fail: 'Zunder: Unbekanntes Werkzeug set_week_focus' });
  const { push, logger } = setup({ zunder });
  assert.equal((await push.round()).status, 'error');
  assert.equal((await push.round()).status, 'error');
  assert.equal(logger.warnings.length, 1);
  assert.match(logger.warnings[0], /Unbekanntes Werkzeug/);
  zunder.fail = null;
  assert.equal((await push.round()).status, 'sent');
  assert.equal((await push.round()).status, 'unchanged');
  zunder.fail = 'HTTP 502';
  // Unverändert: nichts zu senden, also auch kein Fehler.
  assert.equal((await push.round()).status, 'unchanged');
  assert.equal(logger.warnings.length, 1);
});

test('Feuer-Notiz in einem vertraulichen Ordner geht nicht hinaus', async () => {
  const zunder = fakeZunder();
  const policy = { isExcluded: () => false, sensitivityOf: (p) => (p.startsWith('phoenix/') ? 'privat' : null) };
  const { push } = setup({ zunder, policy });
  await push.round();
  assert.deepEqual(zunder.calls, [{ week: '2026-W52', text: null }]);
});

test('start: gleich eine Runde, dann nach Index-Änderungen; stop meldet ab', async () => {
  const zunder = fakeZunder();
  const { push, index } = setup({ zunder });
  push.start({ intervalMs: 60_000 });
  await push.round();
  assert.equal(zunder.calls.length, 1);
  index.notes[0] = feuer({ goal: 'Aus Obsidian geändert.' });
  index.emit();
  await new Promise((r) => setTimeout(r, 20));
  await push.round();
  assert.equal(zunder.calls.at(-1).text, 'Aus Obsidian geändert.');
  push.stop();
  assert.equal(index.listeners.size, 0);
});

test('Zunder-Client: setWeekFocus ruft set_week_focus über MCP auf', async () => {
  const bodies = [];
  const client = createZunderClient({
    url: 'https://zunder.test',
    token: 't',
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body.params);
      const args = body.params.arguments;
      return Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { week_focus: args.text ? { ...args, url: args.url ?? null, updated_at: 'x' } : null } } });
    },
  });
  const saved = await client.setWeekFocus({ week: '2026-W52', text: 'Fokus', url: 'https://laterne.test/?woche=2026-W52' });
  assert.equal(saved.text, 'Fokus');
  assert.deepEqual(bodies[0], { name: 'set_week_focus', arguments: { week: '2026-W52', text: 'Fokus', url: 'https://laterne.test/?woche=2026-W52' } });
  assert.equal(await client.setWeekFocus({ week: '2026-W52', text: null }), null);
  assert.deepEqual(bodies[1].arguments, { week: '2026-W52', text: null });

  const old = createZunderClient({
    url: 'https://zunder.test',
    token: 't',
    fetch: async () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Unbekanntes Werkzeug „set_week_focus“' } }),
  });
  await assert.rejects(old.setWeekFocus({ week: '2026-W52', text: 'x' }), /Unbekanntes Werkzeug/);
});
