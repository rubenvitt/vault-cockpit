import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/http/app.js';
import { createWebHttp } from '../src/web/http.js';
import { createCookieSigner } from '../src/web/session.js';
import { createSettingsStore } from '../src/cockpit/settings.js';
import { createReadingStore } from '../src/lesen/store.js';
import { readingRoutes } from '../src/lesen/http.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appliedMessage, countLabel, groupItems, kindLabel, offerLabel, standBack, tally, tallyLabel } from '../src/lesen/ingest-page.js';

const quiet = { info() {}, warn() {}, error() {} };

/** Mit `COCKPIT_FIXTURES=<Ordner>` schreiben die Tests ihre Antworten als Fixtures für die App (`lesen-ingest-*.json`). */
const keep = (name, body) => {
  const dir = process.env.COCKPIT_FIXTURES;
  if (dir) writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(body, null, 2)}\n`);
  return body;
};
const SECRET = 'x'.repeat(40);

/** Wie der echte Dienst: Fehler mit `status` und deutscher Meldung. */
class IngestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'IngestError';
    this.status = status;
  }
}

const EVIL = '<script>alert(1)</script><img src=x onerror=alert(2)>';

/** Entwurf nach dem Vertrag (version 1), mit Fremdtext, der kein HTML werden darf. */
const draftFor = (title, { evil = false } = {}) => ({
  version: 1,
  digest: {
    kernaussagen: [`Erste Aussage über **${title}**${evil ? ` ${EVIL}` : ''}`, 'Zweite Aussage', 'Dritte Aussage', 'Vierte Aussage, nur in der Prüfansicht'],
    neu: ['Agenten brauchen ein Gedächtnis außerhalb des Kontexts'],
    bestaetigt: [{ path: 'wiki/concepts/context-engineering.md', title: 'Context Engineering', claim: 'Kontext ist knapp' }],
    widerspricht: [{ path: 'wiki/concepts/rag.md', title: 'RAG', claim: 'RAG sei überholt', vorschlag: 'Als Gegenposition aufnehmen' }],
    dockt_an: [{ path: 'wiki/entities/claude-code.md', title: 'Claude Code', warum: 'Beispiel im Text' }],
  },
  source: {
    slug: 'glaser-agenten-gedaechtnis',
    title: evil ? `${title} ${EVIL}` : title,
    summary: 'Wie Agenten sich erinnern, ohne den Kontext zu füllen',
    tldr: 'Agenten merken sich Wichtiges außerhalb des Kontexts.',
    confidence: 'medium',
    tags: ['agents', 'memory'],
    body: `## Kern\n\nSiehe [[context-engineering]] und [Link](javascript:alert(3)).\n\n${evil ? EVIL : 'Ohne Tricks.'}`,
  },
  items: [
    { id: 'v1', kind: 'concept', action: 'verknuepfen', path: 'wiki/concepts/context-engineering.md', title: 'Context Engineering', warum: 'Kernthema', default: true },
    { id: 'b1', kind: 'bestaetigung', path: 'wiki/concepts/context-engineering.md', title: 'Context Engineering', claim: 'Kontext ist knapp', default: true },
    { id: 's1', kind: 'synthesis', action: 'neu', slug: 'gedaechtnis-vs-rag', title: 'Gedächtnis statt RAG?', summary: 'Zwei Wege, Wissen nachzuladen', art: 'vergleich', body: `Ein **Vergleich**.${evil ? EVIL : ''}`, beteiligte: ['wiki/concepts/rag.md'], empfehlung: 'aufnehmen', empfehlung_grund: 'Verbindet zwei <b>Quellen</b>', warum: 'Zwei Seiten treffen sich', default: false },
    { id: 'q1', kind: 'question', action: 'neu', slug: 'wann-vergessen', title: 'Wann sollen Agenten vergessen?', summary: 'Offene Frage', body: 'Noch offen.', warum: 'Der Text lässt es offen', default: false },
    { id: 'n1', kind: 'entity', action: 'neu', slug: 'robert-glaser', title: 'Robert Glaser', summary: 'Autor', entity_type: 'person', body: 'Schreibt über Agenten.', warum: 'Autor des Textes', default: false },
    { id: 'r1', kind: 'relation', type: 'authored-by', to: 'wiki/entities/robert-glaser.md', title: 'Robert Glaser', default: true },
    { id: 'e1', kind: 'synthesis', action: 'ergaenzen', path: 'wiki/synthesis/gedaechtnis-und-kontext.md', title: 'Gedächtnis und Kontext', body: `Der Text **stützt** die These mit [[context-engineering]].${evil ? EVIL : ''}`, warum: 'Neuer Beleg für die Synthese', default: false },
  ],
  hinweise: ['Widerspruch zu [[rag]] – Auflösung per /wiki-lint'],
});

/** Fake des Ingest-Dienstes nach der Vertrags-API; `calls` hält fest, was die Oberfläche aufruft. */
function fakeIngest(store, { available = { ok: true } } = {}) {
  const rows = new Map();
  const calls = [];
  let t = 0;
  const stamp = () => new Date(Date.UTC(2026, 9, 25, 3, t++)).toISOString();
  const view = (r) => {
    const d = store.get(r.doc_id);
    return { ...r, doc: d ? { id: d.id, title: d.title, url: d.url, site: d.site, reading_minutes: d.reading_minutes, status: d.status } : null };
  };
  const api = {
    calls,
    /** Texte, die schon eine Notiz im Vault haben. */
    inVault: new Set(),
    rows,
    state: { available, failApply: null, applyExtra: {} },
    put(docId, status, extra = {}) {
      rows.set(docId, { doc_id: docId, status, origin: 'nacht', draft: null, error: null, applied: null, requested_at: stamp(), drafted_at: null, applied_at: null, updated_at: stamp(), model: 'sonnet', ...extra });
    },
    available: () => api.state.available,
    request(ids, { origin = 'knopf', force = false } = {}) {
      calls.push(['request', ids, { origin, force }]);
      for (const id of ids) {
        const r = rows.get(id);
        if (!force && r && ['bereit', 'entwirft', 'wartet', 'uebernommen'].includes(r.status)) continue;
        api.put(id, 'wartet', { origin });
      }
      return ids.length;
    },
    // Wie der Dienst: ohne Entwurf oder fehlgeschlagen; verworfene nicht.
    requestStack({ origin = 'knopf' } = {}) {
      calls.push(['requestStack', { origin }]);
      const ids = store.list({ status: 'stapel', limit: -1 }).map((d) => d.id).filter((id) => !rows.has(id) || rows.get(id).status === 'fehler');
      for (const id of ids) api.put(id, 'wartet', { origin });
      return ids.length;
    },
    get(id) {
      const r = rows.get(id);
      return r ? view(r) : null;
    },
    list({ status = null } = {}) {
      return [...rows.values()].filter((r) => !status || r.status === status).reverse().map(view);
    },
    counts() {
      const c = { wartet: 0, entwirft: 0, bereit: 0, fehler: 0 };
      for (const r of rows.values()) if (r.status in c) c[r.status] += 1;
      return c;
    },
    statusFor(ids) {
      calls.push(['statusFor', ids.length]);
      return new Map(ids.filter((id) => rows.has(id)).map((id) => [id, rows.get(id).status]));
    },
    async apply(id, payload) {
      calls.push(['apply', id, payload]);
      if (api.state.failApply) throw api.state.failApply;
      const r = rows.get(id);
      if (!r || r.status !== 'bereit') throw new IngestError('Kein bereiter Entwurf', 409);
      r.status = 'uebernommen';
      r.applied = { source: `wiki/sources/${payload.source.slug ?? 'x'}.md` };
      store.setStatus(id, 'archiv', { read: true });
      const extended = (r.draft?.items ?? []).filter((i) => i.action === 'ergaenzen' && payload.items.includes(i.id)).map((i) => i.path);
      return { source: r.applied.source, raw: 'raw/x.md', written: [r.applied.source, 'wiki/entities/robert-glaser.md', 'wiki/log.md'], linked: ['wiki/concepts/context-engineering.md'], confirmed: [], extended, ...api.state.applyExtra };
    },
    discard(id, { done = false } = {}) {
      calls.push(['discard', id, { done }]);
      const r = rows.get(id);
      if (!r) throw new IngestError('Kein Entwurf', 404);
      r.status = 'verworfen';
      // Wie der Dienst: Mit Notiz im Vault bleibt der Status, sonst weg oder zurück auf den Stapel.
      const put = ['archiv', 'abgelegt'].includes(store.get(id).status);
      if (put && api.inVault.has(id)) return;
      if (done) store.setStatus(id, 'weg', { read: true });
      else if (put) store.setStatus(id, 'stapel');
    },
  };
  return api;
}

/** Cockpit mit Lesestapel im Speicher und Ingest-Fake (oder ohne: `ingest: false`), angemeldet. */
/** Fake des Einpflanzens (src/lesen/einpflanzen.js): setzt `applied.plant` im Fake des Dienstes. */
function fakePlanter(ingest) {
  const calls = [];
  return {
    calls,
    available: () => ({ ok: true }),
    request(id) {
      calls.push(id);
      const r = ingest.rows.get(id);
      r.applied = { ...(r.applied ?? {}), plant: { status: 'wartet', requested_at: '2026-10-25T03:00:00.000Z' } };
      return 'wartet';
    },
  };
}

async function withIngest(run, { ingest: withService = true, available, plant = false } = {}) {
  const store = createReadingStore({ path: ':memory:' });
  const ingest = withService ? fakeIngest(store, available ? { available } : {}) : null;
  const planter = plant && ingest ? fakePlanter(ingest) : null;
  const webHttp = createWebHttp({
    cockpit: { week: async () => null },
    settings: createSettingsStore({ defaults: { tz: 'Europe/Berlin' }, logger: quiet }),
    reading: readingRoutes({ store, ingest, planter, logger: quiet }),
    oidc: {},
    sessionSecret: SECRET,
    publicUrl: 'https://vault.test',
    allowedSubjects: ['ruben'],
    logger: quiet,
  });
  const app = createApp({
    config: { publicUrl: 'https://vault.test', resource: 'https://vault.test/mcp', issuer: 'https://id.test', supportedScopes: [], allowedHosts: ['vault.test'], trustProxy: true },
    verifyToken: async () => {
      throw new Error('nicht benutzt');
    },
    mcpHandler: async () => {},
    webHttp,
    logger: quiet,
  });
  app.listen(0, '127.0.0.1');
  await new Promise((res) => app.once('listening', res));
  const base = `http://127.0.0.1:${app.address().port}`;
  const t = Math.floor(Date.now() / 1000);
  const jar = { vc_session: createCookieSigner(SECRET).seal({ sub: 'ruben', sid: 's1', gen: 0, iat: t, seen: t, exp: t + 3600 }) };
  const call = async (path, { method = 'GET', form = null, accept = null } = {}) => {
    const headers = { 'x-forwarded-host': 'vault.test', cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(accept ? { accept } : {}) };
    if (form) headers['content-type'] = 'application/x-www-form-urlencoded';
    const res = await fetch(base + path, { method, redirect: 'manual', headers, body: form ? new URLSearchParams(form).toString() : undefined });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split('; ');
      const [k, v] = pair.split('=');
      if (attrs.includes('Max-Age=0')) delete jar[k];
      else if (k !== 'vc_session') jar[k] = v;
    }
    return res;
  };
  const html = async (path) => (await call(path)).text();
  const add = (title, status = 'stapel') => store.addDocument({ url: `https://blatt.test/${encodeURIComponent(title)}`, title, site: 'Blatt', reading_minutes: 7, status }).doc;
  try {
    await run({ call, html, store, ingest, planter, add });
  } finally {
    app.close();
  }
}

