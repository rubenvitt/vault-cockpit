import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/http/app.js';
import { createWebHttp } from '../src/web/http.js';
import { createCookieSigner } from '../src/web/session.js';
import { createSettingsStore } from '../src/cockpit/settings.js';
import { createTokenStore } from '../src/cockpit/tokens.js';
import { openIndex, buildIndex } from '../src/vault/index.js';
import { createEditor } from '../src/vault/edit.js';
import { compilePolicy } from '../src/vault/policy.js';
import { traumRoutes } from '../src/traum/http.js';

const quiet = { info() {}, warn() {}, error() {} };
const SECRET = 'x'.repeat(40);
const ORIGIN = 'https://vault.test';
const report = (lauf, gesehen = 'null', body = '# Traum\n\nEs gab **Neues**.\n') => `---\ntype: traum\nlauf: ${lauf}\ngesehen: ${gesehen}\n---\n${body}`;
const RUN_A = '2026-12-17-0330';
const RUN_B = '2026-12-18-0330';
const RUN_C = '2026-12-16-0330';

/** Cockpit mit der Träume-Seite; `traum` ist ein Fake, der die Aufrufe mitschreibt. */
async function withTraum(run, { status = {}, extra = {}, setup = () => {}, rawPolicy = {}, reports = true } = {}) {
  const policy = compilePolicy(rawPolicy);
  const root = mkdtempSync(join(tmpdir(), 'vc-traum-web-'));
  mkdirSync(join(root, '_System/traeume'), { recursive: true });
  const put = (name, text) => writeFileSync(join(root, '_System/traeume', name), text);
  if (reports) {
    put('2026-12-17.md', report(RUN_A));
    put('2026-12-18.md', report(RUN_B, '2026-12-18', '# Gesehen\n'));
    put('2026-12-16.md', report(RUN_C));
  }
  const putFile = (rel, text) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  setup(put, putFile);
  let index;
  buildIndex({ vaultPath: root, dbPath: ':memory:', policy, logger: quiet, persist: (db, vp) => (index = openIndex(db, { vaultPath: vp, policy })) });
  const editor = createEditor({ vaultPath: root, index });
  const calls = [];
  const traum = {
    status: () => ({
      running: false, current: null, lastRun: '2026-12-18T02:30:00.000Z', blocked: null,
      runs: [
        { runId: RUN_B, startedAt: '2026-12-18T02:30:00.000Z', sealedAt: '2026-12-18T02:40:00.000Z', files: 3 },
        { runId: RUN_A, startedAt: '2026-12-17T02:30:00.000Z', sealedAt: '2026-12-17T02:40:00.000Z', restoredAt: '2026-12-17T08:00:00.000Z', files: 2 },
        { runId: RUN_C, startedAt: '2026-12-16T02:30:00.000Z', files: 1 },
      ],
      ...status,
    }),
    runNow: async () => (calls.push(['runNow']), { ok: true }),
    undo: async (id) => (calls.push(['undo', id]), { restored: ['wiki/a.md'], removed: ['wiki/b.md'], skipped: [{ path: 'wiki/c.md', reason: 'seitdem geändert' }], reopened: 2 }),
    clearBlock: async () => (calls.push(['clearBlock']), { cleared: true }),
    maskedWorklog: () => [{ at: '2026-12-18T02:31:00.000Z', text: 'Liest „loops“' }, { at: '2026-12-18T02:32:00.000Z', text: '(ausgeblendet: Datenschutz-Treffer)' }],
    maskName: (p) => p,
    changeOf: () => null,
    maskText: (t) => (/ACME/i.test(t) ? '(ausgeblendet)' : t),
    ...extra,
  };
  const webHttp = createWebHttp({
    cockpit: { week: async () => null },
    settings: createSettingsStore({ defaults: { tz: 'Europe/Berlin' }, logger: quiet }),
    tokens: createTokenStore({ logger: quiet }),
    traum: traumRoutes({ traum, index, editor, vaultPath: root, policy, logger: quiet, now: () => new Date('2026-12-18T10:00:00Z') }),
    oidc: {},
    sessionSecret: SECRET,
    publicUrl: ORIGIN,
    allowedSubjects: ['ruben'],
    logger: quiet,
  });
  const app = createApp({
    config: { publicUrl: ORIGIN, resource: `${ORIGIN}/mcp`, issuer: 'https://id.test', supportedScopes: [], allowedHosts: ['vault.test'], trustProxy: true },
    verifyToken: async () => { throw new Error('nicht benutzt'); },
    mcpHandler: async () => {},
    webHttp,
    logger: quiet,
  });
  app.listen(0, '127.0.0.1');
  await new Promise((res) => app.once('listening', res));
  const base = `http://127.0.0.1:${app.address().port}`;
  const t = Math.floor(Date.now() / 1000);
  const jar = { vc_session: createCookieSigner(SECRET).seal({ sub: 'ruben', sid: 's1', gen: 0, iat: t, seen: t, exp: t + 3600 }) };
  const call = async (path, { method = 'GET', form = null, headers = {} } = {}) => {
    const h = { 'x-forwarded-host': 'vault.test', cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    if (form) h['content-type'] = 'application/x-www-form-urlencoded';
    const res = await fetch(base + path, { method, redirect: 'manual', headers: h, body: form ? new URLSearchParams(form).toString() : undefined });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split('; ');
      const [k, v] = pair.split('=');
      if (attrs.includes('Max-Age=0')) delete jar[k];
      else if (k !== 'vc_session') jar[k] = v;
    }
    return res;
  };
  const page = async () => (await call('/traeume')).text();
  const csrf = async () => (await page()).match(/name="csrf" value="([^"]+)"/)[1];
  const post = async (path, form = {}, token) => call(path, { method: 'POST', form: { csrf: token ?? (await csrf()), back: '/traeume', ...form }, headers: { origin: ORIGIN } });
  /** Meldung der nächsten Seite (Flash-Cookie wird dabei verbraucht). */
  try {
    await run({ call, page, post, calls, root, put });
  } finally {
    app.close();
  }
}

