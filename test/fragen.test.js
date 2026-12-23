import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeBlocks, renderBlocks, blocksText, normalizeWeb, SCHEMA } from '../src/fragen/ui.js';
import { createSkills } from '../src/fragen/skills.js';
import { createVaultChat } from '../src/fragen/chat.js';
import { readingRoutes } from '../src/lesen/http.js';
import { readingNav } from '../src/lesen/pages.js';
import { searchNav } from '../src/web/layout.js';
import { createReadingStore } from '../src/lesen/store.js';

const quiet = { info() {}, warn() {}, error() {} };

function withDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-fragen-'));
  return Promise.resolve(run(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const NOTES = { 'projekte/Hund.md': 'Hund', 'daily/2026-10-20.md': '2026-10-20' };
const visible = (p) => (NOTES[p] ? { path: p, title: NOTES[p] } : null);
const ctx = { links: null, visible, write: { csrf: 'c', back: '/fragen' }, thread: 't1', turn: 1 };

test('Fragen: Bausteine in feste Form, Unbekanntes und Unvollständiges fällt weg', () => {
  const blocks = normalizeBlocks([
    { type: 'text', markdown: '  Hallo  ' },
    { type: 'script', code: 'alert(1)' },
    { type: 'notes', items: [{ path: '/projekte/Hund', why: 'passt' }, { path: '../geheim', why: 'x' }, { why: 'ohne Pfad' }] },
    { type: 'table', columns: ['A', 'B'], rows: [['1', '2', '3'], ['nur eins']] },
    { type: 'chart', title: 'C', bars: [{ label: 'a', value: 2 }, { label: 'b', value: 'viel' }] },
    { type: 'callout', tone: 'panik', text: 'x' },
    { type: 'stats', items: [] },
    { type: 'proposal', action: 'append', path: 'projekte/Hund', text: '- neu', why: 'w' },
    { type: 'proposal', action: 'replace', path: 'projekte/Hund.md', old_text: 'a', new_text: 'a' },
    { type: 'proposal', action: 'create', folder: '10-projekte/', name: 'Plan.md', text: 'Inhalt' },
    { type: 'proposal', action: 'create', folder: '../raus', name: 'Plan', text: 'Inhalt' },
    { type: 'proposal', action: 'frontmatter', path: 'projekte/Hund.md', set: [{ key: 'status', value: 'aktiv' }, { key: 'böse key', value: 'x' }] },
    { type: 'proposal', action: 'delete', path: 'projekte/Hund.md' },
  ]);
  assert.deepEqual(blocks.map((b) => b.type + (b.action ? `:${b.action}` : '')), ['text', 'notes', 'table', 'chart', 'callout', 'proposal:append', 'proposal:create', 'proposal:frontmatter']);
  assert.equal(blocks[0].markdown, 'Hallo');
  assert.deepEqual(blocks[1].items.map((i) => i.path), ['projekte/Hund.md']);
  assert.deepEqual(blocks[2].rows, [['1', '2'], ['nur eins', '']]);
  assert.deepEqual(blocks[3].bars, [{ label: 'a', value: 2 }]);
  assert.equal(blocks[4].tone, 'hinweis');
  assert.equal(blocks[5].path, 'projekte/Hund.md');
  assert.deepEqual([blocks[6].folder, blocks[6].name], ['10-projekte', 'Plan']);
  assert.deepEqual(blocks[7].set, [{ key: 'status', value: 'aktiv' }]);
  assert.deepEqual(normalizeWeb([{ title: 'A', url: 'https://a.test/x' }, { url: 'javascript:alert(1)' }]), [{ title: 'A', url: 'https://a.test/x' }]);
  assert.ok(SCHEMA.properties.blocks.items.anyOf.length >= 10);
  assert.ok(!JSON.stringify(SCHEMA).includes('"const"'), 'enum statt const');
});

test('Fragen: Bausteine als HTML, alles maskiert, keine Inline-Stile, Knöpfe nur zum Schreiben', () => {
  const blocks = normalizeBlocks([
    { type: 'text', markdown: 'Siehe <img src=x onerror=alert(1)> und **fett**' },
    { type: 'notes', items: [{ path: 'projekte/Hund.md', why: 'passt' }, { path: 'fehlt/da.md', why: '<b>' }] },
    { type: 'table', columns: ['<i>A</i>'], rows: [['<script>']] },
    { type: 'checklist', items: [{ text: 'Eins' }, { text: 'Zwei', path: 'projekte/Hund.md' }] },
    { type: 'timeline', items: [{ date: '2026-10-20', title: 'Vier von fünf', path: 'daily/2026-10-20.md' }] },
    { type: 'stats', items: [{ label: 'Quote', value: '80 %' }] },
    { type: 'chart', title: 'Q', unit: 'von 5', bars: [{ label: 'Sep', value: 2 }, { label: 'Okt', value: 4 }] },
    { type: 'quote', text: 'Nie strafen', path: 'projekte/Hund.md' },
    { type: 'callout', tone: 'warnung', text: 'Reh!' },
    { type: 'proposal', action: 'replace', path: 'projekte/Hund.md', old_text: 'alt', new_text: '<neu>', why: 'besser' },
  ]);
  const html = renderBlocks(blocks, ctx);
  assert.doesNotMatch(html, /<img|<script>|<i>A/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<strong>fett<\/strong>/);
  assert.match(html, /<a href="\/notiz\?pfad=projekte%2FHund\.md">Hund<\/a>/);
  assert.match(html, /<span class="fragen-fehlt"[^>]*>da<\/span>/, 'unbekannte Notiz bleibt Text');
  assert.doesNotMatch(html, /style=/, 'CSP erlaubt keine Inline-Stile');
  assert.match(html, /<rect width="50"/);
  assert.match(html, /<rect width="100"/);
  assert.match(html, /action="\/aktion\/fragen\/aufgaben"[\s\S]*name="block" value="3"/);
  assert.match(html, /action="\/aktion\/fragen\/uebernehmen"[\s\S]*name="block" value="9"/);
  assert.match(html, /class="fragen-minus">alt<\/pre><pre class="fragen-plus">&lt;neu&gt;/);
  assert.doesNotMatch(renderBlocks(blocks, { ...ctx, write: null }), /<form/, 'ohne Schreibrecht keine Knöpfe');
  blocks[9].applied = { path: 'projekte/Hund.md' };
  assert.match(renderBlocks(blocks, ctx), /Übernommen: <a/);

  const md = blocksText(blocks);
  assert.match(md, /- \[\[projekte\/Hund\]\]: passt/);
  assert.match(md, /\| &lt;i&gt;A&lt;\/i&gt; \||\| <i>A<\/i> \|/);
  assert.match(md, /- \[ \] Zwei \(\[\[projekte\/Hund\]\]\)/);
  assert.match(md, /> \[!warning\]\n> Reh!/);
  assert.doesNotMatch(md, /besser/, 'Vorschläge gehören nicht in die Antwort');
});

/** Falscher Claude und falscher Vault-Zugang; `answers` der Reihe nach. */
function setup(dir, { answers = [], options = {} } = {}) {
  const calls = { writes: [], inbox: [], tasks: [], edits: [], opened: 0 };
  let k = 0;
  const writer = {
    available: () => true,
    write: async (job) => {
      calls.writes.push(job);
      const a = answers[k++] ?? { title: 'Rückruf', blocks: [{ type: 'text', markdown: 'Antwort' }], followups: ['Und dann?'] };
      if (a instanceof Error) throw a;
      return a;
    },
  };
  const research = {
    open: async ({ inbox }) => {
      calls.opened += 1;
      calls.inboxTool = typeof inbox === 'function';
      return { mcp: { name: 'vault', config: {} }, read: () => ['projekte/Hund.md', 'privat/x.md'], created: () => [{ path: 'inbox/Plan.md', title: 'Plan' }], close: async () => {} };
    },
  };
  const editor = {
    append: (a) => calls.edits.push(['append', a]),
    replace: (a) => {
      if (a.oldText === 'fehlt') throw new Error('old_text kommt in der Notiz nicht vor');
      calls.edits.push(['replace', a]);
    },
    setFrontmatter: (a) => calls.edits.push(['frontmatter', a]),
    create: (a) => {
      calls.edits.push(['create', a]);
      return { path: `${a.folder}/${a.name}` };
    },
  };
  const chat = createVaultChat({
    dir,
    writer,
    research,
    inbox: async (n) => {
      calls.inbox.push(n);
      return { path: `inbox/${n.title}.md` };
    },
    task: async (t) => {
      if (t.includes('Fehler')) throw new Error('Zunder weg');
      calls.tasks.push(t);
    },
    editor,
    canCreate: (folder) => {
      if (folder.startsWith('privat')) throw new Error(`„${folder}“ ist vertraulich`);
    },
    tz: 'Europe/Berlin',
    now: () => new Date('2026-10-25T10:00:00Z'),
    logger: quiet,
    ...options,
  });
  return { chat, calls };
}

test('Fragen: Frage, Antwort mit Quellen und angelegter Notiz, Nachfrage mit Verlauf', () =>
  withDir(async (dir) => {
    const { chat, calls } = setup(dir, {
      answers: [
        { title: 'Brunos Rückruf', blocks: [{ type: 'text', markdown: 'Vier von fünf.' }, { type: 'bogus' }], followups: ['Wie geht es weiter?', ''], web: [{ title: 'W', url: 'https://w.test' }] },
        { title: 'egal', blocks: [{ type: 'text', markdown: 'Weiter so.' }], followups: [] },
      ],
    });
    const r = chat.ask({ question: '  Wie läuft der Rückruf?  ' });
    assert.equal(r.turn, 1);
    await r.done;
    const t = chat.get(r.thread.id);
    assert.equal(t.title, 'Brunos Rückruf');
    const a = t.turns[1];
    assert.equal(a.status, 'fertig');
    assert.deepEqual(a.blocks, [{ type: 'text', markdown: 'Vier von fünf.' }]);
    assert.deepEqual(a.followups, ['Wie geht es weiter?']);
    assert.deepEqual(a.web, [], 'ohne Internet keine Webquellen');
    assert.deepEqual(a.created, [{ path: 'inbox/Plan.md', title: 'Plan' }]);
    assert.deepEqual(a.read, ['projekte/Hund.md', 'privat/x.md']);
    const job = calls.writes[0];
    assert.deepEqual(job.tools, []);
    assert.equal(calls.inboxTool, true, 'Inbox-Werkzeug ist dabei');
    assert.match(job.prompt, /Kein Internet/);
    assert.match(job.system, /vault_inbox_note/);
    assert.match(job.system, /proposal/);
    assert.match(job.input, /Heute ist 2026-10-25/);
    assert.match(job.input, /Seine Frage jetzt:\nWie läuft der Rückruf\?$/);
    assert.ok(existsSync(join(dir, `${t.id}.json`)));

    const f = chat.ask({ id: t.id, question: 'Und mit Internet?', web: true });
    assert.equal(f.turn, 3);
    await f.done;
    const second = calls.writes[1];
    assert.deepEqual(second.tools, ['WebSearch', 'WebFetch']);
    assert.match(second.input, /Bisher im Gespräch:\n\n<frage>\nWie läuft der Rückruf\?\n<\/frage>\n<antwort>\nVier von fünf\.\n<\/antwort>/);
    assert.equal(chat.get(t.id).title, 'Brunos Rückruf', 'Titel bleibt nach der ersten Antwort');
    assert.equal(chat.list().length, 1);

    // Nach einem Neustart: dieselben Gespräche.
    assert.equal(setup(dir).chat.get(t.id).turns.length, 4);
  }));

test('Fragen: Eingaben, Fehler, erneut fragen, nicht doppelt fragen, Neustart', () =>
  withDir(async (dir) => {
    const { chat } = setup(dir, { answers: [new Error('Usage limit reached'), { title: 'T', blocks: [] }] });
    assert.throws(() => chat.ask({ question: '   ' }), /Frage eingeben/);
    assert.throws(() => chat.ask({ question: 'x'.repeat(60_001) }), /höchstens 60000/);
    assert.throws(() => chat.ask({ id: '00000000-0000-0000-0000-000000000000', question: 'x' }), (e) => e.status === 404);
    const r = chat.ask({ question: 'Eins' });
    assert.throws(() => chat.ask({ id: r.thread.id, question: 'Zwei' }), /noch eine Frage/);
    await r.done;
    assert.match(chat.get(r.thread.id).turns[1].error, /Usage limit/);
    const again = chat.retry(r.thread.id, 1);
    await again.done;
    assert.match(chat.get(r.thread.id).turns[1].error, /keine Antwort/, 'leere Antwort ist ein Fehler');

    const off = setup(dir, { options: { writer: { available: () => false } } }).chat;
    assert.throws(() => off.ask({ question: 'x' }), (e) => e.status === 409 && /CLAUDE_CODE_OAUTH_TOKEN/.test(e.message));

    const id = '11111111-1111-1111-1111-111111111111';
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, title: 'Alt', created_at: 'x', updated_at: 'x', turns: [{ role: 'du', text: 'q' }, { role: 'claude', status: 'denkt' }] }));
    assert.match(setup(dir).chat.get(id).turns[1].error, /Neustart/);
  }));