const csrfFrom = (page) => page.match(/name="csrf" value="([^"]+)"/)[1];
const noInline = (page) => assert.ok(!/style=|<script>(?!<\/script>)|<script(?![^>]*\bsrc=)/.test(page), 'keine Inline-Styles oder -Skripte');

test('Ingest: Gruppen und Zählung folgen dem Entwurf', () => {
  const d = draftFor('X');
  assert.deepEqual(groupItems(d.items).map((g) => [g.key, g.items.map((i) => i.id)]), [
    ['verknuepfen', ['v1']],
    ['bestaetigung', ['b1']],
    ['synthese', ['s1', 'q1', 'e1']],
    ['neu', ['n1']],
    ['relation', ['r1']],
  ]);
  assert.equal(tallyLabel(tally(d)), '1 Verknüpfung · 1 Bestätigung · 1 Synthese · 1 Synthese-Ergänzung · 1 Frage · 1 neue Seite · 1 Relation');
  assert.equal(tallyLabel(tally({ items: [] })), 'nur die Source-Page');
  assert.equal(tallyLabel(tally({ items: [d.items[0], { ...d.items[0], id: 'v2' }, d.items[4], { ...d.items[4], id: 'n2' }] })), '2 Verknüpfungen · 2 neue Seiten');
});

test('Ingest: Kennzeichen auf Deutsch, auch für Verknüpfungen mit Quellen und Entities', () => {
  // Der Dienst nimmt beim Verknüpfen den Seitentyp als Art, also auch `source`, und `entity_type` aus dem Frontmatter.
  assert.equal(kindLabel({ kind: 'source', action: 'verknuepfen' }), 'Quelle');
  assert.equal(kindLabel({ kind: 'entity', action: 'verknuepfen', entity_type: 'tool' }), 'Werkzeug');
  assert.equal(kindLabel({ kind: 'entity', action: 'verknuepfen' }), 'Entity');
});

test('Ingest: ohne Dienst keine Oberfläche, die App-JSON sagt enabled: false', async () => {
  await withIngest(
    async ({ call, html, add }) => {
      add('Vom Lesen');
      const stack = await html('/lesen/stapel');
      assert.ok(!stack.includes('/lesen/ingest'), 'kein Eintrag, kein Abzeichen');
      assert.ok(!stack.includes('Ingest'));
      assert.ok(!stack.includes('lesen-ingest.js'));
      assert.equal((await call('/lesen/ingest')).status, 404);
      assert.equal((await call('/aktion/lesen/ingest/entwerfen', { method: 'POST', form: { id: 'x' }, accept: 'application/json' })).status, 404);
      assert.deepEqual(await (await call('/api/lesen/ingest')).json(), { ok: true, enabled: false, ready: [], busy: [], failed: [] });
      const stapel = await (await call('/api/lesen/stapel')).json();
      assert.equal('ingest' in stapel.items[0], false);
    },
    { ingest: false },
  );
});

test('Ingest: Unternavigation mit Zahl der bereiten Entwürfe hinter Stapel', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const a = add('Bereit A');
    add('Ohne Entwurf');
    ingest.put(a.id, 'bereit', { draft: draftFor('Bereit A') });
    const page = await html('/lesen/eingang');
    const nav = page.match(/<nav class="subnav[^"]*"[^]*?<\/nav>/)[0];
    assert.deepEqual([...nav.matchAll(/class="subnav-link"[^>]*>([^<]+)/g)].map((m) => m[1]), ['Weiter', 'Eingang', 'Stapel', 'Mehr']);
    assert.deepEqual([...nav.matchAll(/class="subnav-item"[^>]*><span>([^<]+)/g)].map((m) => m[1]), ['Ingest', 'Feeds']);
    // Breit: Gruppen mit Trennstrich (Verarbeiten · Feeds).
    assert.deepEqual([...nav.matchAll(/class="subnav-(sep|link) subnav-weit[^"]*"[^>]*>([^<]*)/g)].map((m) => (m[1] === 'sep' ? '|' : m[2])), ['|', 'Ingest', '|', 'Feeds']);
    assert.match(nav, /<nav class="subnav lesen-tabs mit-ingest"/);
    // Die Zahl steht an „Weiter“ (dort unter „Prüfen“) und an „Ingest“.
    assert.match(nav, /<a href="\/lesen\/weiter" class="subnav-link">Weiter<span class="subnav-count" data-ingest-count>1<\/span><\/a>/);
    assert.match(nav, /<a href="\/lesen\/ingest" class="subnav-item"><span>Ingest<span class="subnav-count" data-ingest-count>1<\/span><\/span>/);
    // Ohne bereite Entwürfe bleibt die Zahl versteckt (für die Live-Aktualisierung aber da).
    ingest.rows.get(a.id).status = 'uebernommen';
    assert.match(await html('/lesen/stapel'), /Ingest<span class="subnav-count" data-ingest-count hidden>0<\/span>/);
    const ingestPage = await html('/lesen/ingest');
    assert.match(ingestPage, /<a href="\/lesen\/ingest" class="subnav-item" aria-current="page">/);
    assert.match(ingestPage, /<summary class="subnav-link" aria-current="page"><span class="mehr-hier">Ingest<\/span><span class="mehr-kurz">Mehr<\/span><svg/);
  });
});

test('Ingest: Übersicht mit Zeilen je Entwurf, In Arbeit, Fehler und „Ganzen Stapel entwerfen“', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    // Leer: freundlich, mit Knopf, weil ein Text ohne Entwurf auf dem Stapel liegt.
    add('Erst einer');
    let page = await html('/lesen/ingest');
    assert.match(page, /Nichts zum Abhaken/);
    assert.match(page, /<form method="post" action="\/aktion\/lesen\/ingest\/entwerfen" class="act ingest-stapel">[^]*name="stapel" value="1"[^]*Ganzen Stapel entwerfen/);
    assert.match(page, /Ein Text auf dem Stapel hat noch keinen fertigen Entwurf/);
    // Überschrift und Knopf stehen in `main`, damit beides nach einer Aktion neu gebaut wird; der Seitenkopf bleibt leer.
    assert.match(page, /<div class="page-head"><\/div>\s*<main class="lesen">\s*<div class="ingest-head"><h1>Ingest<\/h1><form /);
    noInline(page);

    const r = add('Bereit');
    const b = add('Läuft');
    const f = add('Kaputt');
    ingest.put(r.id, 'bereit', { draft: draftFor('Bereit'), drafted_at: '2026-10-25T02:10:00Z' });
    ingest.put(b.id, 'entwirft', { origin: 'knopf' });
    ingest.put(f.id, 'fehler', { error: 'Claude hat nicht geantwortet <b>!</b>' });
    page = await html('/lesen/ingest');
    // Eine Zeile je Entwurf: Titel als Link über die ganze Zeile, Meta, eine Zeile Inhalt (TL;DR), Zählung, „Prüfen“.
    const row = page.match(/<li class="ingest-zeile"[^]*?<\/li>/)[0];
    assert.match(row, new RegExp(`^<li class="ingest-zeile" data-ingest-doc="${r.id}">`));
    assert.match(row, /<span class="meta">Blatt · 7 Min\.<span class="ingest-zeile-wann"> · nachts entworfen · 25\. Okt\., 03:10<\/span><\/span>/);
    // Der Link deckt die Zeile ab; sein Tooltip sagt, was genau angeboten wird.
    assert.match(row, new RegExp(`<a href="/lesen/ingest/doc\\?id=${r.id}" class="lesen-title ingest-zeile-titel" title="1 Verknüpfung · 1 Bestätigung · 1 Synthese · 1 Synthese-Ergänzung · 1 Frage · 1 neue Seite · 1 Relation">Bereit</a>`));
    assert.match(row, /<span class="ingest-zeile-inhalt">Agenten merken sich Wichtiges außerhalb des Kontexts\.<\/span>/);
    assert.ok(!row.includes('Zweite Aussage'), 'keine Liste der Kernaussagen mehr');
    assert.equal(row.match(/<a /g).length, 1, 'ein Link je Zeile, „Prüfen“ ist nur Beschriftung');
    assert.match(row, /<span class="ingest-zeile-zahl">7 Vorschläge · 4 zu entscheiden<\/span>/);
    assert.match(row, /<span class="btn ingest-zeile-los" aria-hidden="true">Prüfen<\/span>/);
    assert.match(page, /<h2 id="ingest-bereit">Bereit zum Abhaken <span class="hint">1<\/span>/);
    assert.match(page, new RegExp(`<li class="ingest-row is-busy" data-ingest-doc="${b.id}" data-ingest-watch="${b.id}" data-ingest-status="entwirft">[^]*Claude entwirft`));
    assert.match(page, /<h2 id="ingest-fehler">Fehler/);
    assert.match(page, /<p class="problem">Claude hat nicht geantwortet &lt;b&gt;!&lt;\/b&gt;<\/p>/);
    assert.match(page, new RegExp(`name="id" value="${f.id}"><input type="hidden" name="force" value="1"><button type="submit" class="btn">Erneut entwerfen`));
    assert.match(page, /2 Texte auf dem Stapel haben noch keinen fertigen Entwurf/, '„Erst einer“ und der fehlgeschlagene');
    assert.match(page, /<script src="\/static\/lesen-ingest\.js\?v=[^"]+" defer><\/script>/);
    noInline(page);

    // Ohne TL;DR die erste Kernaussage; Wikilinks darin nur als Titel, weil die Zeile selbst der Link ist.
    const draft = draftFor('Bereit');
    draft.source.tldr = '';
    draft.digest.kernaussagen = ['Baut auf [[context-engineering]] auf, siehe [Quelle](https://blatt.test/x)', 'Zweite'];
    draft.items = draft.items.filter((i) => i.default === true);
    ingest.put(r.id, 'bereit', { draft });
    const plain = (await html('/lesen/ingest')).match(/<li class="ingest-zeile"[^]*?<\/li>/)[0];
    assert.match(plain, /<span class="ingest-zeile-inhalt">Baut auf Context Engineering auf, siehe Quelle<\/span>/);
    assert.equal(plain.match(/<a /g).length, 1);
    assert.match(plain, />3 Vorschläge<\/span>/, 'nichts zu entscheiden: nur die Zahl');
    assert.equal(countLabel({ items: [] }), 'nur die Source-Page');
    assert.equal(countLabel(null), 'nur die Source-Page');
    assert.equal(countLabel({ items: [{ id: 'a', default: false }] }), '1 Vorschlag · 1 zu entscheiden');
  });
});

