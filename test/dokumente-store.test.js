import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretBox } from '../src/cockpit/secret-box.js';
import { createKeyring } from '../src/dokumente/keyring.js';
import { createDocumentStore, DocumentError, isDocumentId, MAX_DOCUMENT } from '../src/dokumente/store.js';
import { extractText } from '../src/dokumente/extract.js';
import { generateKeyPair, wrapWithPrf, wrapWithRecovery, decryptWith, toB64url, newRecoveryCode } from '../src/dokumente/crypto.js';
import { makePdf } from './fixtures/make-pdf.js';

const SECRET = 'Dienstwagen-Regelung: 1 % vom Listenpreis';
const b64 = (n) => toB64url(crypto.getRandomValues(new Uint8Array(n)));

async function readyKeyring() {
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  const keyring = createKeyring({});
  keyring.setup({
    publicKey: publicJwk,
    wraps: [
      { kind: 'passkey', label: 'Test', credentialId: b64(16), prfSalt: b64(32), ...(await wrapWithPrf(privatePkcs8, crypto.getRandomValues(new Uint8Array(32)))) },
      { kind: 'recovery', ...(await wrapWithRecovery(privatePkcs8, newRecoveryCode())) },
    ],
  });
  return { keyring, privatePkcs8 };
}

function makeStore({ keyring = createKeyring({}), now = () => new Date('2026-12-14T10:00:00Z') } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vc-dokumente-'));
  const store = createDocumentStore({ dir, secretBox: createSecretBox('s'.repeat(40)), keyring, now });
  return { dir, store };
}

const filesIn = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const raw = (file) => readFileSync(file).toString('latin1');

test('Dokumente-Ablage: Upload landet versiegelt im Eingang und lässt sich lesen', async () => {
  const { dir, store } = makeStore();
  const meta = store.addToInbox({ name: 'Regelung.txt', type: 'text/plain', data: Buffer.from(SECRET), source: 'kurzbefehl' });
  assert.ok(isDocumentId(meta.id));
  assert.deepEqual(meta, { id: meta.id, name: 'Regelung.txt', type: 'text/plain', size: Buffer.byteLength(SECRET), uploaded: '2026-12-14T10:00:00.000Z', source: 'kurzbefehl' });
  const file = join(dir, 'eingang', `${meta.id}.json`);
  const metaFile = join(dir, 'eingang', `${meta.id}.meta.json`);
  for (const f of [file, metaFile]) assert.equal((statSync(f).mode & 0o777).toString(8), '600');
  assert.ok(!raw(file).includes('Dienstwagen'));
  assert.deepEqual(JSON.parse(readFileSync(metaFile, 'utf8')), meta, 'Metadaten getrennt vom Inhalt');
  assert.deepEqual(store.listInbox(), [meta]);
  const { meta: m2, data } = store.readInbox(meta.id);
  assert.deepEqual(m2, meta);
  assert.equal(data.toString('utf8'), SECRET);
});

test('Dokumente-Ablage: Eingang → seal → nur noch verschlüsselt, Eingang leer', async () => {
  const { keyring, privatePkcs8 } = await readyKeyring();
  const { dir, store } = makeStore({ keyring });
  const meta = store.addToInbox({ name: 'Leasing.pdf', type: 'application/octet-stream', data: makePdf([SECRET]) });
  assert.equal(meta.type, 'application/pdf');
  const sealed = await store.seal(meta.id);
  assert.deepEqual(sealed, { id: meta.id, name: 'Leasing.pdf', type: 'application/pdf', size: meta.size });
  assert.deepEqual(filesIn(join(dir, 'eingang')), [], 'Inhalt und Metadaten weg');
  assert.deepEqual(store.listInbox(), []);
  assert.deepEqual(filesIn(join(dir, 'eingang')), []);
  const file = join(dir, 'ablage', `${meta.id}.vcdok`);
  assert.equal((statSync(file).mode & 0o777).toString(8), '600');
  assert.ok(!raw(file).includes('Dienstwagen') && !raw(file).includes('Leasing.pdf'));
  const envelope = store.readSealed(meta.id);
  const { meta: inner, bytes } = await decryptWith(privatePkcs8, envelope);
  assert.equal(inner.name, 'Leasing.pdf');
  assert.ok(Buffer.from(bytes).toString('latin1').includes(SECRET));
  assert.throws(() => store.readInbox(meta.id), (err) => err instanceof DocumentError && err.status === 404);
});

