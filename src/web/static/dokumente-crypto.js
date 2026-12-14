/*
 * Dokumente (VCP-154): Krypto für die Ablage, isomorph. Der Browser lädt diese
 * Datei als normales Skript, Node importiert sie für Server und Tests
 * (`import '../web/static/dokumente-crypto.js'`); beide nutzen nur WebCrypto.
 * Ergebnis: `globalThis.VcDokumente`.
 *
 * Umschlag (`.vcdok`): Magic `VCDOK1`, 4 Byte Kopflänge (Big Endian), JSON-Kopf
 * `{ v: 1, epk, salt, iv }`, danach AES-256-GCM-Chiffrat. AAD = Magic + Länge + Kopf.
 * Schlüssel: ECDH P-256 mit frischem Ephemeral-Schlüssel je Dokument → 256 Bit →
 * HKDF-SHA-256 (Salt zufällig, Info `vc-dokumente-v1`). Klartext = 4 Byte
 * Meta-Länge + Meta-JSON `{ name, type, size }` + Dateibytes.
 *
 * Der private Schlüssel (PKCS#8) liegt nur verpackt auf dem Server: je Passkey
 * mit einem Schlüssel per HKDF aus der WebAuthn-PRF-Ausgabe, einmal mit dem
 * Wiederherstellungsschlüssel per PBKDF2-SHA-256 (600 000 Runden).
 */