test('Ingest: ohne Claude ein Hinweis und keine Entwerfen-Knöpfe, Abhaken geht weiter', async () => {
  await withIngest(
    async ({ html, add, ingest }) => {
      const r = add('Bereit');
      add('Ohne');
      ingest.put(r.id, 'bereit', { draft: draftFor('Bereit') });
      const page = await html('/lesen/ingest');
      assert.match(page, /<p class="problem unconfigured">Claude ist gerade nicht verfügbar: Kein Claude-Token hinterlegt\./);
      assert.ok(!page.includes('Ganzen Stapel entwerfen'));
      const stack = await html('/lesen/stapel');
      assert.ok(!stack.includes('Ingest entwerfen'));
      assert.match(stack, /Ingest bereit/);
      assert.match(await html(`/lesen/ingest/doc?id=${r.id}`), /Ins Wiki übernehmen/);
    },
    { available: { ok: false, reason: 'Kein Claude-Token hinterlegt' } },
  );
});

test('Ingest: Prüfansicht mit Digest, „Zu entscheiden“, „Wird übernommen“, Source-Page und Aktionen', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const d = add('Agenten mit Gedächtnis');
    const other = add('Noch einer');
    ingest.put(other.id, 'bereit', { draft: draftFor('Noch einer') });
    ingest.put(d.id, 'bereit', { draft: draftFor('Agenten mit Gedächtnis') });
    const page = await html(`/lesen/ingest/doc?id=${d.id}`);
    noInline(page);
    // Kopf: zurück zur Übersicht und Stelle unter den bereiten, Titel in Leseschrift, Quelle, Text lesen, Original.
    assert.match(page, /<div class="ingest-kopf">\s*<a href="\/lesen\/ingest" class="ingest-zurueck"><span aria-hidden="true">←<\/span> Alle Entwürfe<\/a><nav class="pager ingest-pager"/);
    assert.match(page, /<h1 class="ingest-h1">Agenten mit Gedächtnis<\/h1>/);
    assert.match(page, new RegExp(`<p class="ingest-links"><span>Blatt · 7 Min\\. Lesezeit</span><a href="/lesen/doc\\?id=${d.id}">Text lesen</a><a href="https://blatt\\.test/[^"]+" rel="noopener noreferrer" target="_blank">Original</a>`));
    assert.match(page, new RegExp(`<span class="pager-now">1 von 2</span><a href="/lesen/ingest/doc\\?id=${other.id}" rel="next" data-ingest-next`));
    // Zwei Spalten: links Verstehen, rechts Entscheiden, darunter das selten Gebrauchte.
    assert.deepEqual([...page.matchAll(/<div class="(ingest-(?:lesen|wahl|wahl-liste|fuss|mehr))">/g)].map((m) => m[1]), ['ingest-lesen', 'ingest-wahl', 'ingest-wahl-liste', 'ingest-fuss', 'ingest-mehr']);
    // Digest
    assert.match(page, /<ul class="ingest-kern"><li>Erste Aussage über <strong>Agenten mit Gedächtnis<\/strong><\/li>[^]*Vierte Aussage/);
    assert.match(page, /<h3>Neu für dich<\/h3><ul><li>Agenten brauchen ein Gedächtnis/);
    assert.match(page, /<h3>Widerspricht<\/h3><div class="problem"><p><a href="\/notiz\?pfad=wiki%2Fconcepts%2Frag\.md" class="ingest-ref">RAG<\/a>: RAG sei überholt<\/p><p class="meta">Vorschlag: Als Gegenposition aufnehmen<\/p><p class="meta">Laterne ändert die Seite nicht\. Auflösung per <code>\/wiki-lint<\/code>/);
    // „Bestätigt“ steht als Bestätigung zum Abhaken da (b1): im Digest nur noch gezählt. „Dockt an“ bleibt, weil es dazu keine Verknüpfung gibt.
    assert.ok(!page.includes('<h3>Bestätigt</h3>'), 'kein eigener Block, wenn es den Vorschlag gibt');
    assert.match(page, /<p class="meta ingest-d-kurz">Der Text stützt 1 Seite; das steht bei den Vorschlägen zum Abhaken\.<\/p>/);
    assert.match(page, /<h3>Dockt an<\/h3><ul><li><a href="\/notiz\?pfad=wiki%2Fentities%2Fclaude-code\.md" class="ingest-ref">Claude Code<\/a><span>Beispiel im Text<\/span>/);
    // Source-Page: zugeklappt eine Zeile mit Titel, Pfad und Konfidenz; dahinter die Felder mit den Werten des Entwurfs, Zähler bis 80.
    assert.match(page, /<details class="ingest-source">\s*<summary><span class="ingest-source-kopf"><b>Source-Page<\/b><span class="ingest-source-titel" data-ingest-echo="title">Agenten mit Gedächtnis<\/span><\/span><span class="ingest-source-edit">Bearbeiten<\/span><span class="ingest-source-meta"><span class="ingest-path">wiki\/sources\/<span data-ingest-echo="slug">glaser-agenten-gedaechtnis<\/span>\.md<\/span><span>Konfidenz: mittel<\/span><\/span><\/summary>/);
    assert.match(page, /<input type="text" name="title" value="Agenten mit Gedächtnis" required>/);
    assert.match(page, /<span class="ingest-count" data-ingest-count-for="summary">53\/80<\/span><\/span><input type="text" name="summary" value="Wie Agenten sich erinnern, ohne den Kontext zu füllen" maxlength="80" data-ingest-summary>/);
    assert.match(page, /data-ingest-count-for="tldr">\d+\/400<\/span><\/span><textarea name="tldr" rows="3" maxlength="400" data-ingest-tldr>Agenten merken sich Wichtiges außerhalb des Kontexts\.<\/textarea>/);
    assert.match(page, /<input type="text" name="slug" value="glaser-agenten-gedaechtnis" pattern=/);
    assert.match(page, /<input type="text" name="tags" value="agents, memory"/);
    assert.match(page, /<details class="ingest-body ingest-quelle"><summary>Text der Source-Page ansehen<\/summary><div class="md ingest-md"><h3 id="h-kern">Kern<\/h3>/);
    // Erst „Zu entscheiden“ (nicht vorausgewählt), dann das Vorausgewählte in Gruppen in Vertragsreihenfolge; Häkchen nach `default`.
    assert.deepEqual([...page.matchAll(/data-ingest-group="(\w+)"/g)].map((m) => m[1]), ['offen', 'verknuepfen', 'bestaetigung', 'relation']);
    const boxes = [...page.matchAll(/<input type="checkbox" name="item" value="(\w+)"( checked)?>/g)].map((m) => [m[1], Boolean(m[2])]);
    assert.deepEqual(boxes, [['v1', true], ['b1', true], ['r1', true]]);
    // Offenes: zwei Knöpfe ohne Vorauswahl, Pflicht auch ohne JavaScript, dazu Claudes Rat.
    const radios = [...page.matchAll(/<input type="radio" name="wahl-(\w+)" value="(\w+)" required>/g)].map((m) => `${m[1]} ${m[2]}`);
    assert.deepEqual(radios, ['s1', 'q1', 'e1', 'n1'].flatMap((id) => [`${id} weglassen`, `${id} aufnehmen`]));
    assert.match(page, /<b>Claude rät: aufnehmen\.<\/b> Verbindet zwei &lt;b&gt;Quellen/);
    assert.equal(page.match(/<small>empfohlen<\/small>/g).length, 1, 'ohne Rat keine Kennzeichnung');
    const offen = page.match(/<section class="ingest-offen"[^]*?<\/section>/)[0];
    assert.match(offen, /<h2 id="ingest-offen">Zu entscheiden <span class="hint">4<\/span><\/h2>/);
    assert.deepEqual([...offen.matchAll(/data-item="(\w+)"/g)].map((m) => m[1]), ['s1', 'q1', 'e1', 'n1']);
    const routine = page.match(/<details class="ingest-routine" data-ingest-routine>[^]*?<\/details>\s*<details class="ingest-source"/)[0];
    assert.match(routine, /<summary><b>Wird übernommen<\/b><span class="ingest-routine-stand" data-ingest-picked hidden><\/span><span class="ingest-routine-zahl">3 vorausgewählt: 1 Verknüpfung · 1 Bestätigung · 1 Relation<\/span><\/summary>/);
    assert.deepEqual([...routine.matchAll(/data-item="(\w+)"/g)].map((m) => m[1]), ['v1', 'b1', 'r1']);
    assert.match(routine, /<div class="ingest-group" role="group" data-ingest-group="verknuepfen" aria-labelledby="ingest-g-verknuepfen">\s*<div class="ingest-group-head">\s*<h3 id="ingest-g-verknuepfen">Mit bestehenden Seiten verknüpfen <span class="hint">1<\/span><\/h3>/);
    assert.match(page, /<span class="ingest-pill is-offer">Synthese · Vergleich<\/span><span class="ingest-item-title">Gedächtnis statt RAG\?<\/span>/);
    assert.match(page, /<span class="ingest-pill is-offer">Frage<\/span>/);
    assert.match(page, /<details class="ingest-body"><summary>Ganzen Text lesen<\/summary><div class="md ingest-md"><p>Ein <strong>Vergleich<\/strong>\.<\/p>/);
    // Beteiligte stehen im Entwurf nur als Pfad; der Titel kommt aus dem Digest, sonst bliebe der Slug.
    assert.match(page, /<span class="meta">Beteiligt:<\/span> <a href="\/notiz\?pfad=wiki%2Fconcepts%2Frag\.md" class="ingest-ref">RAG<\/a><\/p>/);
    assert.ok(!page.includes('ingest-halted') && !page.includes('Übernehmen unterbrochen'), 'kein Hinweis ohne Abbruch');
    assert.ok(!/name="title"[^>]*readonly/.test(page), 'Felder änderbar');
    assert.match(page, /<span class="ingest-pill">Person<\/span><span class="ingest-item-title">Robert Glaser<\/span>/);
    assert.match(page, /<span class="ingest-rel" title="authored-by">verfasst von<\/span> Robert Glaser/);
    assert.match(page, /<span class="ingest-all" data-ingest-all hidden><button type="button" class="chip quiet" data-select="all">alle<\/button>/);
    // Aktionen: ein Formular, Enter in einem Feld schickt nichts ab, die Nebenaktionen über formaction.
    assert.match(page, new RegExp(`<form method="post" action="/aktion/lesen/ingest/uebernehmen" class="ingest-form" data-ingest-form>\\s*<input type="hidden" name="csrf" value="[^"]+"><input type="hidden" name="back" value="/lesen/ingest/doc\\?id=${d.id}"><input type="hidden" name="id" value="${d.id}"><input type="hidden" name="pruefung" value="1">\\s*<button type="submit" class="ingest-guard" disabled hidden`));
    assert.match(page, /<b data-ingest-sum>Source-Page und 3 Vorschläge<\/b>/);
    assert.match(page, /<button type="submit" class="btn primary" data-ingest-apply>Ins Wiki übernehmen <span class="ingest-n" data-ingest-n>4<\/span><\/button>/);
    assert.match(page, /formaction="\/aktion\/lesen\/ingest\/entwerfen" formnovalidate name="force" value="1"[^>]*>Neu entwerfen/);
    assert.match(page, /formaction="\/aktion\/lesen\/ingest\/verwerfen" formnovalidate name="done" value="1" data-ingest-done>Ohne Wiki erledigen/);
    assert.match(page, /formaction="\/aktion\/lesen\/ingest\/verwerfen" formnovalidate data-confirm="[^"]+">Entwurf verwerfen/);
    // Tastenkürzel unauffällig zum Aufklappen, am Ende.
    assert.match(page, /<details class="ingest-keys"><summary>Tastenkürzel<\/summary><dl><div><dt><kbd>J \/ K<\/kbd><\/dt><dd>nächster \/ voriger Entwurf<\/dd><\/div>/);
    // Alles steht in dem einen Formular, auch was zugeklappt ist.
    const form = page.match(/<form method="post" action="\/aktion\/lesen\/ingest\/uebernehmen"[^]*?<\/form>/)[0];
    for (const part of ['class="ingest-routine"', 'class="ingest-source"', 'name="slug"', 'data-ingest-apply', 'class="ingest-keys"']) assert.ok(form.includes(part), part);
  });
});

