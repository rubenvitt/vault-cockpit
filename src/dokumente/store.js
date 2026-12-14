import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { writePrivate } from '../cockpit/settings.js';
import { isPdf } from '../lesen/pdf.js';
import { encryptFor } from './crypto.js';

/**
 * Eingang und Ablage der Dokumente (VCP-154), nur Dateien unter `dir`:
 *
 * - `eingang/<id>.json`: `{ id, name, type, size, uploaded, source, sealed }`,
 *   `sealed` = Original (Base64) mit dem Server-Secret versiegelt (`secretBox`,
 *   Kontext `dokument:<id>`). Claude liest es, bis es einsortiert oder verworfen
 *   ist; `purge` löscht, was älter als 14 Tage ist.
 * - `ablage/<id>.vcdok`: Umschlag aus dem Krypto-Modul, verschlüsselt mit dem
 *   öffentlichen Schlüssel aus dem Schlüsselbund. Öffnen kann ihn nur der Browser.
 *
 * IDs sind 16 Zufallsbytes als 32 Hex-Zeichen und werden überall strikt geprüft,
 * bevor ein Pfad entsteht.
 * shortcut: Original im Eingang als Base64 in JSON (bis ~34 MB je Datei); bei Bedarf als eigene .bin-Datei.
 */

export const MAX_DOCUMENT = 25 * 1024 * 1024;
export const INBOX_DAYS = 14;
export const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/webp', 'text/plain'];

export class DocumentError extends Error {
  constructor(message, status = 400, code = null) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

const ID_RE = /^[0-9a-f]{32}$/;
export const isDocumentId = (id) => typeof id === 'string' && ID_RE.test(id);

const checkId = (id) => {
  if (!isDocumentId(id)) throw new DocumentError('Ungültige Dokument-ID.', 400);
  return id;
};

const ALIASES = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'image/heif': 'image/heic', 'image/x-png': 'image/png' };
const BY_EXTENSION = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heic', webp: 'image/webp', txt: 'text/plain' };

/** Dateityp aus dem Inhalt, wo er eindeutig ist. */
function sniff(data) {
  if (isPdf(data)) return 'application/pdf';
  const b = Buffer.from(data.buffer, data.byteOffset, Math.min(data.length, 16));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|heim|heis|mif1|msf1)$/.test(b.toString('latin1', 8, 12))) return 'image/heic';
  return null;
}

