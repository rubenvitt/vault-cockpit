import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateKeyPair, encryptFor, decryptWith, wrapWithPrf, unwrapWithPrf, wrapWithRecovery, unwrapWithRecovery,
  newRecoveryCode, normalizeRecoveryCode, toB64url, fromB64url, opensWithPrf, opensWithRecovery,
} from '../src/dokumente/crypto.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const SECRET = 'Leasingvertrag: 30 000 km pro Jahr';

test('Dokumente-Krypto: Modul setzt globalThis.VcDokumente ohne Importe', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/web/static/dokumente-crypto.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^\s*(import|export)\s/m);
  assert.equal(typeof globalThis.VcDokumente?.encryptFor, 'function');
});

test('Dokumente-Krypto: Base64url hin und zurück', () => {
  const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255]);
  const s = toB64url(bytes);
  assert.match(s, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(fromB64url(s), bytes);
  assert.throws(() => fromB64url('ab+c'), /Base64url/);
});

test('Dokumente-Krypto: Schlüsselpaar, öffentlicher Schlüssel ohne d', async () => {
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  assert.deepEqual(Object.keys(publicJwk).sort(), ['crv', 'kty', 'x', 'y']);
  assert.equal(publicJwk.crv, 'P-256');
  assert.ok(privatePkcs8 instanceof Uint8Array && privatePkcs8.length > 100);
});

test('Dokumente-Krypto: verschlüsseln und entschlüsseln, Name und Typ sind mit verschlüsselt', async () => {
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  const envelope = await encryptFor(publicJwk, enc.encode(SECRET), { name: 'Leasing.pdf', type: 'application/pdf' });
  assert.ok(envelope instanceof Uint8Array);
  assert.equal(dec.decode(envelope.subarray(0, 6)), 'VCDOK1');
  const raw = Buffer.from(envelope).toString('latin1');
  assert.ok(!raw.includes('Leasingvertrag') && !raw.includes('Leasing.pdf') && !raw.includes('application/pdf'));
  const headerLen = new DataView(envelope.buffer, envelope.byteOffset).getUint32(6);
  const header = JSON.parse(dec.decode(envelope.subarray(10, 10 + headerLen)));
  assert.equal(header.v, 1);
  assert.equal(header.epk.crv, 'P-256');
  assert.equal(header.epk.d, undefined);
  assert.equal(fromB64url(header.salt).length, 16);
  assert.equal(fromB64url(header.iv).length, 12);

  const { meta, bytes } = await decryptWith(privatePkcs8, envelope);
  assert.deepEqual(meta, { name: 'Leasing.pdf', type: 'application/pdf', size: enc.encode(SECRET).length });
  assert.equal(dec.decode(bytes), SECRET);
});

test('Dokumente-Krypto: jeder Umschlag hat einen frischen Ephemeral-Schlüssel', async () => {
  const { publicJwk } = await generateKeyPair();
  const a = await encryptFor(publicJwk, enc.encode('x'), { name: 'a', type: 'text/plain' });
  const b = await encryptFor(publicJwk, enc.encode('x'), { name: 'a', type: 'text/plain' });
  assert.notDeepEqual(a, b);
});

test('Dokumente-Krypto: falscher Schlüssel oder verändertes Chiffrat → Fehler', async () => {
  const mine = await generateKeyPair();
  const other = await generateKeyPair();
  const envelope = await encryptFor(mine.publicJwk, enc.encode(SECRET), { name: 'a.txt', type: 'text/plain' });
  await assert.rejects(decryptWith(other.privatePkcs8, envelope), /entschlüsseln/);

  const flipped = envelope.slice();
  flipped[flipped.length - 1] ^= 1;
  await assert.rejects(decryptWith(mine.privatePkcs8, flipped), /entschlüsseln/);

  // Kopf verändert (AAD): anderes Salt mit gleicher Länge
  const len = new DataView(envelope.buffer, envelope.byteOffset).getUint32(6);
  const header = JSON.parse(dec.decode(envelope.subarray(10, 10 + len)));
  header.salt = toB64url(new Uint8Array(16));
  const h2 = enc.encode(JSON.stringify(header));
  const forged = new Uint8Array(10 + h2.length + envelope.length - 10 - len);
  forged.set(envelope.subarray(0, 6));
  new DataView(forged.buffer).setUint32(6, h2.length);
  forged.set(h2, 10);
  forged.set(envelope.subarray(10 + len), 10 + h2.length);
  await assert.rejects(decryptWith(mine.privatePkcs8, forged), /entschlüsseln/);

  await assert.rejects(decryptWith(mine.privatePkcs8, enc.encode('kein Umschlag')), /Umschlag/);
});