test('Ingest: bereite Entwürfe überall ältester zuerst, „Ersten prüfen“ öffnet „1 von N“ (VCP-146)', async () => {
  await withIngest(async ({ html, call, add, ingest }) => {
    const mitte = add('Mitte');
    const alt = add('Alt');
    const neu = add('Neu');
    // Absichtlich nicht in Entwurfsreihenfolge angelegt: Die Liste des Dienstes kommt nach `updated_at`, nicht nach dem Entwurf.
    ingest.put(mitte.id, 'bereit', { draft: draftFor('Mitte'), drafted_at: '2026-10-25T02:00:00Z' });
    ingest.put(neu.id, 'bereit', { draft: draftFor('Neu'), drafted_at: '2026-10-25T03:00:00Z' });
    ingest.put(alt.id, 'bereit', { draft: draftFor('Alt'), drafted_at: '2026-10-25T01:00:00Z' });
    const order = [alt.id, mitte.id, neu.id];

    // Übersicht
    const page = await html('/lesen/ingest');
    assert.deepEqual([...page.matchAll(/<li class="ingest-zeile" data-ingest-doc="([^"]+)"/g)].map((m) => m[1]), order);
    // Prüfseite: der älteste ist „1 von 3“, J/K laufen in derselben Folge.
    assert.match(await html(`/lesen/ingest/doc?id=${alt.id}`), new RegExp(`<span class="pager-now">1 von 3</span><a href="/lesen/ingest/doc\\?id=${mitte.id}" rel="next"`));
    assert.match(await html(`/lesen/ingest/doc?id=${neu.id}`), new RegExp(`<a href="/lesen/ingest/doc\\?id=${mitte.id}" rel="prev" data-ingest-prev aria-label="Voriger Entwurf">‹</a><span class="pager-now">3 von 3</span>`));
    // App-JSON
    assert.deepEqual((await (await call('/api/lesen/ingest')).json()).ready.map((e) => e.id), order);
    const doc = await (await call(`/api/lesen/ingest/doc?id=${mitte.id}`)).json();
    assert.deepEqual([doc.prev, doc.next, doc.position, doc.total], [alt.id, neu.id, 2, 3]);
    // „Weiter“: „Ersten prüfen“ und die Prüfen-Stufe in derselben Folge, Seite wie App.
    const weiter = await (await call('/api/lesen/weiter')).json();
    assert.equal(weiter.next.label, 'Ersten prüfen');
    assert.equal(weiter.next.href, `/lesen/ingest/doc?id=${alt.id}`);
    assert.deepEqual(weiter.stages.find((s) => s.key === 'pruefen').items.map((i) => i.id), order);
    const section = (await html('/lesen/weiter')).match(/<section class="weiter-stufe" id="pruefen"[^]*?<\/section>/)[0];
    assert.deepEqual([...section.matchAll(/<li class="ingest-zeile" data-ingest-doc="([^"]+)"/g)].map((m) => m[1]), order);
  });
});

test('Ingest: Prüfansicht ohne offene Entscheidung und ohne Vorschläge; im Digest bleibt, wozu es keinen Vorschlag gibt', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const d = add('Nur Routine');
    const draft = draftFor('Nur Routine');
    // Alles vorausgewählt, auch eine neue Seite; „Dockt an“ jetzt mit Verknüpfung, „Bestätigt“ ohne Bestätigung.
    draft.items = [
      { ...draft.items[0], path: 'wiki/entities/claude-code.md', title: 'Claude Code' },
      { ...draft.items[4], default: true },
      draft.items[5],
    ];
    ingest.put(d.id, 'bereit', { draft });
    let page = await html(`/lesen/ingest/doc?id=${d.id}`);
    assert.match(page, /<section class="ingest-offen is-leer" aria-labelledby="ingest-offen"><h2 id="ingest-offen">Zu entscheiden<\/h2><p class="meta">Nichts zu entscheiden, alles Routine\.<\/p><\/section>/);
    assert.match(page, /3 vorausgewählt: 1 Verknüpfung · 1 neue Seite · 1 Relation/);
    assert.deepEqual([...page.matchAll(/data-ingest-group="(\w+)"/g)].map((m) => m[1]), ['verknuepfen', 'neu', 'relation']);
    assert.match(page, /<h3>Bestätigt<\/h3><ul><li><a href="\/notiz\?pfad=wiki%2Fconcepts%2Fcontext-engineering\.md" class="ingest-ref">Context Engineering<\/a><span>Kontext ist knapp<\/span>/);
    assert.ok(!page.includes('<h3>Dockt an</h3>'));
    assert.match(page, /Der Text dockt an 1 Seite an; das steht bei den Vorschlägen zum Abhaken\./);
    assert.match(page, /data-ingest-n>4<\/span>/);

    // Unter „Zu entscheiden“ tragen auch Relationen und Bestätigungen ihr Kennzeichen: Die Gruppe nennt es dort nicht.
    draft.items = [{ ...draft.items[2], default: false }, { id: 'b9', kind: 'bestaetigung', path: 'wiki/concepts/rag.md', title: 'RAG', claim: 'Stimmt', default: false }];
    page = await html(`/lesen/ingest/doc?id=${d.id}`);
    assert.match(page, /<span class="ingest-item-head"><span class="ingest-pill">Bestätigung<\/span><span class="ingest-item-title">RAG<\/span><span class="ingest-claim">Stimmt<\/span><\/span>/);
    assert.match(page, /<span class="ingest-item-head"><span class="ingest-pill">Relation<\/span><span class="ingest-item-title"><span class="ingest-rel" title="authored-by">verfasst von<\/span> Robert Glaser<\/span><\/span>/);
    assert.ok(!page.includes('ingest-routine'), 'nichts vorausgewählt: kein „Wird übernommen“');

    // Gar keine Vorschläge: nur die Source-Page.
    draft.items = [];
    page = await html(`/lesen/ingest/doc?id=${d.id}`);
    assert.match(page, /<p class="meta">Claude schlägt nichts über die Source-Page hinaus vor\.<\/p>/);
    assert.match(page, /<b data-ingest-sum>Nur die Source-Page<\/b>/);

    // Ein Feld, das der Browser beanstanden würde, steht von Anfang an offen da.
    draft.source.slug = 'Nicht Gültig';
    assert.match(await html(`/lesen/ingest/doc?id=${d.id}`), /<details class="ingest-source" open>/);
  });
});

test('Ingest: Claudes Text ist Fremdtext, kein HTML und keine javascript:-Links kommen durch', async () => {
  await withIngest(async ({ html, call, add, ingest }) => {
    const d = add('Böse');
    ingest.put(d.id, 'bereit', { draft: draftFor('Böse', { evil: true }) });
    for (const page of [await html(`/lesen/ingest/doc?id=${d.id}`), await html('/lesen/ingest')]) {
      assert.ok(!page.includes('<script>alert'), 'kein Skript');
      assert.ok(!/<img src=x/i.test(page), 'kein Bild mit onerror');
      assert.ok(!/href="javascript:/i.test(page), 'kein javascript:-Link');
      assert.ok(page.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'als Text sichtbar');
    }
    const api = await (await call(`/api/lesen/ingest/doc?id=${d.id}`)).json();
    assert.ok(api.draft.source.title.includes('<script>'), 'JSON trägt den Rohtext, die App maskiert selbst');
  });
});

test('Ingest: Übernehmen schickt gewählte Vorschläge und Felder, führt zum nächsten Entwurf und verlinkt die Source-Page', async () => {
  await withIngest(async ({ html, call, add, ingest, store }) => {
    const a = add('Erster');
    const b = add('Zweiter');
    ingest.put(b.id, 'bereit', { draft: draftFor('Zweiter') });
    ingest.put(a.id, 'bereit', { draft: draftFor('Erster') });
    const page = await html(`/lesen/ingest/doc?id=${a.id}`);
    const csrf = csrfFrom(page);
    const form = new URLSearchParams({ csrf, back: `/lesen/ingest/doc?id=${a.id}`, id: a.id, title: '  Erster, besser  ', summary: 'Kurz', tldr: 'Neu gefasst.', slug: 'erster-besser', tags: 'Agents, #memory, agents' });
    for (const id of ['v1', 's1', 'n1']) form.append('item', id);
    const res = await call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), `/lesen/ingest/doc?id=${b.id}`);
    const applied = ingest.calls.find((c) => c[0] === 'apply');
    assert.deepEqual(applied, ['apply', a.id, { items: ['v1', 's1', 'n1'], source: { title: 'Erster, besser', summary: 'Kurz', slug: 'erster-besser', tldr: 'Neu gefasst.', tags: ['agents', 'memory'] } }]);
    assert.equal(store.get(a.id).status, 'archiv');
    const next = await html(res.headers.get('location'));
    assert.match(next, /<span class="toast-text">Im Wiki: Erster, besser \+ 1 Seite, 1 verknüpft<\/span><a href="\/notiz\?pfad=wiki%2Fsources%2Ferster-besser\.md" class="toast-action">Source-Page öffnen<\/a>/);

    // Der letzte: zurück zur Übersicht; mit JavaScript als JSON samt Weiterleitung und Link.
    const json = await call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form: { csrf, id: b.id, back: `/lesen/ingest/doc?id=${b.id}` }, accept: 'application/json' });
    assert.equal(json.status, 200);
    const body = await json.json();
    assert.equal(body.redirect, '/lesen/ingest');
    assert.equal(body.link.href, '/notiz?pfad=wiki%2Fsources%2Fx.md');
    assert.deepEqual(ingest.calls.filter((c) => c[0] === 'apply').at(-1)[2].items, [], 'nichts abgehakt: nur die Source-Page');
  });
});

