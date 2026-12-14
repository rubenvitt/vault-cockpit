import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/http/app.js';
import { createWebHttp } from '../src/web/http.js';
import { createCookieSigner } from '../src/web/session.js';
import { createSettingsStore } from '../src/cockpit/settings.js';
import { createTokenStore } from '../src/cockpit/tokens.js';
import { createSecretBox } from '../src/cockpit/secret-box.js';
import { openIndex, buildIndex } from '../src/vault/index.js';
import { createEditor } from '../src/vault/edit.js';
import { compilePolicy } from '../src/vault/policy.js';
import { createKeyring } from '../src/dokumente/keyring.js';
import { createDocumentStore } from '../src/dokumente/store.js';
import { createDocumentService } from '../src/dokumente/service.js';
import { documentRoutes } from '../src/dokumente/http.js';
import { generateKeyPair, wrapWithPrf, wrapWithRecovery, decryptWith, toB64url, newRecoveryCode } from '../src/dokumente/crypto.js';

const quiet = { info() {}, warn() {}, error() {} };
const SECRET = 'x'.repeat(40);
const ORIGIN = 'https://vault.test';
const b64 = (n) => toB64url(crypto.getRandomValues(new Uint8Array(n)));

/** Schlüsselbund, wie ihn der Browser beim Einrichten schickt (ohne privaten Schlüssel). */
async function keyringBody() {
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  return {
    privatePkcs8,
    body: {
      publicKey: publicJwk,
      wraps: [
        { kind: 'passkey', label: 'iPhone', credentialId: b64(16), prfSalt: b64(32), ...(await wrapWithPrf(privatePkcs8, crypto.getRandomValues(new Uint8Array(32)))) },
        { kind: 'recovery', ...(await wrapWithRecovery(privatePkcs8, newRecoveryCode())) },
      ],
    },
  };
}

const passkeyWrap = async (privatePkcs8, label = 'YubiKey') => ({
  label,
  credentialId: b64(16),
  prfSalt: b64(32),
  ...(await wrapWithPrf(privatePkcs8, crypto.getRandomValues(new Uint8Array(32)))),
});

/**
 * Cockpit mit Dokumenten (Vault, Index, Schlüsselbund und Ablage in temporären
 * Ordnern), angemeldet über ein selbst signiertes Sitzungs-Cookie wie in
 * test/lesen-web.test.js.
 */