test('Fragen: Vorschläge übernehmen oder verwerfen, Antwort als Notiz, Checkliste als Aufgaben', () =>
  withDir(async (dir) => {
    const { chat, calls } = setup(dir, {
      answers: [
        {
          title: 'T',
          blocks: [
            { type: 'proposal', action: 'append', path: 'projekte/Hund.md', heading: 'Log', text: '- neu', why: 'w' },
            { type: 'proposal', action: 'replace', path: 'projekte/Hund.md', old_text: 'fehlt', new_text: 'x', why: 'w' },
            { type: 'proposal', action: 'frontmatter', path: 'projekte/Hund.md', set: [{ key: 'status', value: 'aktiv' }, { key: 'alt', value: '' }], why: 'w' },
            { type: 'proposal', action: 'create', folder: 'privat', name: 'Geheim', text: 'x', why: 'w' },
            { type: 'proposal', action: 'create', folder: '10-projekte', name: 'Plan', text: '# Plan', why: 'w' },
            { type: 'checklist', items: [{ text: 'Reh üben' }, { text: 'Fehler hier' }, { text: '!Leine' }] },
          ],
        },
      ],
    });
    const r = chat.ask({ question: 'Was tun?' });
    await r.done;
    const id = r.thread.id;
    await chat.apply(id, 1, 0);
    assert.deepEqual(calls.edits[0], ['append', { path: 'projekte/Hund.md', text: '- neu', heading: 'Log' }]);
    await assert.rejects(chat.apply(id, 1, 0), /Schon übernommen/);
    await assert.rejects(chat.apply(id, 1, 1), (e) => e.status === 409 && /kommt in der Notiz nicht vor/.test(e.message));
    await chat.apply(id, 1, 2);
    assert.deepEqual(calls.edits[1], ['frontmatter', { path: 'projekte/Hund.md', set: { status: 'aktiv', alt: null } }]);
    await assert.rejects(chat.apply(id, 1, 3), /vertraulich/);
    const made = await chat.apply(id, 1, 4);
    assert.equal(made.path, '10-projekte/Plan.md');
    assert.deepEqual(calls.edits[2], ['create', { folder: '10-projekte', name: 'Plan.md', content: '# Plan\n' }]);
    await assert.rejects(chat.apply(id, 1, 5), /Vorschlag gibt es nicht/);
    chat.dismiss(id, 1, 1);
    assert.equal(chat.get(id).turns[1].blocks[1].dismissed, true);

    const note = await chat.saveAsNote(id, 1);
    assert.equal(note.path, 'inbox/Frage – Was tun?.md');
    assert.match(calls.inbox[0].text, /^> Was tun\?\n\n/);
    assert.match(calls.inbox[0].text, /- \[ \] Reh üben/);
    assert.match(calls.inbox[0].text, /## Quellen\n\n- \[\[projekte\/Hund\]\]/);
    await assert.rejects(chat.saveAsNote(id, 1), /Schon/);

    await assert.rejects(chat.tasksFrom(id, 1, 5), /Zunder weg/);
    assert.deepEqual(calls.tasks, ['!Reh üben']);
    assert.equal(chat.get(id).turns[1].tasks[5], '1 von 3 als Aufgaben in Zunder');
    chat.get(id).turns[1].blocks[5].items[1].text = 'Geht jetzt';
    const again = await chat.tasksFrom(id, 1, 5);
    assert.deepEqual(again, { made: 2, total: 3 });
    assert.deepEqual(calls.tasks, ['!Reh üben', '!Geht jetzt', '!Leine'], 'nichts doppelt, kein doppeltes !');

    chat.remove(id);
    assert.equal(chat.get(id), null);
    assert.ok(!existsSync(join(dir, `${id}.json`)));
  }));

test('Fragen: Seiten, Aktionen und Unternavigation', () =>
  withDir(async (dir) => {
    const { chat } = setup(dir, { answers: [{ title: 'Rückruf', blocks: [{ type: 'notes', items: [{ path: 'projekte/Hund.md', why: 'passt' }] }], followups: ['Wie weiter?'] }] });
    const routes = readingRoutes({ store: createReadingStore({ path: ':memory:' }), fragen: { chat, index: { resolveLink: (t) => (NOTES[`${t}.md`] ? `${t}.md` : null) }, visible }, logger: quiet });
    const c = (path) => ({ url: new URL(`https://vault.test${path}`), user: 'ruben', tz: 'Europe/Berlin', write: { csrf: 'c', back: path }, flash: null, nav: routes.nav });
    const start = (await routes.pages['/fragen'](c('/fragen'))).html;
    assert.match(start, /<form method="post" action="\/aktion\/fragen\/frage"/);
    assert.match(start, /name="internet" value="1">/);
    // Fragen steht unter „Suche“, neben Vault und Wissen.
    assert.match(start, /<a href="\/graph" class="nav-link" aria-current="page">/);
    assert.match(start, /<nav class="subnav tabs" aria-label="Suche"><a href="\/graph" class="subnav-link">Vault<\/a><a href="\/wissen" class="subnav-link">Wissen<\/a><a href="\/fragen" class="subnav-link" aria-current="page">Fragen<\/a><\/nav>/);
    assert.match(start, /fragen\.js/);
    assert.doesNotMatch(readingNav('weiter', routes.nav), /Fragen|Wissen/, 'nicht mehr unter Lesen');
    assert.doesNotMatch(searchNav('wissen'), /Fragen/, 'ohne Fragen kein Eintrag');

    const r = await routes.actions['/aktion/fragen/frage'](new URLSearchParams({ frage: 'Wie läuft es?' }), {});
    assert.match(r.redirect, /^\/fragen\?id=[0-9a-f-]{36}#antwort-1$/);
    const id = r.id;
    await new Promise((res) => setTimeout(res, 20));
    const stand = JSON.parse((await routes.pages['/fragen/stand'](c(`/fragen/stand?id=${id}`))).body);
    assert.equal(stand.busy, false);

    const page = (await routes.pages['/fragen'](c(`/fragen?id=${id}`))).html;
    assert.match(page, /<div class="fragen-frage"><p>Wie läuft es\?<\/p>/);
    assert.match(page, /<a href="\/notiz\?pfad=projekte%2FHund\.md">Hund<\/a>/);
    assert.match(page, /Neu in der Inbox: Plan/, 'unsichtbare angelegte Notiz nur als Name');
    assert.match(page, /1 Notiz gelesen/, 'vertrauliche gelesene Notiz fehlt in den Quellen');
    assert.match(page, /name="frage" value="Wie weiter\?"[\s\S]*class="chip">Wie weiter\?/);
    assert.match(page, /Als Notiz speichern/);
    assert.match(page, /Nachfragen/);

    const api = JSON.parse((await routes.pages['/api/fragen'](c(`/api/fragen?id=${id}`))).body);
    assert.deepEqual(api.thread.turns[1].read, [{ path: 'projekte/Hund.md', title: 'Hund' }]);
    assert.equal(JSON.parse((await routes.pages['/api/fragen'](c('/api/fragen'))).body).threads.length, 1);

    await assert.rejects(routes.actions['/aktion/fragen/uebernehmen'](new URLSearchParams({ id, turn: '1', block: '0' }), {}), /Vorschlag gibt es nicht/);
    const gone = await routes.actions['/aktion/fragen/loeschen'](new URLSearchParams({ id }), {});
    assert.equal(gone.redirect, '/fragen');
    assert.deepEqual(await routes.pages['/fragen'](c(`/fragen?id=${id}`)), { redirect: '/fragen' });
  }));

test('Fragen: Während Claude antwortet, Fortschritt mit gelesenen Notizen', () =>
  withDir(async (dir) => {
    let release;
    const gate = new Promise((res) => (release = res));
    const writer = { available: () => true, write: async () => (await gate, { title: 'T', blocks: [{ type: 'text', markdown: 'Fertig' }] }) };
    const research = { open: async () => ({ mcp: {}, read: () => ['projekte/Hund.md', 'daily/2026-10-20.md'], created: () => [], close: async () => {} }) };
    const chat = createVaultChat({ dir, writer, research, logger: quiet });
    const routes = readingRoutes({ store: createReadingStore({ path: ':memory:' }), fragen: { chat, index: { resolveLink: () => null }, visible }, logger: quiet });
    const c = (path) => ({ url: new URL(`https://vault.test${path}`), user: 'ruben', tz: 'Europe/Berlin', write: { csrf: 'c', back: path }, flash: null });
    const r = chat.ask({ question: 'Langsam?', web: true });
    await new Promise((res) => setTimeout(res, 10));
    const page = (await routes.pages['/fragen'](c(`/fragen?id=${r.thread.id}`))).html;
    assert.match(page, /data-busy="[0-9a-f-]{36}"/);
    assert.match(page, /Claude sucht im Vault und im Internet · 2 Notizen gelesen/);
    assert.doesNotMatch(page, /name="frage"/, 'keine Nachfrage, solange Claude antwortet');
    const stand = JSON.parse((await routes.pages['/fragen/stand'](c(`/fragen/stand?id=${r.thread.id}`))).body);
    assert.equal(stand.busy, true);
    assert.throws(() => chat.remove(r.thread.id), /antwortet gerade/);
    release();
    await r.done;
    assert.equal(JSON.parse((await routes.pages['/fragen/stand'](c(`/fragen/stand?id=${r.thread.id}`))).body).busy, false);
  }));

test('Fragen: Worklog zeigt grob, was Claude tut, live und danach eingeklappt', () =>
  withDir(async (dir) => {
    let release;
    const gate = new Promise((res) => (release = res));
    const writer = {
      available: () => true,
      write: async ({ onTool }) => {
        onTool('mcp__vault__vault_search', { query: 'Schlaf' });
        onTool('mcp__vault__vault_read', { path: 'projekte/Hund.md' });
        onTool('mcp__vault__vault_read', { path: 'daily/2026-10-20.md' });
        await gate;
        onTool('StructuredOutput', {});
        return { title: 'T', blocks: [{ type: 'text', markdown: 'Fertig' }] };
      },
    };
    const research = { open: async () => ({ mcp: {}, read: () => ['projekte/Hund.md'], created: () => [], close: async () => {} }) };
    const chat = createVaultChat({ dir, writer, research, logger: quiet });
    const routes = readingRoutes({ store: createReadingStore({ path: ':memory:' }), fragen: { chat, index: { resolveLink: () => null }, visible }, logger: quiet });
    const c = (path) => ({ url: new URL(`https://vault.test${path}`), user: 'ruben', tz: 'Europe/Berlin', write: { csrf: 'c', back: path }, flash: null });
    const r = chat.ask({ question: 'Schlaf?' });
    await new Promise((res) => setTimeout(res, 10));
    const stand = JSON.parse((await routes.pages['/fragen/stand'](c(`/fragen/stand?id=${r.thread.id}`))).body);
    assert.match(stand.html, /<span data-label>Liest „Hund“ und „2026-10-20“ · 1 Notiz gelesen<\/span>/, 'Statuszeile nennt, was Claude gerade tut');
    assert.match(stand.html, /<details class="worklog" data-worklog><summary>Worklog <span class="meta">· 3 Schritte<\/span>/);
    assert.match(stand.html, /Claude bekommt die Frage, nur Vault[\s\S]*Sucht im Vault nach „Schlaf“[\s\S]*<li aria-current="step">/);
    release();
    await r.done;
    const page = (await routes.pages['/fragen'](c(`/fragen?id=${r.thread.id}`))).html;
    assert.match(page, /<details class="worklog" data-worklog>[\s\S]*Schreibt das Ergebnis zusammen[\s\S]*Antwort fertig: 1 Baustein, 1 Notiz gelesen/);
    assert.doesNotMatch(page, /<details class="worklog" data-worklog open/, 'eingeklappt');
    const api = JSON.parse((await routes.pages['/api/fragen'](c(`/api/fragen?id=${r.thread.id}`))).body);
    assert.deepEqual(api.thread.turns[1].worklog.map((w) => w.text), ['Claude bekommt die Frage, nur Vault', 'Sucht im Vault nach „Schlaf“', 'Liest „Hund“ und „2026-10-20“', 'Schreibt das Ergebnis zusammen', 'Antwort fertig: 1 Baustein, 1 Notiz gelesen']);
  }));

const MANY = Array.from({ length: 90 }, (_, i) => `quelle-${i}`);

/** Erfundener Vault mit zwei Wiki-Skills und einem übrigen. */
function skillVault(dir) {
  const put = (name, text) => {
    mkdirSync(join(dir, '_System/claude-skills', name), { recursive: true });
    if (text) writeFileSync(join(dir, '_System/claude-skills', name, 'SKILL.md'), text);
  };
  put('wiki-query', '---\ntype: skill\n---\n\n# Nachschlagen — Antworten mit Beleg\n\nREGEL-NACHSCHLAGEN');
  put('wiki-crystallize', '# Kristallisieren — Arbeit wird Wissen\n\nREGEL-KRISTALL');
  put('post', '---\ndescription: Räumt die Mails auf\n---\n\n# Post\n\nLies die Mails mit fastmail.\n\n```bash\nls\n```');
  put('wiki', '---\ndescription: Verteiler\n---\n\n# Mycel — Verteiler\n\nREGEL-VERTEILER');
  put('_shared');
  return createSkills({ vaultPath: dir });
}

test('Skills: Katalog aus dem Vault mit Titel und Beschreibung; kein Weg hinaus', () =>
  withDir((dir) => {
    const skills = skillVault(dir);
    assert.deepEqual(skills.list().map((s) => [s.name, s.title, s.description]), [
      ['wiki-crystallize', 'Kristallisieren', ''],
      ['wiki', 'Mycel', 'Verteiler'],
      ['wiki-query', 'Nachschlagen', ''],
      ['post', 'Post', 'Räumt die Mails auf'],
    ]);
    for (const bad of ['../wiki-query', 'wiki-query/..', '_shared', '', null, 'fehlt']) assert.equal(skills.get(bad), null);
    assert.deepEqual(createSkills({ vaultPath: join(dir, 'nichts') }).list(), []);
  }));

test('Skills: Fragen nimmt den Verteiler, ein gewählter Skill bekommt das ganze Gespräch und bleibt bei Nachfragen', () =>
  withDir(async (dir) => {
    const skills = skillVault(join(dir, 'vault'));
    const proposal = (name) => ({ type: 'proposal', action: 'create', folder: 'wiki', name, text: `# ${name}`, why: 'neu' });
    const plain = { title: 'T', blocks: [{ type: 'text', markdown: 'ok' }], followups: [] };
    const { chat, calls } = setup(join(dir, 'fragen'), {
      options: { skills },
      answers: [...Array(8).fill(plain), { title: 'K', blocks: [proposal('A'), proposal('B')] }, { title: 'K', blocks: [proposal('A2')] }],
    });
    const first = chat.ask({ question: 'Frage 1' });
    await first.done;
    const id = first.thread.id;
    assert.match(calls.writes[0].system, /REGEL-VERTEILER[\s\S]*- post: Räumt die Mails auf\n/);
    assert.doesNotMatch(calls.writes[0].system, /^- wiki:/m, 'der Verteiler nennt sich nicht selbst');
    assert.equal(calls.inboxTool, false);
    for (let i = 2; i <= 8; i += 1) await chat.ask({ id, question: `Frage ${i}` }).done;
    assert.match(calls.writes[7].input, /Frage 1\n/);
    assert.equal(chat.canCrystallize(chat.get(id)), true);

    await chat.ask({ id, question: '', skill: 'wiki-crystallize' }).done;
    assert.match(calls.writes[8].system, /REGEL-KRISTALL/);
    assert.equal(calls.inboxTool, false, 'ein gewählter Skill schreibt nur über Vorschläge');
    assert.doesNotMatch(calls.writes[8].system, /REGEL-VERTEILER|- post:/);
    assert.match(calls.writes[8].input, /Frage 1\n[\s\S]*Kristallisiere dieses Gespräch\.$/);
    assert.equal(chat.canCrystallize(chat.get(id)), false);

    await chat.ask({ id, question: 'B weglassen' }).done;
    assert.match(calls.writes[9].system, /REGEL-KRISTALL/, 'Nachfrage bleibt beim Skill');
    assert.match(calls.writes[9].input, /<vorschlag art="create" ziel="wiki\/B\.md" stand="offen">/);
    assert.ok(chat.get(id).turns[17].blocks.every((b) => b.dismissed), 'neue Fassung ersetzt die offenen Vorschläge');

    assert.throws(() => chat.ask({ question: 'x', skill: 'fehlt' }), (e) => e.status === 404);
    assert.throws(() => chat.ask({ question: '' }), /Frage eingeben/);
  }));

test('Skills: „/name“ am Anfang nimmt den Skill direkt; ohne Verteiler geht es mit wiki-query weiter', () =>
  withDir(async (dir) => {
    const skills = skillVault(join(dir, 'vault'));
    const { chat, calls } = setup(join(dir, 'fragen'), { options: { skills } });
    const a = chat.ask({ question: '/Post nur von heute\nbitte' });
    await a.done;
    assert.deepEqual([a.thread.turns[0].skill.name, a.thread.turns[0].text], ['post', 'nur von heute\nbitte']);
    const b = chat.ask({ question: '/post' });
    await b.done;
    assert.equal(b.thread.turns[0].text, 'Post starten.');
    assert.throws(() => chat.ask({ question: '/fehlt x' }), /„fehlt“ gibt es im Vault nicht/);
    const c = chat.ask({ question: '/etc/hosts erklären' });
    await c.done;
    assert.equal(c.thread.turns[0].skill.name, 'wiki', 'ein Pfad ist kein Skill');

    rmSync(join(dir, 'vault/_System/claude-skills/wiki'), { recursive: true });
    const d = chat.ask({ question: 'x' });
    await d.done;
    assert.equal(d.thread.turns[0].skill, null);
    assert.match(calls.writes.at(-1).system, /REGEL-NACHSCHLAGEN/);
  }));

test('Skills: mehrere Vorschläge zusammen übernehmen, ein Fehler hält die übrigen nicht auf; Listen im Frontmatter', () =>
  withDir(async (dir) => {
    const { chat, calls } = setup(join(dir, 'fragen'), {
      options: { skills: skillVault(join(dir, 'vault')) },
      answers: [{
        title: 'T',
        blocks: [
          { type: 'proposal', action: 'frontmatter', path: 'projekte/Hund.md', set: [{ key: 'sources', value: '', values: MANY }], why: 'w' },
          { type: 'proposal', action: 'replace', path: 'projekte/Hund.md', old_text: 'fehlt', new_text: 'x', why: 'w' },
          { type: 'proposal', action: 'append', path: 'projekte/Hund.md', text: '- neu', why: 'w' },
          { type: 'proposal', action: 'append', path: 'projekte/Hund.md', text: '- nicht angehakt', why: 'w' },
        ],
      }],
    });
    const routes = readingRoutes({ store: createReadingStore({ path: ':memory:' }), fragen: { chat, index: { resolveLink: () => null }, visible }, logger: quiet });
    const c = (path) => ({ url: new URL(`https://vault.test${path}`), user: 'ruben', tz: 'Europe/Berlin', write: { csrf: 'c', back: path }, flash: null, nav: routes.nav });
    const start = (await routes.pages['/fragen'](c('/fragen'))).html;
    assert.doesNotMatch(start, /<h2>Skills|Post/);
    assert.equal(start.match(/<textarea/g).length, 1);

    const { id } = await routes.actions['/aktion/fragen/frage'](new URLSearchParams({ frage: '', skill: 'wiki-crystallize' }), {});
    await new Promise((res) => setTimeout(res, 20));
    const page = (await routes.pages['/fragen'](c(`/fragen?id=${id}`))).html;
    assert.equal(page.match(/name="bloecke"/g).length, 4);
    assert.match(page, /Angehakte übernehmen/);

    const form = new URLSearchParams({ id, turn: '1' });
    for (const b of ['0', '1', '2']) form.append('bloecke', b);
    assert.equal((await routes.actions['/aktion/fragen/uebernehmen'](form, {})).message, '2 von 3 übernommen');
    assert.deepEqual(calls.edits[0], ['frontmatter', { path: 'projekte/Hund.md', set: { sources: MANY } }]);
    assert.equal(calls.edits.length, 2, 'nicht Angehaktes bleibt draußen');
    const { thread } = JSON.parse((await routes.pages['/api/fragen'](c(`/api/fragen?id=${id}`))).body);
    assert.equal(thread.turns[1].open, 2);
    assert.match(thread.turns[1].blocks[1].error, /kommt in der Notiz nicht vor/);
    assert.deepEqual(thread.turns[0].skill, { name: 'wiki-crystallize', title: 'Kristallisieren' });
    // Komma-Liste, wie die App sie schickt.
    assert.equal((await routes.actions['/aktion/fragen/uebernehmen'](new URLSearchParams({ id, turn: '1', bloecke: '1,3' }), {})).message, '1 von 2 übernommen');
    await assert.rejects(routes.actions['/aktion/fragen/uebernehmen'](new URLSearchParams({ id, turn: '1', bloecke: '3' }), {}), /Kein offener Vorschlag/);
    const list = JSON.parse((await routes.pages['/api/fragen'](c('/api/fragen'))).body);
    assert.equal(list.skills, undefined);
    const plain = await routes.actions['/aktion/fragen/frage'](new URLSearchParams({ frage: 'x' }), {});
    assert.equal(JSON.parse((await routes.pages['/api/fragen'](c(`/api/fragen?id=${plain.id}`))).body).thread.turns[0].skill, null, 'der Verteiler wird nicht genannt');
  }));

test('Skills: Vorschläge ändern keine Skills; mit Internet keine Zunder-Werkzeuge', () =>
  withDir(async (dir) => {
    const opened = [];
    const { chat, calls } = setup(join(dir, 'fragen'), {
      options: {
        skills: skillVault(join(dir, 'vault')),
        zunder: () => 'zunder',
        research: { open: async ({ zunder }) => (opened.push(zunder), { mcp: {}, read: () => [], created: () => [], close: async () => {} }) },
      },
      answers: [{
        title: 'T',
        blocks: [
          { type: 'proposal', action: 'append', path: '_System/claude-skills/wiki-query/SKILL.md', text: 'x', why: 'w' },
          { type: 'proposal', action: 'create', folder: '_system/./Claude-Skills/neu', name: 'SKILL', text: 'x', why: 'w' },
        ],
      }],
    });
    const r = chat.ask({ question: 'x', skill: 'post' });
    await r.done;
    assert.deepEqual(await chat.applyAll(r.thread.id, 1, [0, 1]), { done: 0, total: 2 });
    assert.deepEqual(calls.edits, []);
    await chat.ask({ id: r.thread.id, question: 'y', web: true }).done;
    await chat.ask({ question: 'ohne Skill' }).done;
    assert.deepEqual(opened, ['zunder', null, 'zunder']);
  }));