test('Ingest: unterbrochenes Übernehmen steht in der Prüfansicht, die Felder der schon geschriebenen Source-Page sind fest', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const a = add('Halb');
    // So hinterlässt der Dienst einen Abbruch: bereit, mit Fehler und dem Stand der Schritte.
    ingest.put(a.id, 'bereit', {
      draft: draftFor('Halb'),
      error: '"wiki/concepts/rag.md" wurde gerade anderweitig geändert. <b>x</b>',
      applied: { steps: ['raw', 'source'], items: {}, written: ['wiki/sources/halb-1234.md'], linked: [], raw: 'raw/halb.md', slug: 'halb-1234', source: 'wiki/sources/halb-1234.md' },
    });
    const page = await html(`/lesen/ingest/doc?id=${a.id}`);
    assert.match(page, /<section class="ingest-state" role="status"><p class="problem">Übernehmen unterbrochen: &quot;wiki\/concepts\/rag\.md&quot; wurde gerade anderweitig geändert\. &lt;b&gt;x&lt;\/b&gt;<\/p>/);
    assert.match(page, /Die Source-Page <a href="\/notiz\?pfad=wiki%2Fsources%2Fhalb-1234\.md">halb-1234<\/a> ist schon geschrieben/);
    for (const name of ['title', 'summary', 'tldr', 'tags', 'slug']) assert.match(page, new RegExp(`name="${name}"[^>]*readonly>`), `${name} schreibgeschützt`);
    assert.match(page, /<input type="text" name="slug" value="halb-1234"/, 'der Slug, den der Dienst festgelegt hat');
    assert.match(page, /<span class="ingest-source-edit">Ansehen<\/span><span class="ingest-source-meta"><span class="ingest-path">wiki\/sources\/<span data-ingest-echo="slug">halb-1234<\/span>\.md<\/span>/);

    // Nur die Rohquelle geschrieben: Hinweis ja, Felder noch frei.
    ingest.rows.get(a.id).applied = { steps: ['raw'], items: {}, written: [], linked: [], raw: 'raw/halb.md' };
    const early = await html(`/lesen/ingest/doc?id=${a.id}`);
    assert.match(early, /Übernehmen unterbrochen:[^]*Ein Teil ist schon geschrieben\./);
    assert.ok(!/name="title"[^>]*readonly/.test(early));
  });
});

test('Ingest: Fehler des Dienstes stehen als Meldung da, mit JavaScript als JSON mit Status', async () => {
  await withIngest(async ({ html, call, add, ingest }) => {
    const a = add('Hakt');
    ingest.put(a.id, 'bereit', { draft: draftFor('Hakt') });
    const csrf = csrfFrom(await html(`/lesen/ingest/doc?id=${a.id}`));
    ingest.state.failApply = new IngestError('Die Seite wiki/sources/hakt.md gibt es schon', 409);
    const res = await call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form: { csrf, id: a.id, back: `/lesen/ingest/doc?id=${a.id}` } });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), `/lesen/ingest/doc?id=${a.id}`);
    assert.match(await html(res.headers.get('location')), /class="toast error"[^>]*><span class="toast-text">Die Seite wiki\/sources\/hakt\.md gibt es schon<\/span>/);
    const json = await call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form: { csrf, id: a.id }, accept: 'application/json' });
    assert.equal(json.status, 409);
    assert.deepEqual(await json.json(), { error: 'action_failed', message: 'Die Seite wiki/sources/hakt.md gibt es schon' });
    const missing = await call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form: { csrf, id: 'gibt-es-nicht' }, accept: 'application/json' });
    assert.equal(missing.status, 404);
  });
});

test('Ingest: Entwerfen einzeln, neu (force) und für den ganzen Stapel', async () => {
  await withIngest(async ({ html, call, add, ingest }) => {
    const a = add('Eins');
    add('Zwei');
    add('Im Eingang', 'eingang');
    const csrf = csrfFrom(await html('/lesen/stapel'));
    const one = await call('/aktion/lesen/ingest/entwerfen', { method: 'POST', form: { csrf, id: a.id }, accept: 'application/json' });
    assert.equal((await one.json()).message, 'Wird entworfen: Eins');
    assert.deepEqual(ingest.calls.at(-1), ['request', [a.id], { origin: 'knopf', force: false }]);

    const stack = await call('/aktion/lesen/ingest/entwerfen', { method: 'POST', form: { csrf, stapel: '1', back: '/lesen/ingest' } });
    assert.equal(stack.status, 303);
    assert.equal(stack.headers.get('location'), '/lesen/ingest');
    assert.deepEqual(ingest.calls.at(-1), ['requestStack', { origin: 'knopf' }]);
    assert.match(await html('/lesen/ingest'), /<span class="toast-text">1 Text wird entworfen, einer nach dem anderen\.<\/span>/);
    const none = await call('/aktion/lesen/ingest/entwerfen', { method: 'POST', form: { csrf, stapel: '1' }, accept: 'application/json' });
    assert.equal((await none.json()).message, 'Nichts zu entwerfen: Jeder Text auf dem Stapel hat schon einen Entwurf.');

    ingest.rows.get(a.id).status = 'bereit';
    ingest.rows.get(a.id).draft = draftFor('Eins');
    const again = await call('/aktion/lesen/ingest/entwerfen', { method: 'POST', form: { csrf, id: a.id, force: '1', back: `/lesen/ingest/doc?id=${a.id}` } });
    assert.equal(again.headers.get('location'), `/lesen/ingest/doc?id=${a.id}`);
    assert.deepEqual(ingest.calls.at(-1), ['request', [a.id], { origin: 'knopf', force: true }]);
    // Die Prüfansicht zeigt jetzt den Stand und lädt sich neu, sobald er sich ändert.
    assert.match(await html(`/lesen/ingest/doc?id=${a.id}`), new RegExp(`<section class="ingest-state" data-ingest-watch="${a.id}" data-ingest-status="wartet" data-ingest-reload>`));
  });
});

test('Ingest: Ohne Wiki erledigen mit Rückgängig, Verwerfen führt aus der Prüfansicht weiter', async () => {
  await withIngest(async ({ html, call, add, ingest, store }) => {
    const a = add('Gelesen');
    const b = add('Danach');
    ingest.put(b.id, 'bereit', { draft: draftFor('Danach') });
    ingest.put(a.id, 'bereit', { draft: draftFor('Gelesen') });
    const csrf = csrfFrom(await html(`/lesen/ingest/doc?id=${a.id}`));
    const res = await call('/aktion/lesen/ingest/verwerfen', { method: 'POST', form: { csrf, id: a.id, done: '1', back: `/lesen/ingest/doc?id=${a.id}`, item: 'v1' }, accept: 'application/json' });
    const body = await res.json();
    assert.equal(body.message, 'Erledigt, ohne Wiki: Gelesen');
    assert.deepEqual(body.undo, { action: '/aktion/lesen/doc/status', fields: { id: a.id, status: 'stapel' } });
    assert.equal(body.redirect, `/lesen/ingest/doc?id=${b.id}`);
    assert.deepEqual(ingest.calls.at(-1), ['discard', a.id, { done: true }]);
    assert.equal(store.get(a.id).status, 'weg');

    const plain = await call('/aktion/lesen/ingest/verwerfen', { method: 'POST', form: { csrf, id: b.id, back: '/lesen/ingest' } });
    assert.equal(plain.headers.get('location'), '/lesen/ingest', 'aus der Übersicht bleibt es dort');
    assert.deepEqual(ingest.calls.at(-1), ['discard', b.id, { done: false }]);
    assert.match(await html('/lesen/ingest'), /<span class="toast-text">Entwurf verworfen: Danach<\/span>/);

    // Nach V oder „Ingest“ archiviert bzw. abgelegt, ohne Notiz: Rückgängig führt auf den Stapel,
    // im alten Status stünde der Text ohne Entwurf in keiner Liste mehr.
    for (const status of ['archiv', 'abgelegt']) {
      const put = add(`Nur ${status}`);
      store.setStatus(put.id, status);
      ingest.put(put.id, 'bereit', { draft: draftFor('Nur beim Ingest') });
      const gone = await (await call('/aktion/lesen/ingest/verwerfen', { method: 'POST', form: { csrf, id: put.id, done: '1', back: '/lesen/ingest' }, accept: 'application/json' })).json();
      assert.equal(store.get(put.id).status, 'weg');
      assert.deepEqual(gone.undo, { action: '/aktion/lesen/doc/status', fields: { id: put.id, status: 'stapel' } }, status);
    }

    // Liegt der Text schon im Vault, bleibt sein Status, ohne Rückgängig.
    const filed = add('Im Vault');
    ingest.inVault.add(filed.id);
    store.setStatus(filed.id, 'archiv');
    ingest.put(filed.id, 'bereit', { draft: draftFor('Im Vault') });
    const kept = await (await call('/aktion/lesen/ingest/verwerfen', { method: 'POST', form: { csrf, id: filed.id, done: '1', back: '/lesen/ingest' }, accept: 'application/json' })).json();
    assert.equal(kept.message, 'Erledigt, ohne Wiki: Im Vault');
    assert.equal(kept.undo, undefined);
    assert.equal(store.get(filed.id).status, 'archiv');
  });
});

test('Ingest: Stapel mit Abzeichen je Eintrag aus einer Abfrage, Leseansicht mit „Ingest prüfen“', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const ready = add('Bereit');
    const busy = add('Läuft');
    const failed = add('Kaputt');
    const none = add('Ohne');
    ingest.put(ready.id, 'bereit', { draft: draftFor('Bereit') });
    ingest.put(busy.id, 'entwirft');
    ingest.put(failed.id, 'fehler', { error: 'x' });
    const before = ingest.calls.filter((c) => c[0] === 'statusFor').length;
    const page = await html('/lesen/stapel');
    assert.equal(ingest.calls.filter((c) => c[0] === 'statusFor').length - before, 1, 'eine Abfrage für den ganzen Stapel');
    assert.match(page, new RegExp(`<a href="/lesen/ingest/doc\\?id=${ready.id}" class="ingest-badge is-ready" data-ingest-badge="${ready.id}" data-ingest-status="bereit">Ingest bereit<span class="sr-only">: Bereit</span></a>`));
    assert.match(page, new RegExp(`<span class="ingest-badge is-busy" data-ingest-badge="${busy.id}" data-ingest-status="entwirft" data-ingest-watch="${busy.id}">wird entworfen…</span>`));
    assert.match(page, new RegExp(`class="ingest-badge is-failed" data-ingest-badge="${failed.id}" data-ingest-status="fehler">Ingest-Fehler`));
    assert.match(page, new RegExp(`<form method="post" action="/aktion/lesen/ingest/entwerfen" class="act ingest-badge-form" data-ingest-badge="${none.id}" data-ingest-status="">[^]*?name="id" value="${none.id}"><button type="submit" class="btn quiet">Ingest entwerfen<span class="sr-only">: Ohne</span></button></form>`));
    assert.match(page, /<script src="\/static\/lesen-ingest\.js\?v=[^"]+" defer><\/script>/);
    noInline(page);

    const json = await (await fetchJson(html, '/api/lesen/stapel'));
    assert.equal(json.ingest, true);
    assert.deepEqual(Object.fromEntries(json.items.map((i) => [i.title, i.ingest])), { Bereit: 'bereit', Läuft: 'entwirft', Kaputt: 'fehler', Ohne: null });

    assert.match(await html(`/lesen/doc?id=${ready.id}`), new RegExp(`<div class="lesen-decide">\\s*<a href="/lesen/ingest/doc\\?id=${ready.id}" class="ingest-badge is-ready"[^>]*>Ingest prüfen</a>`));
    // Ohne Entwurf kein eigenes Abzeichen „Ingest entwerfen“ in der Leseansicht: Das macht V nach dem
    // Lesen (Notiz und Entwurf; mit Lesestapel-Notizen heißt der Knopf so).
    assert.doesNotMatch(await html(`/lesen/doc?id=${none.id}`), /action="\/aktion\/lesen\/ingest\/entwerfen"/);
  });
});

/** JSON über dieselbe Sitzung (`html` holt den Text). */
const fetchJson = async (html, path) => JSON.parse(await html(path));