async function withDocuments(run, { keyring: ready = false } = {}) {
  const policy = compilePolicy({ sensitive: { 'privat/Geheim': 'geheim' } });
  const root = mkdtempSync(join(tmpdir(), 'vc-dok-web-vault-'));
  mkdirSync(join(root, 'Bereiche'), { recursive: true });
  writeFileSync(join(root, 'Bereiche/Übersicht.md'), '# Bereiche\n');
  let index;
  buildIndex({ vaultPath: root, dbPath: ':memory:', policy, logger: quiet, persist: (db, vp) => (index = openIndex(db, { vaultPath: vp, policy })) });
  const editor = createEditor({ vaultPath: root, index });
  const keyring = createKeyring({});
  let privatePkcs8 = null;
  if (ready) {
    const k = await keyringBody();
    keyring.setup(k.body);
    privatePkcs8 = k.privatePkcs8;
  }
  const store = createDocumentStore({ dir: mkdtempSync(join(tmpdir(), 'vc-dok-web-data-')), secretBox: createSecretBox('s'.repeat(40)), keyring });
  const documents = createDocumentService({ store, keyring, editor, policy, index, zunder: () => null, publicUrl: ORIGIN, logger: quiet });
  const webHttp = createWebHttp({
    cockpit: { week: async () => null },
    settings: createSettingsStore({ defaults: { tz: 'Europe/Berlin' }, logger: quiet }),
    tokens: createTokenStore({ logger: quiet }),
    documents: documentRoutes({ documents, store, keyring, logger: quiet }),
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
  const session = createCookieSigner(SECRET).seal({ sub: 'ruben', sid: 's1', gen: 0, iat: t, seen: t, exp: t + 3600 });
  const jar = { vc_session: session };
  const call = async (path, { method = 'GET', form = null, body = undefined, cookie = true, headers = {} } = {}) => {
    const h = { 'x-forwarded-host': 'vault.test', ...(cookie ? { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...headers };
    if (form) h['content-type'] = 'application/x-www-form-urlencoded';
    const res = await fetch(base + path, { method, redirect: 'manual', headers: h, body: form ? new URLSearchParams(form).toString() : body });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split('; ');
      const [k, v] = pair.split('=');
      if (attrs.includes('Max-Age=0')) delete jar[k];
      else if (k !== 'vc_session') jar[k] = v;
    }
    return res;
  };
  const page = async () => (await call('/dokumente')).text();
  const csrf = async () => (await page()).match(/data-csrf="([^"]+)"/)[1];
  /** JSON an einen Schlüssel-Endpunkt, mit CSRF-Kopfzeile und gleicher Herkunft wie der Browser. */
  const send = async (path, payload, { method = 'POST', token = undefined, origin = ORIGIN, type = 'application/json' } = {}) =>
    call(path, {
      method,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      headers: { ...(type ? { 'content-type': type } : {}), ...(origin ? { origin } : {}), 'x-csrf-token': token === undefined ? await csrf() : token },
    });
  /** Datei-Upload wie das Formular ohne JavaScript. */
  const upload = async (fields, file) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append('datei', new Blob([file.data], { type: file.type }), file.name);
    return call('/aktion/dokumente/hochladen', { method: 'POST', body: fd, headers: { origin: ORIGIN } });
  };
  try {
    await run({ call, page, csrf, send, upload, store, keyring, documents, root, privatePkcs8 });
  } finally {
    app.close();
  }
}

test('Dokumente: Seite und Endpunkte nur angemeldet', async () => {
  await withDocuments(async ({ call }) => {
    const anon = await call('/dokumente', { cookie: false });
    assert.equal(anon.status, 303);
    assert.equal(anon.headers.get('location'), '/login?next=%2Fdokumente');
    for (const path of ['/dokumente/schluessel', `/dokumente/datei/${'a'.repeat(32)}`]) {
      const res = await call(path, { cookie: false });
      assert.equal(res.status, 401, path);
      assert.equal((await res.json()).error, 'unauthorized');
    }
    assert.equal((await call('/dokumente/schluessel', { method: 'POST', cookie: false, body: '{}', headers: { 'content-type': 'application/json' } })).status, 401);
    assert.equal((await call('/aktion/dokumente/hochladen', { method: 'POST', cookie: false, headers: { accept: 'application/json' } })).status, 401);
  });
});

test('Dokumente: ohne Schlüsselbund Einrichten, Upload, Eingang; Skripte ohne Inline-Code', async () => {
  await withDocuments(async ({ call, page }) => {
    const res = await call('/dokumente');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /script-src 'self';/);
    const html = await res.text();
    assert.match(html, /<h1>Dokumente<\/h1>/);
    assert.match(html, /<section id="einrichten"/);
    assert.match(html, /PRF/);
    assert.match(html, /Wiederherstellungsschlüssel/);
    assert.match(html, /YubiKey/);
    assert.match(html, /<form method="post" action="\/aktion\/dokumente\/hochladen" enctype="multipart\/form-data"/);
    assert.match(html, /name="direkt" value="1" disabled/, 'direkt verschlüsseln geht erst mit Schlüsselbund');
    assert.ok(!/<section id="schluessel"/.test(html));
    // Krypto-Modul vor dem Seitenskript, beide mit Versions-Parameter.
    const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
    const crypto = scripts.findIndex((s) => /^\/static\/dokumente-crypto\.js\?v=/.test(s));
    const own = scripts.findIndex((s) => /^\/static\/dokumente\.js\?v=/.test(s));
    assert.ok(crypto >= 0 && own > crypto, scripts.join(' '));
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), 'kein Inline-Skript');
    assert.ok(!/\sstyle="/.test(html), 'kein Inline-Style');
    for (const s of [scripts[crypto], scripts[own]]) {
      const file = await call(s, { cookie: false });
      assert.equal(file.status, 200);
      assert.match(file.headers.get('content-type'), /text\/javascript/);
      assert.match(file.headers.get('cache-control'), /immutable/);
    }
    assert.match(await (await call('/static/dokumente.js', { cookie: false })).text(), /navigator\.credentials/);
    assert.match(await page(), /Noch nichts im Eingang/);
  });
});

