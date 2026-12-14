import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { writePrivate } from '../cockpit/settings.js';

/**
 * Schlüsselbund der Dokumente (VCP-154): öffentlicher Schlüssel (JWK P-256)
 * und der private Schlüssel, nur verpackt – je Passkey (PRF) und genau einmal
 * mit dem Wiederherstellungsschlüssel. Der Server sieht nie den privaten
 * Schlüssel und prüft deshalb nur die Form.
 *
 * Die Datei ist die Wahrheit: Jeder Zugriff liest sie neu, damit eine
 * zurückgespielte Sicherung sofort gilt. Ohne `file` lebt der Stand im Speicher
 * (Tests). Eine unlesbare Datei wird nie überschrieben.
 */

export class KeyringError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const B64URL = /^[A-Za-z0-9_-]+$/;
const ITERATIONS_MIN = 600000;
const ITERATIONS_MAX = 10000000;

const bad = (message) => new KeyringError(message, 400);

/** Base64url-Feld mit Bytelänge in `[min, max]`. */
function b64(value, field, min, max = min) {
  if (typeof value !== 'string' || !B64URL.test(value) || value.length % 4 === 1) throw bad(`Feld ${field} ist ungültig.`);
  const n = Buffer.from(value, 'base64url').length;
  if (n < min || n > max) throw bad(`Feld ${field} hat die falsche Länge.`);
  return value;
}

function validatePublicKey(jwk) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) throw bad('Der öffentliche Schlüssel fehlt.');
  if ('d' in jwk) throw bad('Der Schlüssel enthält einen privaten Teil; nur der öffentliche Schlüssel gehört auf den Server.');
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') throw bad('Der öffentliche Schlüssel muss ein EC-Schlüssel auf P-256 sein.');
  try {
    b64(jwk.x, 'x', 32);
    b64(jwk.y, 'y', 32);
  } catch {
    throw bad('Der öffentliche Schlüssel ist ungültig (x/y).');
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}

function validatePasskey(w) {
  const label = w.label == null ? 'Passkey' : typeof w.label === 'string' ? w.label.replace(/\s+/g, ' ').trim() : null;
  if (!label || label.length > 60) throw bad('Der Name des Passkeys fehlt oder ist zu lang (höchstens 60 Zeichen).');
  return {
    kind: 'passkey',
    label,
    credentialId: b64(w.credentialId, 'credentialId', 1, 1024),
    prfSalt: b64(w.prfSalt, 'prfSalt', 16, 64),
    salt: b64(w.salt, 'salt', 16),
    iv: b64(w.iv, 'iv', 12),
    ct: b64(w.ct, 'ct', 32, 1024),
  };
}

function validateRecovery(w) {
  if (!Number.isInteger(w.iterations) || w.iterations < ITERATIONS_MIN || w.iterations > ITERATIONS_MAX) {
    throw bad(`Die Zahl der Runden für den Wiederherstellungsschlüssel muss zwischen ${ITERATIONS_MIN} und ${ITERATIONS_MAX} liegen.`);
  }
  return { kind: 'recovery', salt: b64(w.salt, 'salt', 16), iterations: w.iterations, iv: b64(w.iv, 'iv', 12), ct: b64(w.ct, 'ct', 32, 1024) };
}

function validateWrap(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w)) throw bad('Ein Eintrag im Schlüsselbund ist ungültig.');
  if (w.kind === 'passkey') return validatePasskey(w);
  if (w.kind === 'recovery') return validateRecovery(w);
  throw bad('Unbekannte Art eines Eintrags im Schlüsselbund (erlaubt: passkey, recovery).');
}

const newId = () => randomBytes(8).toString('hex');
const clone = (v) => (v == null ? null : structuredClone(v));

export function createKeyring({ file = null, now = () => new Date() } = {}) {
  let memory = null;

  function load() {
    if (!file) return memory;
    if (!existsSync(file)) return null;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (!data || data.version !== 1 || !data.publicKey || !Array.isArray(data.wraps)) throw new Error('Form');
      return data;
    } catch {
      throw new KeyringError(`Der Schlüsselbund (${file}) ist nicht lesbar.`, 500);
    }
  }

  function save(data) {
    if (file) writePrivate(file, `${JSON.stringify(data, null, 2)}\n`);
    else memory = data;
  }

  function existing() {
    const data = load();
    if (!data) throw new KeyringError('Es ist noch kein Schlüsselbund eingerichtet.', 409);
    return data;
  }

  return {
    /** Ganzer Schlüsselbund (Kopie) oder `null`. */
    get: () => clone(load()),

    isSetUp: () => load() != null,

    /** Öffentlicher Schlüssel (JWK) oder `null`. */
    publicKey: () => clone(load()?.publicKey ?? null),

    /** Erstes Einrichten: `{ publicKey, wraps }` mit mindestens einem Passkey und genau einem Recovery-Wrap. */
    setup(body) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Der Schlüsselbund fehlt oder ist ungültig.');
      if (body.version != null && body.version !== 1) throw bad('Unbekannte Version des Schlüsselbunds.');
      if (load()) throw new KeyringError('Der Schlüsselbund ist schon eingerichtet.', 409);
      const publicKey = validatePublicKey(body.publicKey);
      if (!Array.isArray(body.wraps)) throw bad('Die Einträge des Schlüsselbunds fehlen.');
      const wraps = body.wraps.map(validateWrap);
      if (!wraps.some((w) => w.kind === 'passkey')) throw bad('Mindestens ein Passkey ist nötig.');
      if (wraps.filter((w) => w.kind === 'recovery').length !== 1) throw bad('Genau ein Wiederherstellungsschlüssel ist nötig.');
      const ids = new Set(wraps.filter((w) => w.kind === 'passkey').map((w) => w.credentialId));
      if (ids.size !== wraps.filter((w) => w.kind === 'passkey').length) throw bad('Ein Passkey ist doppelt angegeben.');
      const created = now().toISOString();
      const data = { version: 1, created, publicKey, wraps: wraps.map((w) => ({ id: newId(), ...w, created })) };
      save(data);
      return clone(data);
    },

    /** Weiteren Passkey anhängen; liefert den neuen Eintrag. */
    addPasskey(wrap) {
      const data = existing();
      if (wrap?.kind != null && wrap.kind !== 'passkey') throw bad('Hier lässt sich nur ein Passkey hinzufügen.');
      const w = validatePasskey({ ...wrap, kind: 'passkey' });
      if (data.wraps.some((x) => x.kind === 'passkey' && x.credentialId === w.credentialId)) {
        throw new KeyringError('Dieser Passkey ist schon im Schlüsselbund.', 409);
      }
      const entry = { id: newId(), ...w, created: now().toISOString() };
      save({ ...data, wraps: [...data.wraps, entry] });
      return clone(entry);
    },

    /** Eintrag entfernen; nie den Recovery-Wrap, nie den letzten Passkey. */
    removeWrap(id) {
      const data = existing();
      const w = data.wraps.find((x) => x.id === id);
      if (!w) throw new KeyringError('Diesen Eintrag gibt es im Schlüsselbund nicht.', 404);
      if (w.kind === 'recovery') throw new KeyringError('Der Wiederherstellungsschlüssel lässt sich nicht entfernen.', 409);
      if (data.wraps.filter((x) => x.kind === 'passkey').length <= 1) {
        throw new KeyringError('Den letzten Passkey kannst du nicht entfernen.', 409);
      }
      save({ ...data, wraps: data.wraps.filter((x) => x.id !== id) });
      return true;
    },
  };
}
