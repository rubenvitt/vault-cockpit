import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKeyring, KeyringError } from '../src/dokumente/keyring.js';
import { generateKeyPair, wrapWithPrf, wrapWithRecovery, unwrapWithPrf, toB64url, newRecoveryCode } from '../src/dokumente/crypto.js';

const b64 = (n) => toB64url(crypto.getRandomValues(new Uint8Array(n)));

async function setupBody() {
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  const prf = crypto.getRandomValues(new Uint8Array(32));
  const passkey = { kind: 'passkey', label: 'iPhone', credentialId: b64(32), prfSalt: b64(32), ...(await wrapWithPrf(privatePkcs8, prf)) };
  const recovery = { kind: 'recovery', ...(await wrapWithRecovery(privatePkcs8, newRecoveryCode())) };
  return { body: { version: 1, publicKey: publicJwk, wraps: [passkey, recovery] }, privatePkcs8, prf };
}

const passkeyWrap = async (label = 'YubiKey') => {
  const { privatePkcs8 } = await generateKeyPair();
  return { kind: 'passkey', label, credentialId: b64(48), prfSalt: b64(32), ...(await wrapWithPrf(privatePkcs8, crypto.getRandomValues(new Uint8Array(32)))) };
};

test('Schlüsselbund: einrichten, Datei mit 0600, Wraps bekommen ID und Datum', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vc-keyring-'));
  const file = join(dir, 'dokumente-schluessel.json');
  const keyring = createKeyring({ file, now: () => new Date('2026-12-14T10:00:00Z') });
  assert.equal(keyring.isSetUp(), false);
  assert.equal(keyring.get(), null);
  const { body, prf, privatePkcs8 } = await setupBody();
  const saved = keyring.setup(body);
  assert.equal(keyring.isSetUp(), true);
  assert.equal(saved.version, 1);
  assert.equal(saved.created, '2026-12-14T10:00:00.000Z');
  assert.deepEqual(saved.publicKey, body.publicKey);
  assert.equal(saved.wraps.length, 2);
  for (const w of saved.wraps) {
    assert.match(w.id, /^[0-9a-f]{16}$/);
    assert.equal(w.created, '2026-12-14T10:00:00.000Z');
  }
  assert.equal((statSync(file).mode & 0o777).toString(8), '600');
  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk, saved);
  // Ein frisch erzeugter Schlüsselbund aus derselben Datei kennt den Stand
  const again = createKeyring({ file });
  assert.deepEqual(again.get(), saved);
  const passkey = again.get().wraps.find((w) => w.kind === 'passkey');
  assert.deepEqual(await unwrapWithPrf(passkey, prf), privatePkcs8);
});

test('Schlüsselbund: einrichten geht nur einmal', async () => {
  const keyring = createKeyring({});
  keyring.setup((await setupBody()).body);
  await assert.rejects(async () => keyring.setup((await setupBody()).body), (err) => err instanceof KeyringError && err.status === 409);
});

test('Schlüsselbund: Formprüfung – privater Teil, falsche Kurve, fehlende Wraps', async () => {
  const keyring = createKeyring({});
  const { body } = await setupBody();
  const reject = (b, pattern) => assert.throws(() => keyring.setup(b), (err) => err instanceof KeyringError && err.status === 400 && pattern.test(err.message));
  reject({ ...body, publicKey: { ...body.publicKey, d: b64(32) } }, /privat/);
  reject({ ...body, publicKey: { ...body.publicKey, crv: 'P-384' } }, /öffentliche Schlüssel/);
  reject({ ...body, publicKey: { ...body.publicKey, x: 'abc' } }, /öffentliche Schlüssel/);
  reject({ ...body, wraps: body.wraps.filter((w) => w.kind === 'recovery') }, /Passkey/);
  reject({ ...body, wraps: body.wraps.filter((w) => w.kind === 'passkey') }, /Wiederherstellung/);
  reject({ ...body, wraps: [...body.wraps, body.wraps[1]] }, /Wiederherstellung/);
  reject({ ...body, wraps: [{ ...body.wraps[0], iv: 'kein base64!' }, body.wraps[1]] }, /iv/);
  reject({ ...body, wraps: [body.wraps[0], { ...body.wraps[1], iterations: 1000 }] }, /Runden/);
  reject({ ...body, wraps: [{ ...body.wraps[0], kind: 'passwort' }, body.wraps[1]] }, /Art/);
  reject({ ...body, version: 2 }, /Version/);
  reject(null, /Schlüsselbund/);
  assert.equal(keyring.isSetUp(), false);
});

test('Schlüsselbund: Passkey hinzufügen und entfernen, nie den letzten Passkey, nie den Recovery-Wrap', async () => {
  const keyring = createKeyring({});
  await assert.rejects(async () => keyring.addPasskey(await passkeyWrap()), (err) => err instanceof KeyringError && err.status === 409);
  keyring.setup((await setupBody()).body);
  const [first, recovery] = keyring.get().wraps;

  assert.throws(() => keyring.removeWrap(first.id), /letzten Passkey/);
  assert.throws(() => keyring.removeWrap(recovery.id), /Wiederherstellung/);
  assert.throws(() => keyring.removeWrap('ffffffffffffffff'), (err) => err.status === 404);

  const added = keyring.addPasskey(await passkeyWrap('YubiKey'));
  assert.equal(added.label, 'YubiKey');
  assert.equal(keyring.get().wraps.length, 3);
  assert.throws(() => keyring.addPasskey({ ...added, id: undefined }), /schon/);
  assert.throws(() => keyring.addPasskey({ kind: 'recovery', salt: b64(16), iterations: 600000, iv: b64(12), ct: b64(64) }), /Passkey/);

  keyring.removeWrap(first.id);
  assert.deepEqual(keyring.get().wraps.map((w) => w.id).sort(), [recovery.id, added.id].sort());
  assert.equal(keyring.get().wraps.filter((w) => w.kind === 'passkey').length, 1);
});

test('Schlüsselbund: unlesbare Datei → Fehler, wird nicht überschrieben', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vc-keyring-'));
  const file = join(dir, 'k.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, '{kaputt');
  const keyring = createKeyring({ file });
  assert.throws(() => keyring.get(), /nicht lesbar/);
  assert.throws(() => keyring.isSetUp(), /nicht lesbar/);
  await assert.rejects(async () => keyring.setup((await setupBody()).body), /nicht lesbar/);
  assert.equal(readFileSync(file, 'utf8'), '{kaputt');
  assert.ok(existsSync(file));
});