test('Dokumente-Ablage: ohne Schlüsselbund kein Verschlüsseln, Eingang bleibt', async () => {
  const { store } = makeStore();
  const meta = store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  await assert.rejects(store.seal(meta.id), (err) => err.code === 'NO_KEYRING' && err.message === 'Zuerst unter /dokumente einen Passkey einrichten.');
  await assert.rejects(store.storeDirect({ name: 'b.txt', type: 'text/plain', data: Buffer.from('y') }), (err) => err.code === 'NO_KEYRING');
  assert.equal(store.listInbox().length, 1);
});

test('Dokumente-Ablage: direkt verschlüsseln ohne Eingang', async () => {
  const { keyring, privatePkcs8 } = await readyKeyring();
  const { dir, store } = makeStore({ keyring });
  const { id } = await store.storeDirect({ name: 'Gehalt.png', type: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]) });
  assert.ok(isDocumentId(id));
  assert.deepEqual(filesIn(join(dir, 'eingang')), []);
  const { meta } = await decryptWith(privatePkcs8, store.readSealed(id));
  assert.equal(meta.type, 'image/png');
});

test('Dokumente-Ablage: Eingang auflisten liest nur die Metadaten', () => {
  const { dir, store } = makeStore();
  const meta = store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  writeFileSync(join(dir, 'eingang', `${meta.id}.json`), 'kaputt');
  assert.deepEqual(store.listInbox(), [meta]);
});