(function () {
  'use strict';

  const subtle = globalThis.crypto.subtle;
  const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const MAGIC = encoder.encode('VCDOK1');
  const ENVELOPE_INFO = encoder.encode('vc-dokumente-v1');
  const PASSKEY_INFO = encoder.encode('vc-dokumente-passkey');
  const RECOVERY_AAD = encoder.encode('vc-dokumente-recovery');
  const ITERATIONS = 600000;
  const MAX_ITERATIONS = 10000000;
  const MAX_HEADER = 4096;
  const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const RECOVERY_RE = /^[0-9A-HJKMNP-TV-Z]{32}$/;

  const fail = (message) => new Error(message);

  /** Uint8Array, ArrayBuffer oder View → Uint8Array (ohne Kopie, wo möglich). */
  function bytesOf(value, what) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw fail(`${what} fehlt oder ist kein Byte-Array.`);
  }

  function toB64url(bytes) {
    const b = bytesOf(bytes, 'Base64url-Eingabe');
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromB64url(text) {
    if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw fail('Ungültiger Base64url-Text.');
    const s = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };

  const u32 = (n) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n);
    return b;
  };
  const readU32 = (b, at) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at);

  const publicOnly = (jwk) => ({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });

  async function generateKeyPair() {
    const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const publicJwk = publicOnly(await subtle.exportKey('jwk', pair.publicKey));
    const privatePkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
    return { publicJwk, privatePkcs8 };
  }

  const importPublic = (jwk) => {
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
      throw fail('Der öffentliche Schlüssel ist ungültig.');
    }
    return subtle.importKey('jwk', { ...publicOnly(jwk), ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  };

  const importPrivate = (pkcs8) =>
    subtle.importKey('pkcs8', bytesOf(pkcs8, 'Privater Schlüssel'), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);

  async function hkdfAesKey(secret, salt, info, usages) {
    const base = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info }, base, { name: 'AES-GCM', length: 256 }, false, usages);
  }

  /** Datei (`bytes`) mit `meta` (`name`, `type`) für den öffentlichen Schlüssel (JWK) verschlüsseln → Umschlag-Bytes. */
  async function encryptFor(publicJwk, bytes, meta = {}) {
    const data = bytesOf(bytes, 'Dateiinhalt');
    const recipient = await importPublic(publicJwk);
    const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: recipient }, eph.privateKey, 256));
    const salt = random(16);
    const iv = random(12);
    const key = await hkdfAesKey(shared, salt, ENVELOPE_INFO, ['encrypt']);
    const epk = publicOnly(await subtle.exportKey('jwk', eph.publicKey));
    const header = encoder.encode(JSON.stringify({ v: 1, epk, salt: toB64url(salt), iv: toB64url(iv) }));
    const prefix = concat(MAGIC, u32(header.length), header);
    const metaBytes = encoder.encode(JSON.stringify({ name: String(meta.name ?? ''), type: String(meta.type ?? ''), size: data.length }));
    const plain = concat(u32(metaBytes.length), metaBytes, data);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: prefix }, key, plain));
    return concat(prefix, ct);
  }

  /** Umschlag mit dem privaten Schlüssel (PKCS#8) öffnen → `{ meta, bytes }`. */
  async function decryptWith(privatePkcs8, envelope) {
    const env = bytesOf(envelope, 'Umschlag');
    const bad = () => fail('Kein gültiger Dokument-Umschlag.');
    if (env.length < MAGIC.length + 4 || MAGIC.some((b, i) => env[i] !== b)) throw bad();
    const len = readU32(env, MAGIC.length);
    const start = MAGIC.length + 4;
    if (len < 2 || len > MAX_HEADER || start + len + 16 > env.length) throw bad();
    let header;
    try {
      header = JSON.parse(decoder.decode(env.subarray(start, start + len)));
    } catch {
      throw bad();
    }
    if (!header || header.v !== 1 || !header.epk || typeof header.salt !== 'string' || typeof header.iv !== 'string') throw bad();
    const failed = () => fail('Das Dokument lässt sich mit diesem Schlüssel nicht entschlüsseln.');
    let plain;
    try {
      const priv = await importPrivate(privatePkcs8);
      const eph = await importPublic(header.epk);
      const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: eph }, priv, 256));
      const key = await hkdfAesKey(shared, fromB64url(header.salt), ENVELOPE_INFO, ['decrypt']);
      plain = new Uint8Array(
        await subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(header.iv), additionalData: env.subarray(0, start + len) }, key, env.subarray(start + len)),
      );
    } catch {
      throw failed();
    }
    if (plain.length < 4) throw failed();
    const metaLen = readU32(plain, 0);
    if (4 + metaLen > plain.length) throw failed();
    let meta;
    try {
      meta = JSON.parse(decoder.decode(plain.subarray(4, 4 + metaLen)));
    } catch {
      throw bad();
    }
    return { meta, bytes: plain.slice(4 + metaLen) };
  }

  async function sealKey(key, pkcs8, aad) {
    const iv = random(12);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, bytesOf(pkcs8, 'Privater Schlüssel')));
    return { iv: toB64url(iv), ct: toB64url(ct) };
  }

  async function openKey(key, wrap, aad) {
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(wrap.iv), additionalData: aad }, key, fromB64url(wrap.ct)));
  }

  /** Privaten Schlüssel mit der PRF-Ausgabe eines Passkeys verpacken → `{ salt, iv, ct }` (Base64url). */
  async function wrapWithPrf(privatePkcs8, prfOutput) {
    const salt = random(16);
    const key = await hkdfAesKey(bytesOf(prfOutput, 'PRF-Ausgabe'), salt, PASSKEY_INFO, ['encrypt']);
    return { salt: toB64url(salt), ...(await sealKey(key, privatePkcs8, PASSKEY_INFO)) };
  }

  async function unwrapWithPrf(wrap, prfOutput) {
    try {
      const key = await hkdfAesKey(bytesOf(prfOutput, 'PRF-Ausgabe'), fromB64url(wrap.salt), PASSKEY_INFO, ['decrypt']);
      return await openKey(key, wrap, PASSKEY_INFO);
    } catch {
      throw fail('Der Schlüssel lässt sich mit diesem Passkey nicht entsperren.');
    }
  }

  /** Großbuchstaben, ohne Leerzeichen und Striche; Crockford: O → 0, I/L → 1. */
  function normalizeRecoveryCode(code) {
    return String(code ?? '')
      .toUpperCase()
      .replace(/[\s-]+/g, '')
      .replace(/O/g, '0')
      .replace(/[IL]/g, '1');
  }

  /** 32 Zeichen Crockford-Base32 (160 Bit) in Vierergruppen mit Strichen. */
  function newRecoveryCode() {
    const bytes = random(20);
    let bits = 0;
    let value = 0;
    let out = '';
    for (const b of bytes) {
      value = (value << 8) | b;
      bits += 8;
      while (bits >= 5) {
        out += CROCKFORD[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
      value &= (1 << bits) - 1;
    }
    return out.match(/.{4}/g).join('-');
  }

  async function recoveryKey(code, salt, iterations, usages) {
    const normalized = normalizeRecoveryCode(code);
    if (!RECOVERY_RE.test(normalized)) throw fail('Der Wiederherstellungsschlüssel hat nicht das richtige Format (32 Zeichen).');
    const base = await subtle.importKey('raw', encoder.encode(normalized), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, usages);
  }

  /** Privaten Schlüssel mit dem Wiederherstellungsschlüssel verpacken → `{ salt, iterations, iv, ct }`. */
  async function wrapWithRecovery(privatePkcs8, code) {
    const salt = random(16);
    const key = await recoveryKey(code, salt, ITERATIONS, ['encrypt']);
    return { salt: toB64url(salt), iterations: ITERATIONS, ...(await sealKey(key, privatePkcs8, RECOVERY_AAD)) };
  }

  async function unwrapWithRecovery(wrap, code) {
    const iterations = wrap?.iterations;
    if (!Number.isInteger(iterations) || iterations < ITERATIONS || iterations > MAX_ITERATIONS) {
      throw fail('Der Wiederherstellungs-Eintrag im Schlüsselbund ist ungültig.');
    }
    const key = await recoveryKey(code, fromB64url(wrap.salt), iterations, ['decrypt']);
    try {
      return await openKey(key, wrap, RECOVERY_AAD);
    } catch {
      throw fail('Der Wiederherstellungsschlüssel passt nicht.');
    }
  }

  const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  /** Prüft vor dem Speichern, ob `wrap` mit dieser PRF-Ausgabe genau `privatePkcs8` ergibt. */
  async function opensWithPrf(wrap, prfOutput, privatePkcs8) {
    try {
      return sameBytes(await unwrapWithPrf(wrap, prfOutput), bytesOf(privatePkcs8, 'Privater Schlüssel'));
    } catch {
      return false;
    }
  }

  /** Prüft vor dem Speichern, ob `wrap` mit diesem Wiederherstellungsschlüssel genau `privatePkcs8` ergibt. */
  async function opensWithRecovery(wrap, code, privatePkcs8) {
    try {
      return sameBytes(await unwrapWithRecovery(wrap, code), bytesOf(privatePkcs8, 'Privater Schlüssel'));
    } catch {
      return false;
    }
  }

  globalThis.VcDokumente = Object.freeze({
    generateKeyPair,
    encryptFor,
    decryptWith,
    wrapWithPrf,
    unwrapWithPrf,
    wrapWithRecovery,
    unwrapWithRecovery,
    opensWithPrf,
    opensWithRecovery,
    newRecoveryCode,
    normalizeRecoveryCode,
    toB64url,
    fromB64url,
    RECOVERY_ITERATIONS: ITERATIONS,
  });
})();