test('Dokumente: Upload über das Formular landet im Eingang, Verwerfen löscht ihn', async () => {
  await withDocuments(async ({ call, page, csrf, upload, store }) => {
    const token = await csrf();
    assert.equal((await upload({ csrf: 'falsch', back: '/dokumente' }, { name: 'a.txt', type: 'text/plain', data: 'x' })).status, 403);
    const res = await upload({ csrf: token, back: '/dokumente' }, { name: 'Vertrag.pdf', type: 'application/pdf', data: '%PDF-1.4\nGEHEIM\n%%EOF\n' });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/dokumente');
    const [item] = store.listInbox();
    assert.equal(item.name, 'Vertrag.pdf');
    assert.equal(item.source, 'formular');
    const html = await page();
    assert.match(html, /Im Eingang: Vertrag\.pdf/, 'Meldung aus dem Cookie');
    assert.match(html, /Vertrag\.pdf/);
    assert.match(html, /noch 14 Tage/);
    assert.match(html, /Sortier meine Dokumente ein/);
    assert.match(html, new RegExp(`<form method="post" action="/aktion/dokumente/verwerfen"[^>]*>[^]*?name="id" value="${item.id}"`));

    // Falscher Typ: Meldung, nichts im Eingang dazu.
    await upload({ csrf: token, back: '/dokumente' }, { name: 'x.exe', type: 'application/x-msdownload', data: 'MZ' });
    assert.match(await page(), /Dieser Dateityp geht nicht/);
    assert.equal(store.listInbox().length, 1);
    // Ohne Datei: Meldung.
    await upload({ csrf: token, back: '/dokumente' }, null);
    assert.match(await page(), /Bitte eine Datei auswählen/);

    const gone = await call('/aktion/dokumente/verwerfen', { method: 'POST', form: { csrf: token, back: '/dokumente', id: item.id }, headers: { origin: ORIGIN } });
    assert.equal(gone.status, 303);
    assert.equal(store.listInbox().length, 0);
    assert.match(await page(), /Verworfen: Vertrag\.pdf/);
    const again = await call('/aktion/dokumente/verwerfen', { method: 'POST', form: { csrf: token, back: '/dokumente', id: item.id }, headers: { origin: ORIGIN, accept: 'application/json' } });
    assert.equal(again.status, 404);
  });
});

