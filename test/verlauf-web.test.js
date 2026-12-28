import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/http/app.js';
import { createWebHttp } from '../src/web/http.js';
import { createCookieSigner } from '../src/web/session.js';
import { createSettingsStore } from '../src/cockpit/settings.js';
import { createTokenStore } from '../src/cockpit/tokens.js';
import { compilePolicy } from '../src/vault/policy.js';
import { createSyncJournal } from '../src/sync/server/journal.js';
import { verlaufRoutes } from '../src/sync/verlauf-web.js';

const quiet = { info() {}, warn() {}, error() {} };
const SECRET = 'x'.repeat(40);
const ORIGIN = 'https://vault.test';
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** Cockpit mit Verlauf und Papierkorb über einem echten Journal; `withJournal: false` wie ohne eigenen Sync. */
async function withVerlauf(run, { withJournal = true } = {}) {
  const vault = mkdtempSync(join(tmpdir(), 'vc-verlauf-web-'));
  const data = mkdtempSync(join(tmpdir(), 'vc-verlauf-data-'));
  const put = (rel, text) => {
    mkdirSync(join(vault, rel, '..'), { recursive: true });
    writeFileSync(join(vault, rel), text);
  };
  const journal = createSyncJournal({ vaultPath: vault, dbPath: join(data, 'sync.db'), blobDir: join(data, 'blobs'), logger: quiet });
  const restored = [];
  const verlauf = verlaufRoutes({
    journal: () => (withJournal ? journal : null),
    policy: compilePolicy({ sensitive: { privat: 'vertraulich' } }),
    onRestore: (p) => restored.push(p),
    retentionDays: () => 365,
    logger: quiet,
  });
  const webHttp = createWebHttp({
    cockpit: { week: async () => null },
    settings: createSettingsStore({ defaults: { tz: 'Europe/Berlin' }, logger: quiet }),
    tokens: createTokenStore({ logger: quiet }),
    verlauf,
    oidc: {},
    sessionSecret: SECRET,
    publicUrl: ORIGIN,
    allowedSubjects: ['ruben'],
    logger: quiet,
  });
  const app = createApp({
    config: { publicUrl: ORIGIN, resource: `${ORIGIN}/mcp`, issuer: 'https://id.test', supportedScopes: [], allowedHosts: ['vault.test'], trustProxy: true },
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
  const html = async (path) => (await call(path)).text();
  const csrf = async () => (await html('/papierkorb')).match(/name="csrf" value="([^"]+)"/)?.[1] ?? (await html('/einstellungen')).match(/name="csrf" value="([^"]+)"/)[1];
  const post = async (form, back = '/papierkorb', { json = false } = {}) =>
    call('/aktion/verlauf/wiederherstellen', { method: 'POST', form: { csrf: await csrf(), back, ...form }, headers: { origin: ORIGIN, ...(json ? { accept: 'application/json' } : {}) } });
  try {
    await run({ call, html, post, put, vault, journal, restored });
  } finally {
    app.close();
    journal.close();
    rmSync(vault, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }
}

test('Verlauf einer Notiz: Fassungen mit Unterschied zu jetzt, zurückholen in zwei Klicks', async () => {
  await withVerlauf(async ({ html, post, put, vault, journal, restored }) => {
    put('notizen/Plan.md', '# Plan\n\nWichtiger Absatz\n');
    journal.scan();
    put('notizen/Plan.md', '# Plan\n\nÜberschrieben\n');
    journal.scan();

    const page = await html('/verlauf?pfad=notizen%2FPlan.md');
    assert.match(page, /<h1>Verlauf: Plan\.md<\/h1>/);
    assert.equal((page.match(/class="verlauf-item"/g) ?? []).length, 2);
    assert.match(page, /pill ok">jetzt/);
    assert.match(page, /Unterschied zu jetzt/);
    assert.match(page, /<li class="del">Wichtiger Absatz<\/li>/);
    assert.match(page, /href="\/notiz\?pfad=notizen%2FPlan\.md"/);
    // Nur die frühere Fassung hat einen Knopf.
    assert.equal((page.match(/name="fassung"/g) ?? []).length, 1);
    assert.match(page, new RegExp(`name="fassung" value="${sha('# Plan\n\nWichtiger Absatz\n')}"`));

    const res = await post({ pfad: 'notizen/Plan.md', fassung: sha('# Plan\n\nWichtiger Absatz\n') }, '/verlauf?pfad=notizen%2FPlan.md');
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/verlauf?pfad=notizen%2FPlan.md');
    assert.equal(readFileSync(join(vault, 'notizen/Plan.md'), 'utf8'), '# Plan\n\nWichtiger Absatz\n');
    assert.deepEqual(restored, ['notizen/Plan.md']);
    const after = await html('/verlauf?pfad=notizen%2FPlan.md');
    assert.match(after, /„Plan\.md“ wiederhergestellt/);
    assert.equal((after.match(/class="verlauf-item"/g) ?? []).length, 3, 'der überschriebene Stand bleibt im Verlauf');
  });
});

test('Papierkorb: gelöschte Notiz zurückholen, vertrauliche erscheinen nicht', async () => {
  await withVerlauf(async ({ html, post, put, vault, journal }) => {
    put('a/Weg.md', 'weg\n');
    put('privat/Geheim.md', 'geheim\n');
    journal.scan();
    unlinkSync(join(vault, 'a/Weg.md'));
    unlinkSync(join(vault, 'privat/Geheim.md'));
    journal.scan();

    const page = await html('/papierkorb');
    assert.match(page, /<strong>Weg\.md<\/strong>/);
    assert.match(page, /Inhalt ansehen/);
    assert.doesNotMatch(page, /Geheim/);
    assert.match(page, /name="papierkorb" value="1"/);

    const res = await post({ pfad: 'a/Weg.md', fassung: sha('weg\n'), papierkorb: '1' });
    assert.equal(res.status, 303);
    assert.equal(readFileSync(join(vault, 'a/Weg.md'), 'utf8'), 'weg\n');
    const after = await html('/papierkorb');
    assert.match(after, /„Weg\.md“ wiederhergestellt/);
    assert.match(after, /href="\/notiz\?pfad=a%2FWeg\.md" class="toast-action">Öffnen/);
    assert.match(after, /Der Papierkorb ist leer/);

    // Vertrauliches lässt sich auch mit bekannter Fassung nicht zurückholen.
    const denied = await post({ pfad: 'privat/Geheim.md', fassung: sha('geheim\n'), papierkorb: '1' }, '/papierkorb', { json: true });
    assert.equal(denied.status, 404);
    assert.equal((await denied.json()).message, 'Diese Datei lässt sich hier nicht zurückholen');
    assert.equal(existsSync(join(vault, 'privat/Geheim.md')), false);
    assert.equal((await html('/verlauf?pfad=privat%2FGeheim.md')).includes('vertraulichen'), true);
  });
});

test('ohne eigenen Sync erklären die Seiten, wo es den Verlauf gibt', async () => {
  await withVerlauf(
    async ({ html, post }) => {
      assert.match(await html('/papierkorb'), /Verlauf und Papierkorb gibt es mit dem eigenen Sync/);
      assert.match(await html('/verlauf?pfad=a.md'), /Einstellungen → Sync/);
      const res = await post({ pfad: 'a.md', fassung: sha('x') }, '/papierkorb', { json: true });
      assert.equal(res.status, 409);
    },
    { withJournal: false },
  );
});