function cleanName(name) {
  const n = basename(String(name ?? '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return n && n !== '.' && n !== '..' ? n : 'Dokument';
}

/** Prüft Inhalt, Größe und Typ; liefert `{ name, type, data }` mit erkanntem Typ. */
export function checkUpload({ name, type, data }) {
  if (!data || !(data instanceof Uint8Array) || !data.length) throw new DocumentError('Die Datei ist leer.', 400);
  if (data.length > MAX_DOCUMENT) throw new DocumentError(`Die Datei ist zu groß (höchstens ${MAX_DOCUMENT / 1024 / 1024} MB).`, 413);
  const cleanedName = cleanName(name);
  const declared = String(type ?? '').split(';')[0].trim().toLowerCase();
  const normalized = ALIASES[declared] ?? declared;
  const sniffed = sniff(data);
  let detected;
  if (sniffed === 'application/pdf') detected = sniffed;
  else if (normalized === 'application/pdf') throw new DocumentError('Das ist keine PDF-Datei.', 415);
  else if (ALLOWED_TYPES.includes(normalized)) detected = normalized;
  else if (!normalized || normalized === 'application/octet-stream') {
    detected = sniffed ?? BY_EXTENSION[cleanedName.split('.').pop().toLowerCase()] ?? null;
    if (detected === 'application/pdf') detected = null; // Endung .pdf ohne PDF-Inhalt
  }
  if (!detected) throw new DocumentError('Dieser Dateityp geht nicht (erlaubt: PDF, JPEG, PNG, HEIC, WebP, Text).', 415);
  return { name: cleanedName, type: detected, data: Buffer.from(data.buffer, data.byteOffset, data.length) };
}

const META = ['id', 'name', 'type', 'size', 'uploaded', 'source'];
const pick = (entry) => Object.fromEntries(META.map((k) => [k, entry[k]]));

export function createDocumentStore({ dir, secretBox, keyring, now = () => new Date() }) {
  if (!dir) throw new Error('createDocumentStore braucht dir');
  const inboxDir = join(dir, 'eingang');
  const sealedDir = join(dir, 'ablage');
  const inboxFile = (id) => join(inboxDir, `${checkId(id)}.json`);
  const sealedFile = (id) => join(sealedDir, `${checkId(id)}.vcdok`);
  const context = (id) => `dokument:${id}`;
  const newId = () => randomBytes(16).toString('hex');

  function publicKey() {
    const key = keyring?.isSetUp() ? keyring.get()?.publicKey : null;
    if (!key) throw new DocumentError('Zuerst unter /dokumente einen Passkey einrichten.', 409, 'NO_KEYRING');
    return key;
  }

  function readEntry(id) {
    const file = inboxFile(id);
    if (!existsSync(file)) throw new DocumentError('Kein Upload mit dieser ID im Eingang.', 404);
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new DocumentError('Der Upload im Eingang ist nicht lesbar.', 500);
    }
  }

  async function encryptTo(id, { name, type, data }) {
    const envelope = await encryptFor(publicKey(), new Uint8Array(data.buffer, data.byteOffset, data.length), { name, type });
    mkdirSync(sealedDir, { recursive: true, mode: 0o700 });
    writePrivate(sealedFile(id), Buffer.from(envelope.buffer, envelope.byteOffset, envelope.length));
    return { id, name, type, size: data.length };
  }

  /** Dateien im Eingang als `{ id, file, entry }`; `entry` ist `null`, wenn die Datei nicht lesbar ist. */
  function inboxFiles() {
    if (!existsSync(inboxDir)) return [];
    const out = [];
    for (const f of readdirSync(inboxDir)) {
      const id = f.endsWith('.json') ? f.slice(0, -5) : null;
      if (!isDocumentId(id)) continue;
      const file = join(inboxDir, f);
      let entry = null;
      try {
        entry = JSON.parse(readFileSync(file, 'utf8'));
        if (entry?.id !== id) entry = null;
      } catch {
        entry = null;
      }
      out.push({ id, file, entry });
    }
    return out;
  }

  function readInbox(id) {
    const entry = readEntry(id);
    const opened = secretBox.open(entry.sealed, context(id));
    if (typeof opened !== 'string') throw new DocumentError('Der Upload lässt sich nicht öffnen (Schlüssel geändert?).', 500);
    return { meta: pick(entry), data: Buffer.from(opened, 'base64') };
  }

  return {
    /** Upload in den Eingang; liefert die Metadaten (ohne Inhalt). */
    addToInbox({ name, type, data, source = 'formular' }) {
      const file = checkUpload({ name, type, data });
      const id = newId();
      const entry = {
        id,
        name: file.name,
        type: file.type,
        size: file.data.length,
        uploaded: now().toISOString(),
        source: String(source ?? 'formular').slice(0, 40),
      };
      mkdirSync(inboxDir, { recursive: true, mode: 0o700 });
      writePrivate(inboxFile(id), JSON.stringify({ ...entry, sealed: secretBox.seal(file.data.toString('base64'), context(id)) }));
      return entry;
    },

    /** Offene Uploads, neueste zuerst. */
    listInbox() {
      return inboxFiles()
        .filter((f) => f.entry)
        .map((f) => pick(f.entry))
        .sort((a, b) => String(b.uploaded).localeCompare(String(a.uploaded)) || a.id.localeCompare(b.id));
    },

    /** `{ meta, data }` eines Uploads; `data` als Buffer. */
    readInbox,

    /** Upload löschen; `false`, wenn es ihn nicht (mehr) gibt. */
    discard(id) {
      const file = inboxFile(id);
      if (!existsSync(file)) return false;
      rmSync(file, { force: true });
      return true;
    },

    /** Upload mit dem öffentlichen Schlüssel verschlüsseln, unter derselben ID ablegen, Eingang löschen. */
    async seal(id) {
      checkId(id);
      publicKey();
      const { meta, data } = readInbox(id);
      const result = await encryptTo(id, { name: meta.name, type: meta.type, data });
      rmSync(inboxFile(id), { force: true });
      return result;
    },

    /** Ohne Eingang direkt verschlüsseln (E5); liefert `{ id, name, type, size }`. */
    async storeDirect({ name, type, data }) {
      publicKey();
      return encryptTo(newId(), checkUpload({ name, type, data }));
    },

    /** Umschlag-Bytes eines abgelegten Dokuments. */
    readSealed(id) {
      const file = sealedFile(id);
      if (!existsSync(file)) throw new DocumentError('Kein verschlüsseltes Dokument mit dieser ID.', 404);
      return readFileSync(file);
    },

    hasSealed: (id) => isDocumentId(id) && existsSync(sealedFile(id)),

    /** Uploads löschen, die älter als `maxAgeDays` sind (unlesbare nach Dateizeit); liefert die Anzahl. */
    purge(maxAgeDays = INBOX_DAYS) {
      const limit = now().getTime() - maxAgeDays * 24 * 60 * 60 * 1000;
      let removed = 0;
      for (const { file, entry } of inboxFiles()) {
        let t = Date.parse(entry?.uploaded);
        if (!Number.isFinite(t)) t = statSync(file).mtimeMs;
        if (t < limit) {
          rmSync(file, { force: true });
          removed++;
        }
      }
      return removed;
    },
  };
}
