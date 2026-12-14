import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/http/app.js';
import { createTokenStore } from '../src/cockpit/tokens.js';
import { createSecretBox } from '../src/cockpit/secret-box.js';
import { createKeyring } from '../src/dokumente/keyring.js';
import { createDocumentStore, MAX_DOCUMENT } from '../src/dokumente/store.js';
import { createDocumentApi } from '../src/dokumente/api.js';

const quiet = { info() {}, warn() {}, error() {} };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

async function withApi(run) {
  const tokens = createTokenStore({ logger: quiet });
  const docs = tokens.create('iPhone', 'dokumente');
  const reading = tokens.create('iPhone', 'lesestapel');
  const app = tokens.create('iPhone-App', 'app');
  const store = createDocumentStore({ dir: mkdtempSync(join(tmpdir(), 'vc-dok-api-')), secretBox: createSecretBox('s'.repeat(40)), keyring: createKeyring({}) });
  const server = createApp({
    config: { publicUrl: 'https://vault.test', resource: 'https://vault.test/mcp', issuer: 'https://id.test', supportedScopes: [], allowedHosts: ['vault.test'], trustProxy: true },
    verifyToken: async () => {
      throw new Error('nicht benutzt');
    },
    mcpHandler: async () => {},
    documentApi: createDocumentApi({ tokens, store, logger: quiet }),
    logger: quiet,
  });
  server.listen(0, '127.0.0.1');
  await new Promise((res) => server.once('listening', res));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (body, { type = 'application/pdf', auth = docs.token, method = 'POST', query = '?name=Vertrag.pdf' } = {}) =>
    fetch(`${base}/dokumente/hochladen${query}`, {
      method,
      headers: { 'x-forwarded-host': 'vault.test', ...(type ? { 'content-type': type } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: method === 'POST' ? body : undefined,
    });
  try {
    await run({ call, store, tokens: { docs, reading, app } });
  } finally {
    server.close();
  }
}

test('/dokumente/hochladen: Datei landet im Eingang, Antwort mit Satz für die Mitteilung', async () => {
  await withApi(async ({ call, store }) => {
    const res = await call(PDF);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.match(body.id, /^[0-9a-f]{32}$/);
    assert.match(body.message, /^Im Eingang: Vertrag\.pdf\. /);
    assert.match(body.message, /Sortier meine Dokumente ein/);
    const [item] = store.listInbox();
    assert.equal(item.id, body.id);
    assert.equal(item.type, 'application/pdf');
    assert.equal(item.source, 'kurzbefehl');
    assert.deepEqual(store.readInbox(body.id).data, PDF);

    // Ohne Name und Typ: erkannt am Inhalt.
    const plain = await (await call(PDF, { type: 'application/octet-stream', query: '' })).json();
    assert.equal(plain.ok, true);
    assert.equal(store.readInbox(plain.id).meta.type, 'application/pdf');
    assert.equal(store.readInbox(plain.id).meta.name, 'Dokument');
  });
});

test('/dokumente/hochladen: nur mit Token-Recht „dokumente“', async () => {
  await withApi(async ({ call, store, tokens }) => {
    const none = await call(PDF, { auth: null });
    assert.equal(none.status, 401);
    assert.match((await none.json()).message, /Token abgelehnt/);
    assert.equal((await call(PDF, { auth: 'vct_unbekannt' })).status, 401);
    const other = await call(PDF, { auth: tokens.reading.token });
    assert.equal(other.status, 403);
    assert.match((await other.json()).message, /Recht „Dokumente“/);
    assert.equal((await call(PDF, { auth: tokens.app.token })).status, 403, 'der App-Token schließt Dokumente nicht ein');
    assert.equal((await call(null, { method: 'GET' })).status, 405);
    assert.equal(store.listInbox().length, 0);
  });
});

test('/dokumente/hochladen: falscher Typ, leer und zu groß', async () => {
  await withApi(async ({ call, store }) => {
    const exe = await call(Buffer.from('MZ\x90\x00'), { type: 'application/x-msdownload', query: '?name=x.exe' });
    assert.equal(exe.status, 415);
    const body = await exe.json();
    assert.equal(body.ok, undefined);
    assert.equal(body.status, 415);
    assert.match(body.message, /^Nicht hochgeladen: Dieser Dateityp geht nicht/);
    assert.equal((await call(Buffer.from('kein pdf'), { type: 'application/pdf' })).status, 415);
    assert.equal((await call(Buffer.alloc(0))).status, 400);
    const big = await call(Buffer.alloc(MAX_DOCUMENT + 1, 0x20), { type: 'text/plain', query: '?name=gross.txt' });
    assert.equal(big.status, 413);
    assert.match((await big.json()).message, /zu groß/);
    assert.equal(store.listInbox().length, 0);
  });
});