test('Ingest: Live-Stand und App-JSON', async () => {
  await withIngest(async ({ call, add, ingest }) => {
    const a = add('Bereit');
    const b = add('Läuft');
    const c = add('Ohne');
    ingest.put(a.id, 'bereit', { draft: draftFor('Bereit') });
    ingest.put(b.id, 'wartet');
    const stand = await call(`/lesen/ingest/stand?ids=${a.id},${b.id},${c.id}&back=/lesen/stapel`);
    assert.equal(stand.headers.get('cache-control'), 'no-store');
    const s = await stand.json();
    assert.deepEqual(s.counts, { wartet: 1, entwirft: 0, bereit: 1, fehler: 0 });
    assert.deepEqual(s.items.map((i) => [i.title, i.status, i.busy]), [['Bereit', 'bereit', false], ['Läuft', 'wartet', true], ['Ohne', null, false]]);
    assert.match(s.items[0].badge, /class="ingest-badge is-ready"/);
    assert.match(s.items[2].badge, /<input type="hidden" name="back" value="\/lesen\/stapel">/);
    // Aus der Leseansicht heißt das fertige Abzeichen wie dort „Ingest prüfen“, sonst benennt der Austausch es um.
    const fromDoc = await (await call(`/lesen/ingest/stand?ids=${a.id}&back=/lesen/doc`)).json();
    assert.match(fromDoc.items[0].badge, /class="ingest-badge is-ready"[^>]*>Ingest prüfen<span class="sr-only">: Bereit<\/span><\/a>/);
    const all = await (await call('/lesen/ingest/stand')).json();
    assert.deepEqual(all.items.map((i) => i.id).sort(), [a.id, b.id].sort(), 'ohne ids: alle offenen');

    const list = await (await call('/api/lesen/ingest')).json();
    assert.equal(list.enabled, true);
    assert.equal(list.available, true);
    assert.equal(list.openOnStack, 1);
    assert.deepEqual(list.ready.map((e) => [e.id, e.title, e.tallyLabel, e.kernaussagen.length]), [[a.id, 'Bereit', '1 Verknüpfung · 1 Bestätigung · 1 Synthese · 1 Synthese-Ergänzung · 1 Frage · 1 neue Seite · 1 Relation', 4]]);
    // Für die Karten der App: was neu ist, Widersprüche, Bestätigungen, Andocken, offene Vorschläge.
    assert.deepEqual(list.ready[0].digest, { neu: 1, widerspricht: 1, bestaetigt: 1, docktAn: 1, offen: 4 });
    assert.equal(list.ready[0].neu.length, 1);
    assert.deepEqual(list.busy.map((e) => [e.id, e.label]), [[b.id, 'Wartet auf den Nachtlauf']]);
    assert.equal(list.actions.apply, '/aktion/lesen/ingest/uebernehmen');

    const doc = await (await call(`/api/lesen/ingest/doc?id=${a.id}`)).json();
    assert.deepEqual(doc.groups.map((g) => [g.key, g.items.map((i) => i.id)]), [['verknuepfen', ['v1']], ['bestaetigung', ['b1']], ['synthese', ['s1', 'q1', 'e1']], ['neu', ['n1']], ['relation', ['r1']]]);
    assert.deepEqual(doc.selected, ['v1', 'b1', 'r1']);
    assert.equal(doc.draft.source.slug, 'glaser-agenten-gedaechtnis');
    assert.equal(doc.position, 1);
    assert.equal((await call('/api/lesen/ingest/doc?id=nix')).status, 404);
  });
});

test('Ingest: Prüfansicht ohne bereiten Entwurf zeigt den Stand, unbekannte Texte 404, Skript wird ausgeliefert', async () => {
  await withIngest(async ({ call, html, add, ingest }) => {
    const a = add('Ohne Entwurf');
    let page = await html(`/lesen/ingest/doc?id=${a.id}`);
    assert.match(page, /Für diesen Text gibt es noch keinen Entwurf\./);
    assert.match(page, /<button type="submit" class="btn primary">Ingest entwerfen<\/button>/);
    ingest.put(a.id, 'fehler', { error: 'Zeitüberschreitung' });
    page = await html(`/lesen/ingest/doc?id=${a.id}`);
    assert.match(page, /<p class="problem">Zeitüberschreitung<\/p>[^]*Erneut entwerfen/);
    ingest.put(a.id, 'uebernommen', { applied: { source: 'wiki/sources/ohne.md' } });
    assert.match(await html(`/lesen/ingest/doc?id=${a.id}`), /<a href="\/notiz\?pfad=wiki%2Fsources%2Fohne\.md" class="btn">Source-Page öffnen<\/a>/);
    assert.equal((await call('/lesen/ingest/doc?id=gibt-es-nicht')).status, 404);
    const js = await call('/static/lesen-ingest.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
  });
});

test('Ingest: „Ganzen Stapel entwerfen“ zählt wie der Dienst – ohne Entwurf und fehlgeschlagen, nicht verworfen', async () => {
  await withIngest(async ({ html, call, add, ingest }) => {
    add('Ohne');
    const f = add('Fehlgeschlagen');
    const v = add('Verworfen');
    const w = add('Auch verworfen');
    const r = add('Bereit');
    ingest.put(f.id, 'fehler', { error: 'x' });
    ingest.put(v.id, 'verworfen');
    ingest.put(w.id, 'verworfen');
    ingest.put(r.id, 'bereit', { draft: draftFor('Bereit') });
    assert.match(await html('/lesen/ingest'), /2 Texte auf dem Stapel haben noch keinen fertigen Entwurf\./);
    assert.equal((await (await call('/api/lesen/ingest')).json()).openOnStack, 2);
    const csrf = csrfFrom(await html('/lesen/ingest'));
    const res = await call('/aktion/lesen/ingest/entwerfen', { method: 'POST', form: { csrf, stapel: '1' }, accept: 'application/json' });
    assert.equal((await res.json()).count, 2, 'der Knopf verspricht, was der Dienst anstößt');
    assert.equal(ingest.rows.get(v.id).status, 'verworfen');
  });
});

test('Ingest: Prüfansicht öffnet bestehende Seiten über ein Symbol neben dem Häkchen statt „Seite ansehen“, Neues ohne Link', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const d = add('Kompakt');
    const draft = draftFor('Kompakt');
    draft.items.push({ id: 'r2', kind: 'relation', type: 'related-to', to: 'wiki/concepts/rag.md', title: 'RAG', default: true });
    ingest.put(d.id, 'bereit', { draft });
    const page = await html(`/lesen/ingest/doc?id=${d.id}`);
    assert.ok(!/>Seite ansehen/.test(page), 'kein eigener Link je Karte');
    assert.ok(!page.includes('ingest-open'));
    const item = (id) => page.match(new RegExp(`<li class="ingest-item[^"]*" data-item="${id}">[^]*?</li>`))[0];
    const openLink = (path) => new RegExp(`<a href="\\/notiz\\?pfad=${path}" class="ingest-item-open"[^>]*>↗<\\/a><label class="ingest-pick">`);
    assert.match(item('v1'), openLink('wiki%2Fconcepts%2Fcontext-engineering\\.md'));
    assert.match(item('v1'), /<span class="ingest-item-head"><span class="ingest-pill">Konzept<\/span><span class="ingest-item-title">Context Engineering<\/span><\/span><span class="ingest-why">Kernthema<\/span>/);
    assert.match(item('b1'), openLink('wiki%2Fconcepts%2Fcontext-engineering\\.md'));
    assert.match(item('b1'), /<span class="ingest-item-title">Context Engineering<\/span><span class="ingest-claim">Kontext ist knapp<\/span>/);
    assert.match(item('r2'), openLink('wiki%2Fconcepts%2Frag\\.md'));
    assert.match(item('r2'), /verwandt mit<\/span> RAG<\/span>/);
    // Im <label> steht kein Link: ein Tipp auf den Titel schaltet nur das Häkchen.
    for (const id of ['v1', 'b1', 'r2']) assert.ok(!item(id).match(/<label[^]*<\/label>/)[0].includes('<a '), `${id}: Link außerhalb des Labels`);
    // Robert Glaser entsteht erst mit diesem Entwurf: weder als neue Seite noch als Ziel der Relation ein Link.
    assert.ok(!item('n1').includes('ingest-item-open'), 'neue Seite ohne Link');
    assert.match(item('r1'), /verfasst von<\/span> Robert Glaser<\/span>/);
    // Der Titel steht im <label>, die Häkchen bleiben dort.
    assert.match(item('v1'), /<label class="ingest-pick"><input type="checkbox" name="item" value="v1" checked>/);
  });
});

test('Ingest: Wikilinks in Digest, Hinweisen und Vorschau werden Links mit Titel, Unbekanntes lesbarer Text', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const d = add('Verweise');
    const draft = draftFor('Verweise');
    draft.digest.neu = ['Ergänzt [[claude-code]] und [[gibt-es-nicht-im-wiki]]', 'Code bleibt: `[[rag]]`'];
    draft.source.body = 'Siehe [[context-engineering]], [[rag|Retrieval]] und [[gedaechtnis-vs-rag]].\n\n```\n[[rag]]\n```\n\n| Seite | Rolle |\n|---|---|\n| [[rag]] | Gegenpol |';
    // `links` des Dienstes hat Vorrang: hier mit eigenem Titel für claude-code.
    ingest.put(d.id, 'bereit', { draft, links: { 'claude-code': { path: 'wiki/entities/claude-code.md', title: 'Claude Code (CLI)' } } });
    const page = await html(`/lesen/ingest/doc?id=${d.id}`);
    const re = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const link = (path, label) => `<a href="${re(`/notiz?pfad=${encodeURIComponent(path)}`)}" class="wikilink" title="${re(path)}">${re(label)}</a>`;
    // Hinweis des Dienstes: `Widerspruch zu [[rag]]`
    assert.match(page, new RegExp(`<ul class="ingest-hinweise"><li>Widerspruch zu ${link('wiki/concepts/rag.md', 'RAG')} – Auflösung per /wiki-lint</li>`));
    assert.match(page, new RegExp(`<li>Ergänzt ${link('wiki/entities/claude-code.md', 'Claude Code (CLI)')} und gibt es nicht im wiki</li>`));
    assert.match(page, /<li>Code bleibt: <code>\[\[rag\]\]<\/code><\/li>/);
    assert.match(page, new RegExp(link('wiki/concepts/context-engineering.md', 'Context Engineering')));
    assert.match(page, new RegExp(link('wiki/concepts/rag.md', 'Retrieval')), 'eigene Anzeige bleibt');
    assert.match(page, /und Gedächtnis statt RAG\?\.<\/p>/, 'neue Seite: ihr Titel als Text');
    assert.ok(!page.includes('(fehlt)'), 'nichts als fehlend markiert');
    assert.ok(!/\[\[/.test(page.replace(/<code[^>]*>[^]*?<\/code>/g, '')), 'keine rohen Wikilinks außerhalb von Code');
    assert.match(page, /<pre><code[^>]*>\[\[rag\]\]/, 'im Codeblock unverändert');
    assert.match(page, new RegExp(`<td>${link('wiki/concepts/rag.md', 'RAG')}</td>\\s*<td>Gegenpol</td>`), 'in Tabellen bleibt die Spalte heil');
  });
});