test('Dokumente-Ablage: verschlüsseltes Original wieder entfernen', async () => {
  const { keyring } = await readyKeyring();
  const { store } = makeStore({ keyring });
  const { id } = await store.storeDirect({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  assert.equal(store.hasSealed(id), true);
  assert.equal(store.removeSealed(id), true);
  assert.equal(store.hasSealed(id), false);
  assert.equal(store.removeSealed(id), false);
  assert.throws(() => store.removeSealed('../x'), (err) => err.status === 400);
});

test('Dokumente-Ablage: Typ- und Größenprüfung', () => {
  const { store } = makeStore();
  const rejects = (input, status, pattern) =>
    assert.throws(() => store.addToInbox(input), (err) => err instanceof DocumentError && err.status === status && pattern.test(err.message));
  rejects({ name: 'x.exe', type: 'application/x-msdownload', data: Buffer.from('MZ') }, 415, /Dateityp/);
  rejects({ name: 'x.pdf', type: 'application/pdf', data: Buffer.from('kein pdf') }, 415, /PDF/);
  rejects({ name: 'leer.txt', type: 'text/plain', data: Buffer.alloc(0) }, 400, /leer/);
  rejects({ name: 'gross.txt', type: 'text/plain', data: Buffer.alloc(MAX_DOCUMENT + 1) }, 413, /25 MB/);
  assert.equal(store.addToInbox({ name: 'foto.jpg', type: 'image/jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) }).type, 'image/jpeg');
  assert.equal(store.addToInbox({ name: 'foto.heic', type: 'image/heic', data: Buffer.from('....ftypheic') }).type, 'image/heic');
  assert.equal(store.addToInbox({ name: 'notiz.txt', type: 'text/plain; charset=utf-8', data: Buffer.from('hi') }).type, 'text/plain');
  assert.equal(store.addToInbox({ name: '../../etc/passwd', type: 'text/plain', data: Buffer.from('hi') }).name, 'passwd');
});

test('Dokumente-Ablage: ungültige IDs werden abgelehnt', async () => {
  const { store } = makeStore();
  for (const id of ['../x', '..', 'ABCDEF0123456789abcdef0123456789', 'a'.repeat(31), `${'a'.repeat(32)}/`, '', null]) {
    assert.equal(isDocumentId(id), false);
    assert.throws(() => store.readInbox(id), (err) => err instanceof DocumentError && err.status === 400);
    assert.throws(() => store.readSealed(id), (err) => err.status === 400);
    assert.throws(() => store.discard(id), (err) => err.status === 400);
    await assert.rejects(store.seal(id), (err) => err.status === 400);
  }
});

test('Dokumente-Ablage: verwerfen und aufräumen nach 14 Tagen', () => {
  let now = new Date('2026-12-01T10:00:00Z');
  const { dir, store } = makeStore({ now: () => now });
  const old = store.addToInbox({ name: 'alt.txt', type: 'text/plain', data: Buffer.from('alt') });
  now = new Date('2026-12-10T10:00:00Z');
  const young = store.addToInbox({ name: 'neu.txt', type: 'text/plain', data: Buffer.from('neu') });
  const gone = store.addToInbox({ name: 'weg.txt', type: 'text/plain', data: Buffer.from('weg') });
  assert.equal(store.discard(gone.id), true);
  assert.equal(store.discard(gone.id), false);
  writeFileSync(join(dir, 'eingang', 'fremd.txt'), 'bleibt');
  now = new Date('2026-12-16T10:00:00Z');
  assert.equal(store.purge(), 1);
  assert.deepEqual(store.listInbox().map((m) => m.id), [young.id]);
  assert.ok(!existsSync(join(dir, 'eingang', `${old.id}.json`)));
  assert.ok(!existsSync(join(dir, 'eingang', `${old.id}.meta.json`)));
  assert.equal(store.purge(3), 1);
  assert.deepEqual(store.listInbox(), []);
  assert.deepEqual(filesIn(join(dir, 'eingang')), ['fremd.txt']);
});

test('Dokumente-Text: Textdatei, PDF mit Seiten, Bild, gescanntes PDF, Blättern', async () => {
  assert.equal(await extractText({ type: 'image/png', data: Buffer.from([1]) }), null);
  assert.deepEqual(await extractText({ type: 'text/plain', data: Buffer.from('﻿Hallo Welt') }), { text: 'Hallo Welt', total: 10, offset: 0, next: null, pages: null });

  const long = 'abcdefghij'.repeat(10);
  const first = await extractText({ type: 'text/plain', data: Buffer.from(long) }, { limit: 40 });
  assert.deepEqual({ ...first, text: first.text.length }, { text: 40, total: 100, offset: 0, next: 40, pages: null });
  const last = await extractText({ type: 'text/plain', data: Buffer.from(long) }, { offset: 80, limit: 40 });
  assert.deepEqual(last, { text: long.slice(80), total: 100, offset: 80, next: null, pages: null });

  const pdf = await extractText({ type: 'application/pdf', data: makePdf(['Kilometer pro Jahr: 30000', 'Laufzeit 36 Monate']) });
  assert.equal(pdf.pages, 1);
  assert.match(pdf.text, /Kilometer pro Jahr: 30000/);
  assert.match(pdf.text, /Laufzeit 36 Monate/);
  assert.equal(pdf.next, null);

  const scanned = await extractText({ type: 'application/pdf', data: makePdf([]) });
  assert.equal(scanned.scanned, true);
  assert.equal(scanned.text, '');
  assert.equal(scanned.pages, 1);

  const two = await extractText({ type: 'application/pdf', data: makePdf(['Seite eins'], { pages: 2 }) });
  assert.equal(two.pages, 2);
  assert.match(two.text, /\[Seite 2\]/);
});