test('Dokumente: direkt verschlüsseln legt Notiz an, Ablage zeigt sie mit „Öffnen“', async () => {
  await withDocuments(
    async ({ page, csrf, upload, store, root, call, privatePkcs8 }) => {
      const before = await page();
      assert.ok(!/<section id="einrichten"/.test(before), 'eingerichtet: kein Einrichten-Teil');
      assert.match(before, /<section id="schluessel"/);
      assert.match(before, /iPhone/);
      assert.match(before, /name="direkt" value="1"(?! disabled)/);
      const res = await upload({ csrf: await csrf(), back: '/dokumente', direkt: '1', titel: 'Reisepass', ordner: 'Bereiche/Dokumente' }, { name: 'pass.txt', type: 'text/plain', data: 'MARKER-PASS' });
      assert.equal(res.status, 303);
      assert.equal(store.listInbox().length, 0, 'nichts im Eingang');
      const note = readFileSync(join(root, 'Bereiche/Dokumente/Reisepass.md'), 'utf8');
      const id = note.match(/dokument_id: "?([0-9a-f]{32})/)[1];
      const html = await page();
      assert.match(html, /Verschlüsselt abgelegt: Reisepass/);
      assert.match(html, new RegExp(`<a href="/notiz\\?pfad=Bereiche%2FDokumente%2FReisepass\\.md">Reisepass</a>`));
      assert.match(html, new RegExp(`data-dok-open="${id}"`));

      // Datei-Endpunkt: nur das Chiffrat, nie im Cache.
      const file = await call(`/dokumente/datei/${id}`);
      assert.equal(file.status, 200);
      assert.equal(file.headers.get('content-type'), 'application/octet-stream');
      assert.equal(file.headers.get('cache-control'), 'no-store');
      const bytes = Buffer.from(await file.arrayBuffer());
      assert.ok(!bytes.includes('MARKER-PASS'));
      const { meta, bytes: plain } = await decryptWith(privatePkcs8, bytes);
      assert.equal(meta.name, 'pass.txt');
      assert.equal(Buffer.from(plain).toString(), 'MARKER-PASS');
      assert.equal((await call(`/dokumente/datei/${'b'.repeat(32)}`)).status, 404);
      assert.equal((await call('/dokumente/datei/..%2Fdokumente-schluessel.json')).status, 404);
      assert.equal((await call('/dokumente/datei/xyz')).status, 404);

      // Verbotener Ordner: Meldung, keine Notiz.
      await upload({ csrf: await csrf(), back: '/dokumente', direkt: '1', titel: 'Geheim', ordner: 'privat/Geheim' }, { name: 'g.txt', type: 'text/plain', data: 'g' });
      assert.match(await page(), /keine Dokument-Notiz/);
    },
    { keyring: true },
  );
});

test('Dokumente: Schlüsselbund einrichten nur mit CSRF, gleicher Herkunft und ohne privaten Schlüssel', async () => {
  await withDocuments(async ({ call, send, keyring }) => {
    const empty = await (await call('/dokumente/schluessel')).json();
    assert.deepEqual(empty, { ok: true, keyring: null });
    const { body } = await keyringBody();

    const noCsrf = await send('/dokumente/schluessel', body, { token: '' });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error, 'csrf');
    assert.equal((await send('/dokumente/schluessel', body, { token: 'falsch' })).status, 403);
    const foreign = await send('/dokumente/schluessel', body, { origin: 'https://boese.test' });
    assert.equal(foreign.status, 403);
    assert.equal((await send('/dokumente/schluessel', body, { type: 'text/plain' })).status, 415);
    const broken = await call('/dokumente/schluessel', { method: 'POST', body: '{kaputt', headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-csrf-token': (await (await call('/dokumente')).text()).match(/data-csrf="([^"]+)"/)[1] } });
    assert.equal(broken.status, 400);
    const leak = await send('/dokumente/schluessel', { ...body, publicKey: { ...body.publicKey, d: b64(32) } });
    assert.equal(leak.status, 400);
    assert.match((await leak.json()).message, /privaten Teil/);
    assert.equal(keyring.isSetUp(), false);

    const ok = await send('/dokumente/schluessel', body);
    assert.equal(ok.status, 201);
    const created = await ok.json();
    assert.equal(created.ok, true);
    assert.match(created.message, /eingerichtet/);
    assert.equal(keyring.isSetUp(), true);
    assert.equal((await send('/dokumente/schluessel', body)).status, 409, 'nur einmal');

    // Der Browser bekommt alles zum Entsperren, nur keine Geheimnisse (die hat der Server nicht).
    const info = (await (await call('/dokumente/schluessel')).json()).keyring;
    assert.deepEqual(info.publicKey, body.publicKey);
    assert.equal(info.passkeys.length, 1);
    assert.deepEqual(Object.keys(info.passkeys[0]).sort(), ['created', 'credentialId', 'ct', 'id', 'iv', 'label', 'prfSalt', 'salt']);
    assert.equal(info.passkeys[0].credentialId, body.wraps[0].credentialId);
    assert.deepEqual(Object.keys(info.recovery).sort(), ['created', 'ct', 'id', 'iterations', 'iv', 'salt']);
  });
});

test('Dokumente: Passkeys hinzufügen und entfernen, nie den letzten, nie den Wiederherstellungsschlüssel', async () => {
  await withDocuments(
    async ({ call, send, keyring, privatePkcs8, page }) => {
      const [first, recovery] = keyring.get().wraps;
      const lastOne = await send(`/dokumente/schluessel/${first.id}`, undefined, { method: 'DELETE' });
      assert.equal(lastOne.status, 409);
      assert.match((await lastOne.json()).message, /letzten Passkey/);
      assert.equal((await send(`/dokumente/schluessel/${recovery.id}`, undefined, { method: 'DELETE' })).status, 409);
      assert.equal((await send('/dokumente/schluessel/unbekannt', undefined, { method: 'DELETE' })).status, 404);

      const wrap = await passkeyWrap(privatePkcs8);
      assert.equal((await send('/dokumente/schluessel/passkey', wrap, { token: '' })).status, 403);
      const added = await send('/dokumente/schluessel/passkey', wrap);
      assert.equal(added.status, 201);
      const { passkey } = await added.json();
      assert.equal(passkey.label, 'YubiKey');
      assert.equal((await send('/dokumente/schluessel/passkey', wrap)).status, 409, 'derselbe Passkey nicht zweimal');
      assert.match(await page(), /YubiKey/);

      assert.equal((await send(`/dokumente/schluessel/${first.id}`, undefined, { method: 'DELETE', token: '' })).status, 403);
      assert.equal((await send(`/dokumente/schluessel/${first.id}`, undefined, { method: 'DELETE', origin: 'https://boese.test' })).status, 403);
      const removed = await send(`/dokumente/schluessel/${first.id}`, undefined, { method: 'DELETE' });
      assert.equal(removed.status, 200);
      assert.deepEqual(keyring.get().wraps.map((w) => w.label ?? w.kind), ['recovery', 'YubiKey']);
      assert.equal((await call('/dokumente/schluessel/passkey')).status, 405);
    },
    { keyring: true },
  );
});

test('Dokumente: erreichbar über Einstellungen und Befehlspalette', async () => {
  await withDocuments(async ({ call }) => {
    assert.match(await (await call('/einstellungen')).text(), /<a href="\/dokumente" class="btn">Dokumente<\/a>/);
    assert.ok((await (await call('/api/palette')).json()).urls.includes('/dokumente'));
    assert.match(await (await call('/static/ui.js', { cookie: false })).text(), /href: '\/dokumente', label: 'Dokumente'/);
  });
});