test('Ingest: Live-Stand gibt den Abzeichen die Rücksprung-Adresse samt Query', async () => {
  assert.deepEqual(standBack('/lesen/doc?id=abc'), { back: '/lesen/doc?id=abc', path: '/lesen/doc' });
  assert.deepEqual(standBack('/lesen/stapel'), { back: '/lesen/stapel', path: '/lesen/stapel' });
  for (const bad of ['//evil.test/lesen/x', 'https://evil.test/lesen/doc', '/notiz?pfad=x', '/lesen/../aktion', null]) assert.equal(standBack(bad).back, '/lesen/stapel', String(bad));
  await withIngest(async ({ call, add, ingest }) => {
    const a = add('Ohne');
    const b = add('Bereit');
    ingest.put(b.id, 'bereit', { draft: draftFor('Bereit') });
    const back = `/lesen/doc?id=${a.id}`;
    const s = await (await call(`/lesen/ingest/stand?ids=${a.id},${b.id}&back=${encodeURIComponent(back)}`)).json();
    assert.match(s.items[0].badge, new RegExp(`<input type="hidden" name="back" value="/lesen/doc\\?id=${a.id}">`));
    assert.match(s.items[1].badge, />Ingest prüfen</, 'Leseansicht erkannt, auch mit Query');
  });
  // Die Seite schickt ihre ganze Adresse mit.
  const js = readFileSync(new URL('../src/web/static/lesen-ingest.js', import.meta.url), 'utf8');
  assert.match(js, /back: location\.pathname \+ location\.search/);
});

test('Ingest: Meldung nach dem Übernehmen zählt Bestätigungen getrennt, wenn der Dienst sie liefert', async () => {
  const r = { source: 'wiki/sources/a.md', written: ['wiki/sources/a.md', 'wiki/concepts/neu.md', 'wiki/log.md'], linked: ['wiki/concepts/x.md', 'wiki/concepts/y.md'] };
  assert.equal(appliedMessage('A', r), 'Im Wiki: A + 1 Seite, 2 verknüpft', 'ältere Fassung ohne `confirmed`: wie bisher');
  assert.equal(appliedMessage('A', { ...r, linked: ['wiki/concepts/x.md'], confirmed: ['wiki/concepts/y.md', 'wiki/concepts/z.md'] }), 'Im Wiki: A + 1 Seite, 1 verknüpft, 2 bestätigt');
  assert.equal(appliedMessage('A', { ...r, linked: [], confirmed: ['wiki/concepts/y.md'] }), 'Im Wiki: A + 1 Seite, 1 bestätigt');
  assert.equal(appliedMessage('A', { ...r, confirmed: [] }), 'Im Wiki: A + 1 Seite, 2 verknüpft');
  await withIngest(async ({ html, call, add, ingest }) => {
    const a = add('Bestätigt');
    ingest.put(a.id, 'bereit', { draft: draftFor('Bestätigt') });
    ingest.state.applyExtra = { linked: [], confirmed: ['wiki/concepts/context-engineering.md'] };
    const csrf = csrfFrom(await html(`/lesen/ingest/doc?id=${a.id}`));
    const res = await call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form: { csrf, id: a.id, back: `/lesen/ingest/doc?id=${a.id}` }, accept: 'application/json' });
    assert.equal((await res.json()).message, 'Im Wiki: Bestätigt + 1 Seite, 1 bestätigt');
  });
});

test('Ingest: vom Dienst verworfener Entwurf (schon im Wiki) nennt den Grund statt „Ingest entwerfen“', async () => {
  await withIngest(async ({ html, add, ingest }) => {
    const d = add('Schon drin');
    ingest.put(d.id, 'verworfen', { error: 'Schon im Wiki (ingest: 2026-10-20) – kein Entwurf' });
    const page = await html(`/lesen/ingest/doc?id=${d.id}`);
    assert.match(page, /<p class="notice">Schon im Wiki \(ingest: 2026-10-20\) – kein Entwurf<\/p>/);
    assert.ok(!page.includes('>Ingest entwerfen<'));
  });
});

test('Ingest: App-JSON trägt Claudes Texte als Baum, den Abbruch, die Verfügbarkeit und Texte ohne Entwurf', async () => {
  await withIngest(async ({ html, call, add, ingest }) => {
    const r = add('Bereit');
    const b = add('Läuft');
    const f = add('Kaputt');
    const halb = add('Halb');
    const ohne = add('Ohne Entwurf');
    const draft = draftFor('Bereit');
    draft.digest.neu = ['Ergänzt [[claude-code]] und [[gibt-es-nicht-im-wiki]]'];
    ingest.put(r.id, 'bereit', { draft, drafted_at: '2026-10-25T02:10:00Z' });
    ingest.put(b.id, 'entwirft', { origin: 'knopf' });
    ingest.put(f.id, 'fehler', { error: 'Claude hat nicht geantwortet' });
    ingest.put(halb.id, 'bereit', {
      draft: draftFor('Halb'),
      error: '"wiki/concepts/rag.md" wurde gerade anderweitig geändert.',
      applied: { steps: ['raw', 'source'], items: {}, written: ['wiki/sources/halb-1234.md'], linked: [], raw: 'raw/halb.md', slug: 'halb-1234', source: 'wiki/sources/halb-1234.md' },
    });

    const list = keep('lesen-ingest', await (await call('/api/lesen/ingest')).json());
    const card = list.ready.find((e) => e.id === r.id);
    assert.equal(card.kern.length, 3, 'drei Kernaussagen als Baum für die Karte');
    assert.deepEqual(card.kern[0], [{ type: 'text', text: 'Erste Aussage über ' }, { type: 'bold', children: [{ type: 'text', text: 'Bereit' }] }]);
    assert.deepEqual(list.failed.map((e) => [e.id, e.error]), [[f.id, 'Claude hat nicht geantwortet']]);

    const doc = keep('lesen-ingest-doc', await (await call(`/api/lesen/ingest/doc?id=${r.id}`)).json());
    assert.equal(doc.available, true);
    assert.equal(doc.error, null);
    const v = doc.view;
    // Wikilinks: bekannte Seite als Link mit Titel, unbekannte als lesbarer Text.
    assert.deepEqual(v.neu[0].map((n) => [n.type, n.text, n.path ?? null]), [['text', 'Ergänzt ', null], ['wikilink', 'Claude Code', 'wiki/entities/claude-code.md'], ['text', ' und gibt es nicht im wiki', null]]);
    assert.deepEqual(v.widerspricht.map((c) => [c.path, c.title, c.vorschlag?.[0]?.text]), [['wiki/concepts/rag.md', 'RAG', 'Als Gegenposition aufnehmen']]);
    assert.equal(v.source.slug, 'glaser-agenten-gedaechtnis');
    assert.equal(v.source.confidenceLabel, 'mittel');
    assert.equal(v.source.locked, false);
    assert.equal(v.source.body[0].type, 'heading');
    assert.ok(v.source.body.some((blk) => blk.type === 'paragraph' && blk.content.some((n) => n.type === 'wikilink' && n.path === 'wiki/concepts/context-engineering.md')));
    const item = (id) => v.items.find((i) => i.id === id);
    assert.deepEqual([item('v1').label, item('v1').title, item('v1').open], ['Konzept', 'Context Engineering', 'wiki/concepts/context-engineering.md']);
    assert.deepEqual([item('r1').relation, item('r1').open], ['verfasst von', null], 'Relation auf eine neue Seite: kein Link');
    assert.deepEqual([item('s1').label, item('s1').slug, item('s1').beteiligte], ['Synthese · Vergleich', 'gedaechtnis-vs-rag', [{ path: 'wiki/concepts/rag.md', title: 'RAG' }]]);
    assert.equal(item('s1').body[0].type, 'paragraph');
    // Ergänzung einer bestehenden Synthese: Kennzeichen, Titel der Synthese, Öffnen, Text als Baum.
    assert.deepEqual([item('e1').kind, item('e1').action, item('e1').label, item('e1').title, item('e1').open, item('e1').slug], ['synthesis', 'ergaenzen', 'Synthese ergänzen', 'Gedächtnis und Kontext', 'wiki/synthesis/gedaechtnis-und-kontext.md', null]);
    assert.ok(item('e1').body[0].content.some((n) => n.type === 'wikilink' && n.path === 'wiki/concepts/context-engineering.md'));
    assert.deepEqual(doc.groups.find((g) => g.key === 'synthese').items.map((i) => [i.id, i.label]), [['s1', 'Synthese · Vergleich'], ['q1', 'Frage'], ['e1', 'Synthese ergänzen']]);
    assert.deepEqual([doc.ingest.tally.ergaenzung, doc.ingest.offerLabel], [1, 'Synthese angeboten']);
    assert.equal(doc.links['context-engineering'].path, 'wiki/concepts/context-engineering.md');
    assert.equal(v.halted, null);

    const halted = keep('lesen-ingest-doc-halb', await (await call(`/api/lesen/ingest/doc?id=${halb.id}`)).json());
    assert.deepEqual(halted.view.halted, { message: '"wiki/concepts/rag.md" wurde gerade anderweitig geändert.', source: 'wiki/sources/halb-1234.md' });
    assert.deepEqual([halted.view.source.slug, halted.view.source.locked, halted.view.source.slugLocked], ['halb-1234', true, true]);
    assert.equal(halted.ingest.error, null, 'bereit bleibt bereit; der Abbruch steht unter `error` und `view.halted`');

    const busy = keep('lesen-ingest-doc-wartet', await (await call(`/api/lesen/ingest/doc?id=${b.id}`)).json());
    assert.deepEqual([busy.ingest.status, busy.view], ['entwirft', null]);
    const none = keep('lesen-ingest-doc-ohne', await (await call(`/api/lesen/ingest/doc?id=${ohne.id}`)).json());
    assert.deepEqual([none.ingest.status, none.ingest.title, none.view, none.groups], [null, 'Ohne Entwurf', null, []]);
    assert.equal((await call('/api/lesen/ingest/doc?id=gibt-es-nicht')).status, 404);

    const stapel = keep('lesen-stapel-ingest', await fetchJson(html, '/api/lesen/stapel'));
    assert.equal(stapel.ingestAvailable, true);
    keep('lesen-doc-ingest', await fetchJson(html, `/api/lesen/doc?id=${r.id}`));

    // Aktionen, wie die App sie schickt (Geräte-Token braucht kein CSRF; hier die Sitzung mit CSRF).
    const csrf = csrfFrom(await html(`/lesen/ingest/doc?id=${r.id}`));
    const post = async (path, form) => (await call(path, { method: 'POST', form, accept: 'application/json' })).json();
    keep('lesen-ingest-aktion-entwerfen', await post('/aktion/lesen/ingest/entwerfen', { csrf, id: ohne.id }));
    keep('lesen-ingest-aktion-stapel', await post('/aktion/lesen/ingest/entwerfen', { csrf, stapel: '1' }));
    const form = new URLSearchParams({ csrf, id: r.id, back: `/lesen/ingest/doc?id=${r.id}`, title: 'Bereit', summary: 'Kurz', slug: 'bereit', tags: 'agents, memory' });
    for (const id of ['v1', 'b1', 'n1', 'e1']) form.append('item', id);
    const applied = keep('lesen-ingest-aktion-uebernehmen', await (await call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form, accept: 'application/json' })).json());
    assert.deepEqual([applied.link.href, applied.redirect], ['/notiz?pfad=wiki%2Fsources%2Fbereit.md', `/lesen/ingest/doc?id=${halb.id}`]);
    assert.equal(applied.message, 'Im Wiki: Bereit + 1 Seite, 1 verknüpft, 1 Synthese ergänzt');
    assert.deepEqual(applied.result.extended, ['wiki/synthesis/gedaechtnis-und-kontext.md']);
    const done = keep('lesen-ingest-aktion-erledigt', await post('/aktion/lesen/ingest/verwerfen', { csrf, id: halb.id, done: '1', back: `/lesen/ingest/doc?id=${halb.id}` }));
    assert.equal(done.undo.action, '/aktion/lesen/doc/status');
    ingest.state.failApply = new IngestError('Die Seite wiki/sources/hakt.md gibt es schon', 409);
    ingest.put(halb.id, 'bereit', { draft: draftFor('Halb') });
    keep('lesen-ingest-aktion-fehler', await post('/aktion/lesen/ingest/uebernehmen', { csrf, id: halb.id }));
  });
  await withIngest(
    async ({ call, add }) => {
      add('Ohne Claude');
      const off = keep('lesen-ingest-ohne-claude', await (await call('/api/lesen/ingest')).json());
      assert.deepEqual([off.available, off.reason], [false, 'Kein Token']);
    },
    { available: { ok: false, reason: 'Kein Token' } },
  );
  await withIngest(async ({ call }) => keep('lesen-ingest-aus', await (await call('/api/lesen/ingest')).json()), { ingest: false });
});