const fm = (root, name) => readFileSync(join(root, '_System/traeume', name), 'utf8');

test('list marks unseen', async () => {
  await withTraum(async ({ page }) => {
    const html = await page();
    assert.equal((html.match(/pill">ungesehen/g) ?? []).length, 2);
    assert.ok(html.indexOf('2026-12-18') < html.indexOf('2026-12-17') && html.indexOf('2026-12-17') < html.indexOf('2026-12-16'), 'neueste zuerst');
    assert.match(html, /href="\/traeume\/2026-12-17"[^]*?ungesehen/);
    assert.match(html, /3 Dateien · abgeschlossen/, 'Karte des neuesten Laufs');
  });
});

test('undo button only for runs not yet undone', async () => {
  await withTraum(async ({ page, call }) => {
    assert.match(await page(), new RegExp(`name="runId" value="${RUN_B}"`));
    const c = await (await call('/traeume/2026-12-16')).text();
    assert.match(c, new RegExp(`name="runId" value="${RUN_C}"`), 'unversiegelt: trotzdem anbieten');
    assert.match(c, /Lauf nicht abgeschlossen – Rückgängig nur für Dateien mit bekanntem Stand/);
    const a = await (await call('/traeume/2026-12-17')).text();
    assert.doesNotMatch(a, /name="runId"/);
    assert.match(a, /2 Dateien · rückgängig gemacht/);
  });
});

test('opening report sets gesehen', async () => {
  await withTraum(async ({ call, page, root }) => {
    const res = await call('/traeume/2026-12-17');
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<strong>Neues<\/strong>/);
    assert.match(fm(root, '2026-12-17.md'), /gesehen: '?2026-12-18'?/);
    assert.equal(((await page()).match(/pill">ungesehen/g) ?? []).length, 1, 'der andere bleibt ungesehen');
    await call('/traeume/2026-12-18');
    assert.match(fm(root, '2026-12-18.md'), /gesehen: '?2026-12-18'?/, 'gesehene bleiben unverändert');
  });
});

test('report name with traversal is 404', async () => {
  await withTraum(async ({ call }) => {
    for (const bad of ['..%2F..%2Fpolicy', '2026-12-17.md', '2026-12-17%2F..%2F2026-12-18', 'altbestand-offen', '2026-12-99x', '2026-12-17-', '']) {
      assert.equal((await call(`/traeume/${bad}`)).status, 404, bad);
    }
    assert.equal((await call('/traeume/2026-12-01')).status, 404, 'kein solcher Bericht');
  });
});

test('start action triggers runNow', async () => {
  await withTraum(async ({ post, calls }) => {
    const res = await post('/aktion/traeume/starten');
    assert.equal(res.status, 303);
    assert.deepEqual(calls, [['runNow']]);
  });
});

test('start action refuses while running or blocked', async () => {
  await withTraum(async ({ post, calls }) => {
    await post('/aktion/traeume/starten');
    assert.deepEqual(calls, []);
  }, { status: { running: true } });
});

test('undo action reports skipped files', async () => {
  await withTraum(async ({ post, page, calls }) => {
    const res = await post('/aktion/traeume/rueckgaengig', { runId: RUN_B });
    assert.equal(res.status, 303);
    assert.deepEqual(calls, [['undo', RUN_B]]);
    const html = await page();
    assert.match(html, /1 wiederhergestellt, 1 entfernt, 1 übersprungen: wiki\/c\.md \(seitdem geändert\)/);
    assert.match(html, /2 Einträge wieder offen/);
  });
});

test('undo action rejects an invalid run id', async () => {
  await withTraum(async ({ post, calls }) => {
    for (const runId of ['../etc', '2026-12-18', '2026-12-18-03300', '']) await post('/aktion/traeume/rueckgaengig', { runId });
    assert.deepEqual(calls, []);
  });
});

test('actions need CSRF like other actions', async () => {
  await withTraum(async ({ post, calls }) => {
    for (const path of ['starten', 'rueckgaengig', 'sperre-loesen']) {
      const res = await post(`/aktion/traeume/${path}`, { runId: RUN_B }, 'falsch');
      assert.equal(res.status, 403, path);
    }
    assert.deepEqual(calls, []);
  });
});

test('blocked state offers to lift the block', async () => {
  const blocked = { since: '2026-12-18T02:30:00.000Z', reason: 'Vorheriger Lauf ist noch nicht vollständig zurückgesetzt' };
  await withTraum(async ({ page, post, calls }) => {
    const html = await page();
    assert.match(html, /Der Traum ist gesperrt/);
    assert.match(html, /Vorheriger Lauf ist noch nicht vollständig zurückgesetzt/);
    assert.match(html, /action="\/aktion\/traeume\/sperre-loesen"/);
    assert.match(html, /Vorher-Stände bleiben/);
    assert.match(html, /Traum jetzt starten<\/button>/);
    assert.match(html, /<button type="submit" class="btn primary" disabled>/, 'Start gesperrt');
    await post('/aktion/traeume/sperre-loesen');
    assert.deepEqual(calls, [['clearBlock']]);
  }, { status: { blocked } });
  await withTraum(async ({ page }) => assert.doesNotMatch(await page(), /sperre-loesen/));
});

test('worklog shown masked', async () => {
  await withTraum(async ({ page }) => {
    const html = await page();
    assert.match(html, /Liest „loops“/);
    assert.match(html, /\(ausgeblendet: Datenschutz-Treffer\)/);
  }, { extra: { worklog: () => [{ at: 'x', text: 'ROH GEHEIM' }] } });
});

const skippedN = (n) => Array.from({ length: n }, (_, i) => ({ path: `wiki/f${i}.md`, reason: 'seitdem geändert' }));

test('undo reason with a deny term is masked', async () => {
  await withTraum(async ({ post, page }) => {
    await post('/aktion/traeume/rueckgaengig', { runId: RUN_B });
    const html = await page();
    assert.doesNotMatch(html, /ACME/);
    assert.match(html, /wiki\/c\.md \(\(ausgeblendet\)\)/);
  }, { extra: { undo: () => ({ restored: [], removed: [], skipped: [{ path: 'wiki/c.md', reason: "Fehler: ENOENT: open '/vault/wiki/ACME-Kunde.md'" }] }) } });
});

test('undo flash caps skipped files and points to the log', async () => {
  await withTraum(async ({ post, page }) => {
    await post('/aktion/traeume/rueckgaengig', { runId: RUN_B });
    const html = await page();
    assert.match(html, /7 übersprungen/);
    assert.match(html, /f4\.md/);
    assert.doesNotMatch(html, /f5\.md/);
    assert.match(html, /… und 2 weitere \(vollständig im Protokoll des Laufs\)/);
  }, { extra: { undo: () => ({ restored: [], removed: [], skipped: skippedN(7) }) } });
});

test('runs without a shown report can be undone', async () => {
  const RUN_X = '2026-11-01-0330';
  await withTraum(async ({ page }) => {
    const html = await page();
    assert.match(html, new RegExp(`name="runId" value="${RUN_X}"`));
    assert.match(html, new RegExp(`Lauf ${RUN_X}, ohne Bericht`));
  }, { status: { runs: [
    { runId: RUN_B, sealedAt: 'x', files: 3 }, { runId: RUN_C, files: 1 }, { runId: RUN_X, sealedAt: 'x', files: 4 },
  ] } });
});

test('seen reports without a run are capped at 60', async () => {
  const days = Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10));
  await withTraum(async ({ page }) => {
    const html = await page();
    assert.equal((html.match(/href="\/traeume\/2026-(09|10|11)/g) ?? []).length, 60);
    assert.match(html, /\d+ ältere, schon gesehene Berichte liegen im Vault/);
  }, { setup: (put) => days.forEach((d) => put(`${d}.md`, report(`${d}-0330`, d))) });
});

test('more than 60 seen reports keep all runs undoable', async () => {
  const days = Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10));
  const runs = days.map((d) => ({ runId: `${d}-0330`, sealedAt: 'x', files: 1 }));
  await withTraum(async ({ page, call }) => {
    const html = await page();
    for (const d of days) assert.match(html, new RegExp(`href="/traeume/${d}"`), `${d}: Lauf noch da, also nicht gekürzt`);
    assert.match(await (await call(`/traeume/${days[0]}`)).text(), new RegExp(`name="runId" value="${runs[0].runId}"`));
  }, {
    status: { runs },
    setup: (put) => days.forEach((d) => put(`${d}.md`, report(`${d}-0330`, d))),
  });
});

test('reports are listed from disk even if the index does not know them', async () => {
  await withTraum(async ({ put, page, call, root }) => {
    put('2026-12-19.md', report('2026-12-19-0330'));
    const html = await page();
    assert.match(html, /href="\/traeume\/2026-12-19"[^]*?ungesehen/);
    const res = await call('/traeume/2026-12-19');
    assert.equal(res.status, 200);
    assert.match(fm(root, '2026-12-19.md'), /gesehen: '?2026-12-18'?/, 'Fallback schreibt auf die Platte');
  });
});

test('HEAD does not mark a report as seen', async () => {
  await withTraum(async ({ call, root }) => {
    await call('/traeume/2026-12-17', { method: 'HEAD' });
    assert.match(fm(root, '2026-12-17.md'), /gesehen: null/);
  });
});

test('start action refuses while blocked', async () => {
  await withTraum(async ({ post, calls }) => {
    await post('/aktion/traeume/starten');
    assert.deepEqual(calls, []);
  }, { status: { blocked: { since: null, reason: 'gesperrt' } } });
});

test('report detail without a session redirects to login', async () => {
  await withTraum(async ({ call }) => {
    const res = await call('/traeume/2026-12-17', { headers: { cookie: '' } });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location'), /login|anmelden/);
  });
});

test('symlinked report is neither listed nor shown nor written', async () => {
  await withTraum(async ({ call, page, root }) => {
    const outside = join(mkdtempSync(join(tmpdir(), 'vc-out-')), 'x.md');
    writeFileSync(outside, report('2026-12-20-0330'));
    symlinkSync(outside, join(root, '_System/traeume/2026-12-20.md'));
    assert.doesNotMatch(await page(), /2026-12-20"/);
    assert.equal((await call('/traeume/2026-12-20')).status, 404);
    assert.match(readFileSync(outside, 'utf8'), /gesehen: null/);
  });
});

test('undo that fails asynchronously is shown as a refusal', async () => {
  await withTraum(async ({ post, page }) => {
    const res = await post('/aktion/traeume/rueckgaengig', { runId: RUN_B });
    assert.equal(res.status, 303);
    assert.match(await page(), /Der Traum läuft gerade/);
  }, { extra: { undo: async () => { throw new Error('Der Traum läuft gerade; Rückgängig bitte danach'); } } });
});

const RUN_D = '2026-12-19-0330';
const LOOPS = 'wiki/concepts/loops.md';
const GEHEIM = 'wiki/geheim/geheim-seite.md';
const CARD = `---\ntype: traum\nlauf: ${RUN_D}\ngesehen: null\n---\n# Traum vom 19.12.2026\n\n1 ergänzt · 1 neu\nRückstau: 4 Einträge\n\n> Zwei Seiten gepflegt.\n\n## 💭 Ideen, die wieder passen\n- [[loops]]: passt wieder\n\n## Was sich geändert hat\n- ergaenzt [[loops]] — Beleg aus dem Journal\n- neu [[geheim-seite]] — privat\n\n## Verworfen\n3 Erkenntnisse verworfen\n- zu dünn\n\n↩️ Rückgängig: Seite „Träume“ in Laterne, Lauf ${RUN_D}\n`;
const RUNS = [{ runId: RUN_D, startedAt: '2026-12-19T02:30:00.000Z', sealedAt: '2026-12-19T02:40:00.000Z', files: 2 }];
/** Neuester Bericht mit Änderungen; `changeOf` liefert für jede Datei `change`. */
const withCard = (run, { change = { before: 'a\n', now: 'b\n', created: false, changedSince: false, restored: false }, runs = RUNS, rawPolicy = { sensitive: { 'wiki/geheim': 'privat' } }, extra = {}, more = {} } = {}) => {
  const asked = [];
  return withTraum((t) => run({ ...t, asked }), {
    rawPolicy,
    status: { runs },
    extra: { changeOf: (id, p) => (asked.push([id, p]), change), ...extra },
    setup: (put, putFile) => {
      put('2026-12-19.md', CARD);
      putFile(LOOPS, '---\ntitle: Loops\n---\n# Loops\n\nText.\n');
      putFile(GEHEIM, '---\ntitle: Geheim\n---\n# Geheim\n');
      for (const [rel, text] of Object.entries(more)) putFile(rel, text);
    },
  });
};

test('Übersicht zeigt den neuesten Bericht als Karte', async () => {
  await withCard(async ({ page }) => {
    const html = await page();
    assert.match(html, /<section class="traum-karte"/);
    assert.match(html, /Traum vom 19\.12\.2026/);
    assert.match(html, /Zwei Seiten gepflegt\./);
    assert.match(html, /<span class="pill">1 ergänzt<\/span><span class="pill">1 neu<\/span>/);
    assert.match(html, /Rückstau: 4 Einträge/);
    assert.match(html, /href="\/notiz\?pfad=wiki%2Fconcepts%2Floops\.md"[^>]*>Loops</);
    assert.match(html, /Beleg aus dem Journal/);
    assert.match(html, /<span class="pill">ergänzt<\/span>/, 'Art lesbar, ohne Ersatzschreibung');
    assert.match(html, /<summary>Verworfen \(3\)<\/summary>/);
    assert.match(html, /<summary>Technisches<\/summary>/);
    assert.match(html, /Liest „loops“/, 'Worklog unter Technisches');
    assert.doesNotMatch(html, /↩️/, 'Rückgängig steht als Knopf, nicht als Berichtszeile');
    assert.match(html, new RegExp(`name="runId" value="${RUN_D}"`));
    assert.ok(html.indexOf('traum-karte') < html.indexOf('Frühere Träume'));
  });
});

test('Änderung ansehen zeigt den Vergleich', async () => {
  await withCard(async ({ page, asked }) => {
    const html = await page();
    assert.match(html, /<summary>Änderung ansehen<\/summary>/);
    assert.match(html, /class="diff"/);
    assert.match(html, /<li class="del">a<\/li><li class="add">b<\/li>/);
    assert.deepEqual(asked.filter(([, p]) => p === LOOPS)[0], [RUN_D, LOOPS]);
  });
});

test('Hinweis bei Handänderung', async () => {
  await withCard(async ({ page }) => assert.match(await page(), /seit dem Traum geändert/), {
    change: { before: 'a\n', now: 'c\n', created: false, changedSince: true, restored: false },
  });
});

test('rückgängig gemachter Lauf', async () => {
  await withCard(async ({ page }) => {
    const html = await page();
    assert.match(html, /rückgängig gemacht/);
    assert.doesNotMatch(html, /class="diff"/);
    assert.doesNotMatch(html, new RegExp(`name="runId" value="${RUN_D}"`));
  }, { change: { restored: true }, runs: [{ ...RUNS[0], restoredAt: '2026-12-19T08:00:00.000Z' }] });
});

test('Lauf ohne Snapshot', async () => {
  await withCard(async ({ call, asked }) => {
    const res = await call('/traeume');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /traum-karte/);
    assert.doesNotMatch(html, /Änderung ansehen/);
    assert.doesNotMatch(html, new RegExp(`name="runId" value="${RUN_D}"`));
    assert.deepEqual(asked, []);
  }, { runs: [] });
});

test('vertrauliche Seite ohne Link und Vergleich', async () => {
  await withCard(async ({ page, asked }) => {
    const html = await page();
    assert.doesNotMatch(html, /pfad=wiki%2Fgeheim/);
    assert.match(html, /geheim-seite/);
    assert.equal((html.match(/Änderung ansehen/g) ?? []).length, 1, 'nur Loops');
    assert.ok(!asked.some(([, p]) => p === GEHEIM));
  });
});

test('Seite mit Deny-Treffer ohne Link und Vergleich', async () => {
  await withCard(async ({ page }) => {
    const html = await page();
    assert.doesNotMatch(html, /pfad=wiki%2Fconcepts%2Floops/);
    assert.doesNotMatch(html, /Änderung ansehen/);
  }, { extra: { maskName: (p) => (p === LOOPS ? '(ausgeblendet)' : p) } });
});

test('Übersicht setzt gesehen, HEAD nicht', async () => {
  await withCard(async ({ call, root }) => {
    await call('/traeume', { method: 'HEAD' });
    assert.match(fm(root, '2026-12-19.md'), /gesehen: null/);
    const html = await (await call('/traeume')).text();
    assert.match(html, /traum-karte[^]*?pill">ungesehen/, 'beim ersten Ansehen noch markiert');
    assert.match(fm(root, '2026-12-19.md'), /gesehen: '?2026-12-18'?/);
    assert.match(fm(root, '2026-12-17.md'), /gesehen: null/, 'ältere bleiben ungesehen');
  });
});

test('Frühere Träume verlinken die Einzelseite mit derselben Karte', async () => {
  await withCard(async ({ page, call }) => {
    const html = await page();
    assert.match(html, /<h2>Frühere Träume<\/h2>[^]*href="\/traeume\/2026-12-17"/);
    const one = await (await call('/traeume/2026-12-19')).text();
    assert.match(one, /traum-karte/);
    assert.match(one, /← alle Träume/);
    assert.match(one, /class="diff"/);
  });
});

test('leere Seite', async () => {
  await withTraum(async ({ page }) => assert.match(await page(), /Noch kein Traum\./), { status: { runs: [] }, reports: false });
});

test('gleichnamige Seiten: der Pfad kommt aus dem Lauf', async () => {
  await withCard(async ({ page, asked }) => {
    const html = await page();
    assert.match(html, /href="\/notiz\?pfad=wiki%2Fconcepts%2Floops\.md"[^>]*>Loops</);
    assert.ok(asked.some(([, p]) => p === LOOPS));
  }, { more: { '00-inbox/loops.md': '# Andere Loops\n' }, extra: { runPaths: () => [LOOPS, GEHEIM] } });
});

test('Readwise-Ablage ohne Link und Vergleich', async () => {
  await withCard(async ({ page }) => {
    const html = await page();
    assert.doesNotMatch(html, /pfad=wiki%2Fconcepts%2Floops/);
    assert.doesNotMatch(html, /Änderung ansehen/);
  }, { rawPolicy: { readwise: 'wiki/concepts', sensitive: { 'wiki/geheim': 'privat' } } });
});

test('Karte zeigt die in Zunder angelegten Aufgaben mit Link (VCP-172)', async () => {
  const card = `---\ntype: traum\nlauf: ${RUN_D}\ngesehen: null\n---\n# Traum vom 19.12.2026\n\n1 ergänzt · 1 Aufgaben angelegt\n\n## ✅ In Zunder angelegt\n- [Doku nachziehen](https://zunder.test/#/aufgabe/t1) · ZUN-1\n`;
  await withTraum(async ({ page }) => {
    const html = await page();
    assert.match(html, /<span class="pill">1 Aufgaben angelegt<\/span>/);
    assert.match(html, /<h3>✅ In Zunder angelegt<\/h3>/);
    assert.match(html, /<a href="https:\/\/zunder\.test\/#\/aufgabe\/t1"[^>]*>Doku nachziehen<\/a> · ZUN-1/);
  }, { status: { runs: RUNS }, setup: (put) => put('2026-12-19.md', card) });
});

test('Rückgängig nennt verworfene und behaltene Zunder-Aufgaben', async () => {
  const undo = async () => ({ restored: [], removed: [], skipped: [], reopened: 0, tasks: { dropped: 1, forgotten: 0, kept: [{ ref: 'ZUN-2', title: 'x', reason: 'seit dem Traum geändert' }] } });
  await withTraum(async ({ post, page }) => {
    await post('/aktion/traeume/rueckgaengig', { runId: RUN_B });
    assert.match(await page(), /Zunder: 1 Aufgaben verworfen, 1 behalten \(ZUN-2: seit dem Traum geändert\)/);
  }, { extra: { undo } });
});