test('Dokumente-Krypto: privater Schlüssel mit PRF-Ausgabe verpacken und entpacken', async () => {
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  const prf = crypto.getRandomValues(new Uint8Array(32));
  const wrap = await wrapWithPrf(privatePkcs8, prf);
  assert.deepEqual(Object.keys(wrap).sort(), ['ct', 'iv', 'salt']);
  for (const v of Object.values(wrap)) assert.match(v, /^[A-Za-z0-9_-]+$/);
  const back = await unwrapWithPrf(wrap, prf);
  assert.deepEqual(back, privatePkcs8);
  const envelope = await encryptFor(publicJwk, enc.encode(SECRET), { name: 'a', type: 'text/plain' });
  assert.equal(dec.decode((await decryptWith(back, envelope)).bytes), SECRET);

  const wrongPrf = crypto.getRandomValues(new Uint8Array(32));
  await assert.rejects(unwrapWithPrf(wrap, wrongPrf), /Passkey/);
});

test('Dokumente-Krypto: Wiederherstellungsschlüssel – Format und Normalisierung', () => {
  const code = newRecoveryCode();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.notEqual(newRecoveryCode(), code);
  assert.equal(normalizeRecoveryCode(' abcd-efgh ijkl-mnop '), 'ABCDEFGH1JK1MN0P');
  assert.equal(normalizeRecoveryCode(code.toLowerCase().replaceAll('-', ' ')), code.replaceAll('-', ''));
});

test('Dokumente-Krypto: privater Schlüssel mit Wiederherstellungsschlüssel verpacken und entpacken', async () => {
  const { privatePkcs8 } = await generateKeyPair();
  const code = newRecoveryCode();
  const wrap = await wrapWithRecovery(privatePkcs8, code);
  assert.equal(wrap.iterations, 600000);
  assert.equal(fromB64url(wrap.salt).length, 16);
  // Kleinbuchstaben, Leerzeichen, O statt 0 und l statt 1 gehen auch
  const sloppy = code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l');
  assert.deepEqual(await unwrapWithRecovery(wrap, sloppy), privatePkcs8);

  const wrong = newRecoveryCode();
  await assert.rejects(unwrapWithRecovery(wrap, wrong), /Wiederherstellungsschlüssel/);
  await assert.rejects(unwrapWithRecovery(wrap, 'zu kurz'), /Wiederherstellungsschlüssel/);
});

test('Dokumente-Krypto: Rundreise-Prüfung vor dem Speichern (PRF und Wiederherstellung)', async () => {
  const { privatePkcs8 } = await generateKeyPair();
  const other = (await generateKeyPair()).privatePkcs8;
  const prf = crypto.getRandomValues(new Uint8Array(32));
  const wrap = await wrapWithPrf(privatePkcs8, prf);
  assert.equal(await opensWithPrf(wrap, prf, privatePkcs8), true);
  assert.equal(await opensWithPrf(wrap, crypto.getRandomValues(new Uint8Array(32)), privatePkcs8), false, 'andere PRF-Ausgabe');
  assert.equal(await opensWithPrf(wrap, prf, other), false, 'anderer Schlüssel');
  const code = newRecoveryCode();
  const rec = await wrapWithRecovery(privatePkcs8, code);
  assert.equal(await opensWithRecovery(rec, code, privatePkcs8), true);
  assert.equal(await opensWithRecovery(rec, newRecoveryCode(), privatePkcs8), false);
  assert.equal(await opensWithRecovery(rec, code, other), false);
});