test('Ingest: „Synthese ergänzen“ steht bei den Synthesen, mit Öffnen-Symbol, Ziel und aufklappbarem Text; Zeile und Meldung zählen es', async () => {
  assert.equal(kindLabel({ kind: 'synthesis', action: 'ergaenzen', art: 'vergleich' }), 'Synthese ergänzen');
  assert.deepEqual(groupItems([{ id: 'e1', kind: 'synthesis', action: 'ergaenzen' }]).map((g) => g.key), ['synthese']);
  const only = tally({ items: [{ id: 'e1', kind: 'synthesis', action: 'ergaenzen' }, { id: 'e2', kind: 'synthesis', action: 'ergaenzen' }] });
  assert.deepEqual([tallyLabel(only), offerLabel(only)], ['2 Synthese-Ergänzungen', 'Ergänzungen angeboten']);
  assert.equal(offerLabel(tally({ items: [] })), null);
  const r = { source: 'wiki/sources/a.md', written: ['wiki/sources/a.md'], linked: [], confirmed: [] };
  assert.equal(appliedMessage('A', { ...r, extended: ['wiki/synthesis/x.md'] }), 'Im Wiki: A, 1 Synthese ergänzt');
  assert.equal(appliedMessage('A', { ...r, linked: ['wiki/concepts/y.md'], extended: ['wiki/synthesis/x.md', 'wiki/synthesis/z.md'] }), 'Im Wiki: A, 1 verknüpft, 2 Synthesen ergänzt');
  assert.equal(appliedMessage('A', r), 'Im Wiki: A', 'ältere Fassung ohne `extended`');

  await withIngest(async ({ html, add, ingest }) => {
    const d = add('Ergänzt');
    const draft = draftFor('Ergänzt');
    ingest.put(d.id, 'bereit', { draft });
    const page = await html(`/lesen/ingest/doc?id=${d.id}`);
    noInline(page);
    const item = page.match(/<li class="ingest-item[^"]*" data-item="e1">[^]*?<\/li>/)[0];
    assert.match(item, /^<li class="ingest-item is-pending is-featured has-open" data-item="e1">/);
    assert.match(item, /<a href="\/notiz\?pfad=wiki%2Fsynthesis%2Fgedaechtnis-und-kontext\.md" class="ingest-item-open" title="Seite öffnen" aria-label="„Gedächtnis und Kontext“ öffnen">↗<\/a><div class="ingest-pick">/);
    assert.match(item, /<span class="ingest-item-head"><span class="ingest-pill is-offer">Synthese ergänzen<\/span><span class="ingest-item-title">Gedächtnis und Kontext<\/span><\/span><span class="ingest-why">Neuer Beleg für die Synthese<\/span><span class="ingest-path">ergänzt: gedaechtnis-und-kontext<\/span>/);
    assert.ok(!item.match(/<label[^]*<\/label>/)[0].includes('<a '), 'Link außerhalb des Labels');
    assert.match(item, /<details class="ingest-body"><summary>Was ergänzt wird<\/summary><div class="md ingest-md"><p>Der Text <strong>stützt<\/strong> die These mit <a href="\/notiz\?pfad=wiki%2Fconcepts%2Fcontext-engineering\.md" class="wikilink"/);

    // Zeile der Übersicht: die Ergänzung zählt als Vorschlag, über den zu entscheiden ist; was genau, steht im Tooltip.
    draft.items = draft.items.filter((i) => ['v1', 'e1'].includes(i.id));
    const row = (await html('/lesen/ingest')).match(/<li class="ingest-zeile"[^]*?<\/li>/)[0];
    assert.match(row, /title="1 Verknüpfung · 1 Synthese-Ergänzung">Ergänzt<\/a>/);
    assert.match(row, />2 Vorschläge · 1 zu entscheiden</);
  });
});

test('Ingest: Einpflanzen nach dem Übernehmen in Übersicht, Prüfansicht, Live-Stand und App-JSON', async () => {
  await withIngest(
    async ({ call, html, add, ingest, planter }) => {
      const busy = add('Läuft gerade');
      const failed = add('Ging schief');
      const done = add('Ist drin');
      const older = add('Von früher');
      const finished = new Date(Date.now() - 3_600_000).toISOString();
      ingest.put(busy.id, 'uebernommen', { applied: { source: 'wiki/sources/laeuft.md', plant: { status: 'laeuft' } } });
      ingest.put(failed.id, 'uebernommen', { applied: { source: 'wiki/sources/schief.md', plant: { status: 'fehler', error: `Usage limit ${EVIL}` } } });
      ingest.put(done.id, 'uebernommen', {
        applied: { source: 'wiki/sources/drin.md', plant: { status: 'fertig', finished_at: finished, summary: `**Backpressure** bekommt einen Satz ${EVIL}`, changed: [{ path: 'wiki/concepts/backpressure.md', was: 'ein Satz' }, { path: '../etc/passwd', was: 'x' }], open: ['Spannung auflösen'] } },
      });
      ingest.put(older.id, 'uebernommen', { applied: { source: 'wiki/sources/frueher.md' } });

      const page = await html('/lesen/ingest');
      noInline(page);
      assert.ok(!page.includes('<script>alert'), 'Fremdtext bleibt Text');
      const section = page.match(/<section class="ingest-planting"[^]*?<\/section>/)[0];
      assert.match(section, /<h2 id="ingest-einpflanzen">Einpflanzen <span class="hint">3<\/span><\/h2>/);
      assert.match(section, new RegExp(`data-ingest-watch="${busy.id}" data-ingest-plant data-ingest-status="laeuft"`));
      assert.match(section, /Claude pflanzt die Quelle in die Seiten ein/);
      assert.match(section, /Einpflanzen fehlgeschlagen: Usage limit &lt;script&gt;/);
      assert.match(section, /<button type="submit" class="btn">Erneut einpflanzen<\/button>/);
      assert.match(section, /Eingepflanzt in 1 Seite<\/span><span class="meta">backpressure<\/span>/);
      assert.ok(!section.includes('Von früher'), 'ohne Einpflanzen nicht in der Liste');

      let review = await html(`/lesen/ingest/doc?id=${done.id}`);
      noInline(review);
      assert.match(review, /<b>Eingepflanzt in 1 Seite<\/b>/);
      assert.match(review, /<a href="\/notiz\?pfad=wiki%2Fconcepts%2Fbackpressure\.md" class="ingest-ref">backpressure<\/a> – ein Satz/);
      assert.ok(!review.includes('passwd'));
      assert.match(review, /Offen für dich:[^]*Spannung auflösen/);
      assert.match(review, /Noch einmal einpflanzen/);
      review = await html(`/lesen/ingest/doc?id=${busy.id}`);
      assert.match(review, new RegExp(`data-ingest-watch="${busy.id}" data-ingest-plant data-ingest-status="laeuft" data-ingest-reload`));
      review = await html(`/lesen/ingest/doc?id=${older.id}`);
      assert.match(review, /<button type="submit" class="btn">Jetzt einpflanzen<\/button>/);

      const csrf = csrfFrom(review);
      const res = await call('/aktion/lesen/ingest/einpflanzen', { method: 'POST', form: { csrf, id: older.id, back: `/lesen/ingest/doc?id=${older.id}` }, accept: 'application/json' });
      assert.equal(res.status, 200);
      assert.match((await res.json()).message, /^Wird eingepflanzt: Von früher/);
      assert.deepEqual(planter.calls, [older.id]);

      const stand = await (await call(`/lesen/ingest/stand?ids=${busy.id},${older.id}`)).json();
      assert.deepEqual(stand.items.map((i) => [i.status, i.plant]), [['uebernommen', 'laeuft'], ['uebernommen', 'wartet']]);

      const api = keep('lesen-ingest-einpflanzen', await (await call('/api/lesen/ingest')).json());
      assert.equal(api.plantAvailable, true);
      assert.equal(api.actions.plant, '/aktion/lesen/ingest/einpflanzen');
      assert.deepEqual(api.planting.map((e) => e.plant.status).sort(), ['fehler', 'fertig', 'laeuft', 'wartet']);
      const fertig = api.planting.find((e) => e.id === done.id).plant;
      assert.deepEqual(fertig.changed, [{ path: 'wiki/concepts/backpressure.md', title: 'backpressure', was: 'ein Satz' }]);
      assert.equal(fertig.label, 'Eingepflanzt in 1 Seite');
    },
    { plant: true },
  );
});

test('Ingest: Übernehmen erst, wenn über jeden offenen Vorschlag entschieden ist', async () => {
  await withIngest(async ({ html, call, add, ingest }) => {
    const a = add('Offen');
    ingest.put(a.id, 'bereit', { draft: draftFor('Offen') });
    const page = await html(`/lesen/ingest/doc?id=${a.id}`);
    const csrf = csrfFrom(page);
    assert.match(page, /<input type="hidden" name="pruefung" value="1">/);
    const send = (more) => call('/aktion/lesen/ingest/uebernehmen', { method: 'POST', form: { csrf, id: a.id, pruefung: '1', item: 'v1', ...more }, accept: 'application/json' });
    const applies = () => ingest.calls.filter((c) => c[0] === 'apply');
    const halted = await send({ 'wahl-s1': 'aufnehmen', 'wahl-q1': 'weglassen', 'wahl-e1': 'vielleicht' });
    assert.equal(halted.status, 409);
    assert.match(JSON.stringify(await halted.json()), /2 Vorschläge sind noch offen/);
    assert.equal(applies().length, 0, 'nichts geschrieben');
    const done = await send({ 'wahl-s1': 'aufnehmen', 'wahl-q1': 'weglassen', 'wahl-e1': 'weglassen', 'wahl-n1': 'aufnehmen' });
    assert.equal(done.status, 200);
    assert.deepEqual(applies()[0][2].items, ['v1', 's1', 'n1']);
  });
});
