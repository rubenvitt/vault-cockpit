import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import {
  readFileSync, writeFileSync, renameSync, unlinkSync, rmdirSync, mkdirSync, readdirSync,
  statSync, lstatSync, utimesSync, existsSync, realpathSync,
} from 'node:fs';
import { join, dirname, resolve, sep } from 'node:path';
import { mergeFile, conflictName } from './merge.js';
import { compileExclude } from '../exclude.js';

/**
 * Journal des eigenen Syncs (VCP-120): Der Vault-Ordner auf dem Server bleibt
 * die Wahrheit, das Journal merkt sich, welche Fassung jeder Datei die Geräte
 * schon kennen.
 *
 * - `files`: je Pfad die aktuelle Fassung (Hash, Größe, mtime) und die
 *   Änderungsnummer `seq`, die bei jeder Änderung global hochzählt. Gelöschte
 *   Dateien bleiben als Grabstein (`hash` NULL) stehen, damit Geräte das
 *   Löschen mitbekommen. `changes(since)` ist deshalb einfach „alle Zeilen mit
 *   größerem seq“, ohne eigenes Änderungsprotokoll.
 * - Blobs: jede gesehene Fassung bis `maxBlobBytes` content-adressiert unter `blobDir`. Sie sind
 *   die gemeinsame Basis für den 3-Wege-Merge (VCP-122) und den
 *   Versionsverlauf (VCP-124).
 * - `versions` (VCP-124): jede Änderung einer Datei als eigene Zeile (Hash,
 *   Größe, Zeitpunkt, Gerät), auch das Löschen (`hash` NULL). Daraus kommen
 *   der Verlauf je Datei und der Papierkorb (gelöschte Dateien, deren letzte
 *   Fassung noch als Blob da ist). `prune` vergisst Fassungen nach der
 *   Aufbewahrung und räumt Blobs weg, auf die nichts mehr zeigt; die aktuelle
 *   Fassung jeder Datei bleibt immer.
 *
 * Schreiben geht mit Basis-Hash: Das Gerät sagt, welche Fassung es zuletzt
 * kannte (`null` = gab es nicht). Weicht der Stand auf dem Server ab, wird
 * nichts überschrieben (VCP-122): Der Server führt beide Fassungen per
 * 3-Wege-Merge zusammen (siehe merge.js) oder behält seine und legt die des
 * Geräts als Konfliktkopie daneben. Löschen gegen Ändern: Ändern gewinnt.
 * Vor jeder Prüfung wird die Datei auf der Platte neu angesehen, denn das
 * Cockpit selbst (Bearbeiten, Capture, Brücke) schreibt am Journal vorbei.
 *
 * Synchronisiert wird jede Datei des Vaults außer versteckten Pfaden (ein
 * Teil beginnt mit „.“: `.obsidian`, `.trash`, `.git`) und der
 * Ausschlussliste aus den Einstellungen (`exclude`, VCP-139, siehe
 * ../exclude.js). Ausgeschlossenes führt das Journal nicht (der Nachscan
 * macht vorher Bekanntes zum Grabstein), `snapshot` und `changes` lassen es
 * auch als Grabstein weg: Geräte behalten ihre Kopie, nichts wird gelöscht.
 * Fällt ein Muster weg, findet der nächste Scan die Dateien neu. Die
 * Ausschlüsse der Policy gelten bewusst nicht, sie regeln den Index, nicht
 * welche Dateien zum Vault gehören.
 */

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** Größere Fassungen (Videos, große PDFs) kommen nicht in den Blob-Speicher, sonst liegt der Vault doppelt auf der Platte. */
export const MAX_BLOB_BYTES = 5 * 1024 * 1024;
const MAX_PATH_LENGTH = 1024;

export class SyncPathError extends Error {}

/** Gemeinsamer Anfang zweier Fassungen in ganzen Zeilen; null, wenn es keinen gibt. */
function commonPrefix(a, b) {
  let end = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n && a[i] === b[i]; i += 1) if (a[i] === 0x0a) end = i + 1;
  return end > 0 ? a.subarray(0, end) : null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (
  path     TEXT PRIMARY KEY,
  hash     TEXT,
  size     INTEGER NOT NULL DEFAULT 0,
  mtime    INTEGER NOT NULL DEFAULT 0,
  seq      INTEGER NOT NULL,
  device   TEXT
);
CREATE INDEX IF NOT EXISTS files_seq ON files(seq);
CREATE INDEX IF NOT EXISTS files_hash ON files(hash);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS devices (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  client     TEXT,
  seen_at    INTEGER,
  pull_at    INTEGER,
  push_at    INTEGER,
  cursor     INTEGER
);
-- Schattenbetrieb (VCP-133): Abweichungen, die Geräte beim Vergleichen melden.
-- Eine Zeile je Gerät, Pfad und Art; \`resolved_at\` gesetzt, sobald sie weg ist.
CREATE TABLE IF NOT EXISTS shadow_diffs (
  device      TEXT NOT NULL,
  path        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  since       INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  resolved_at INTEGER,
  PRIMARY KEY (device, path, kind, since)
);
-- Verlauf (VCP-124): jede Fassung jeder Datei, Löschen als hash NULL.
CREATE TABLE IF NOT EXISTS versions (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  path    TEXT NOT NULL,
  hash    TEXT,
  size    INTEGER NOT NULL DEFAULT 0,
  at      INTEGER NOT NULL,
  seq     INTEGER NOT NULL,
  device  TEXT
);
CREATE INDEX IF NOT EXISTS versions_path ON versions(path, id);
CREATE INDEX IF NOT EXISTS versions_hash ON versions(hash);
CREATE INDEX IF NOT EXISTS versions_at ON versions(at);
CREATE TABLE IF NOT EXISTS shadow_reports (
  device   TEXT PRIMARY KEY,
  at       INTEGER NOT NULL,
  compared INTEGER NOT NULL,
  open     INTEGER NOT NULL
);
`;

/** Arten einer Abweichung im Schattenbetrieb. */
export const SHADOW_KINDS = ['only_local', 'only_server', 'different'];

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Prüft einen Vault-relativen Pfad, wie ihn ein Gerät schickt, und gibt ihn
 * unverändert zurück. Abgelehnt: leer, absolut, `..`, leere Teile, Backslash,
 * Steuerzeichen, versteckte Teile, zu lang.
 */
export function checkSyncPath(raw) {
  if (typeof raw !== 'string' || !raw) throw new SyncPathError('Pfad fehlt');
  if (raw.length > MAX_PATH_LENGTH) throw new SyncPathError('Pfad ist zu lang');
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) throw new SyncPathError('Pfad enthält unzulässige Zeichen');
  const parts = raw.split('/');
  for (const part of parts) {
    if (!part) throw new SyncPathError('Pfad hat leere Teile oder beginnt mit „/“');
    if (part === '..' || part === '.') throw new SyncPathError('Pfad darf nicht „..“ oder „.“ enthalten');
    if (part.startsWith('.')) throw new SyncPathError('Versteckte Pfade werden nicht synchronisiert');
  }
  return raw;
}

const isHidden = (rel) => rel.split('/').some((part) => part.startsWith('.'));
const toPosix = (p) => p.split(sep).join('/');

export function createSyncJournal({
  vaultPath,
  dbPath,
  blobDir,
  maxFileBytes = MAX_FILE_BYTES,
  maxBlobBytes = MAX_BLOB_BYTES,
  now = Date.now,
  logger = console,
  // Schattenbetrieb (VCP-133): neben einem anderen Sync nur lesen, nie schreiben.
  readOnly = false,
  // Ausschlussmuster (VCP-139), änderbar mit setExclude.
  exclude = [],
}) {
  let excludeList = [...exclude];
  let excluded = compileExclude(excludeList);
  const checkIncluded = (rel) => {
    if (excluded(rel)) throw new SyncPathError('Pfad ist vom Sync ausgeschlossen (Einstellungen → Sync)');
    return rel;
  };
  const root = resolve(vaultPath);
  mkdirSync(blobDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(SCHEMA);

  const stmt = {
    get: db.prepare('SELECT path, hash, size, mtime, seq, device FROM files WHERE path = ?'),
    sameCase: db.prepare('SELECT path FROM files WHERE lower(path) = lower(?) AND path <> ? AND hash IS NOT NULL LIMIT 1'),
    upsert: db.prepare(`INSERT INTO files (path, hash, size, mtime, seq, device) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET hash = excluded.hash, size = excluded.size, mtime = excluded.mtime, seq = excluded.seq, device = excluded.device`),
    // Gleiche Fassung, nur neue mtime auf der Platte: kein neues seq.
    touch: db.prepare('UPDATE files SET size = ?, mtime = ? WHERE path = ?'),
    live: db.prepare('SELECT path, hash, size, mtime, seq FROM files WHERE hash IS NOT NULL ORDER BY path'),
    since: db.prepare('SELECT path, hash, size, mtime, seq, device FROM files WHERE seq > ? ORDER BY seq LIMIT ?'),
    maxSeq: db.prepare('SELECT max(seq) AS seq FROM files'),
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    device: db.prepare(`INSERT INTO devices (id, name, client, seen_at, pull_at, push_at, cursor) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, client = coalesce(excluded.client, devices.client), seen_at = excluded.seen_at,
        pull_at = coalesce(excluded.pull_at, devices.pull_at), push_at = coalesce(excluded.push_at, devices.push_at),
        cursor = coalesce(excluded.cursor, devices.cursor)`),
    devices: db.prepare('SELECT id, name, client, seen_at, pull_at, push_at, cursor FROM devices ORDER BY seen_at DESC'),
    openDiffs: db.prepare('SELECT path, kind, since FROM shadow_diffs WHERE device = ? AND resolved_at IS NULL'),
    addDiff: db.prepare('INSERT OR IGNORE INTO shadow_diffs (device, path, kind, since, last_seen) VALUES (?, ?, ?, ?, ?)'),
    seeDiff: db.prepare('UPDATE shadow_diffs SET last_seen = ? WHERE device = ? AND path = ? AND kind = ? AND resolved_at IS NULL'),
    resolveDiff: db.prepare('UPDATE shadow_diffs SET resolved_at = ? WHERE device = ? AND path = ? AND kind = ? AND resolved_at IS NULL'),
    setReport: db.prepare(`INSERT INTO shadow_reports (device, at, compared, open) VALUES (?, ?, ?, ?)
      ON CONFLICT(device) DO UPDATE SET at = excluded.at, compared = excluded.compared, open = excluded.open`),
    reports: db.prepare(`SELECT r.device, d.name, d.client, r.at, r.compared, r.open FROM shadow_reports r LEFT JOIN devices d ON d.id = r.device ORDER BY d.name`),
    diffs: db.prepare(`SELECT s.device, d.name, s.path, s.kind, s.since, s.last_seen, s.resolved_at FROM shadow_diffs s LEFT JOIN devices d ON d.id = s.device
      WHERE s.resolved_at IS NULL OR s.resolved_at >= ? ORDER BY d.name, s.resolved_at IS NOT NULL, s.since`),
    pruneDiffs: db.prepare('DELETE FROM shadow_diffs WHERE resolved_at IS NOT NULL AND resolved_at < ?'),
    forgetDevice: db.prepare('DELETE FROM devices WHERE id = ?'),
    forgetDiffs: db.prepare('DELETE FROM shadow_diffs WHERE device = ?'),
    forgetReport: db.prepare('DELETE FROM shadow_reports WHERE device = ?'),
    addVersion: db.prepare('INSERT INTO versions (path, hash, size, at, seq, device) VALUES (?, ?, ?, ?, ?, ?)'),
    history: db.prepare(`SELECT v.id, v.hash, v.size, v.at, v.device, d.name FROM versions v LEFT JOIN devices d ON d.id = v.device
      WHERE v.path = ? ORDER BY v.id DESC LIMIT ?`),
    version: db.prepare('SELECT id, path, hash, size, at FROM versions WHERE path = ? AND hash = ? ORDER BY id DESC LIMIT 1'),
    // Papierkorb: gelöschte Dateien mit Zeitpunkt und Gerät des Löschens und der letzten Fassung davor.
    trash: db.prepare(`SELECT f.path, g.at AS deleted_at, g.device, d.name,
        (SELECT v.hash FROM versions v WHERE v.path = f.path AND v.hash IS NOT NULL ORDER BY v.id DESC LIMIT 1) AS last_hash,
        (SELECT v.size FROM versions v WHERE v.path = f.path AND v.hash IS NOT NULL ORDER BY v.id DESC LIMIT 1) AS last_size
      FROM files f
      JOIN versions g ON g.id = (SELECT max(id) FROM versions WHERE path = f.path)
      LEFT JOIN devices d ON d.id = g.device
      WHERE f.hash IS NULL AND g.hash IS NULL
      ORDER BY g.at DESC, f.path LIMIT ?`),
    pruneVersions: db.prepare('DELETE FROM versions WHERE at < ? AND id NOT IN (SELECT max(id) FROM versions GROUP BY path)'),
    hashUsed: db.prepare('SELECT 1 FROM versions WHERE hash = ? UNION ALL SELECT 1 FROM files WHERE hash = ? LIMIT 1'),
  };

  // Den Verlauf gibt es seit VCP-124: Bestehende Dateien bekommen einmal ihre jetzige Fassung als Anfang.
  if (!stmt.getMeta.get('versions')) {
    db.exec('BEGIN');
    try {
      db.exec('INSERT INTO versions (path, hash, size, at, seq, device) SELECT path, hash, size, mtime, seq, device FROM files WHERE hash IS NOT NULL ORDER BY seq');
      stmt.setMeta.run('versions', '1');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // seq zählt nur hoch, auch über Grabsteine hinweg; `meta.seq` hält den
  // Stand, falls die höchste Zeile einmal verschwindet.
  let seq = Math.max(Number(stmt.maxSeq.get().seq ?? 0), Number(stmt.getMeta.get('seq')?.value ?? 0));
  const nextSeq = () => {
    seq += 1;
    stmt.setMeta.run('seq', String(seq));
    return seq;
  };

  const realRoot = realpathSync(root);
  const abs = (rel) => {
    const full = resolve(root, rel);
    if (!full.startsWith(root + sep)) throw new SyncPathError('Pfad liegt außerhalb des Vaults');
    // Kein Symlink im Vault darf aus ihm hinausführen: den nächsten vorhandenen Vorfahren auflösen.
    let probe = full;
    while (!existsSync(probe)) probe = dirname(probe);
    const real = realpathSync(probe);
    if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new SyncPathError('Pfad liegt außerhalb des Vaults');
    // Auch nicht über einen Symlink in einen versteckten Ordner (.obsidian, .trash …).
    if (real !== realRoot && isHidden(toPosix(real.slice(realRoot.length + 1)))) throw new SyncPathError('Versteckte Pfade werden nicht synchronisiert');
    return full;
  };

  const blobPath = (hash) => join(blobDir, hash.slice(0, 2), hash.slice(2));

  function storeBlob(hash, data) {
    const target = blobPath(hash);
    if (existsSync(target)) return;
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, target);
  }

  const row = (r) => (r ? { path: r.path, hash: r.hash ?? null, size: Number(r.size), mtime: Number(r.mtime), seq: Number(r.seq) } : null);

  /** Hält eine Fassung fest; gleicher Hash wie bisher zählt nicht als Änderung. */
  function record(rel, { hash, size = 0, mtime = 0, data = null, device = null }) {
    const prev = stmt.get.get(rel);
    if (prev && (prev.hash ?? null) === hash) {
      if (hash && (Number(prev.size) !== size || Number(prev.mtime) !== mtime)) stmt.touch.run(size, mtime, rel);
      return { changed: false, entry: row({ ...prev, size, mtime }) };
    }
    if (!prev && hash === null) return { changed: false, entry: null };
    if (hash && data && data.length <= maxBlobBytes) storeBlob(hash, data);
    const s = nextSeq();
    stmt.upsert.run(rel, hash, size, mtime, s, device);
    stmt.addVersion.run(rel, hash, size, now(), s, device);
    return { changed: true, entry: row({ path: rel, hash, size, mtime, seq: s }) };
  }

  /**
   * Sieht eine Datei auf der Platte neu an und gleicht das Journal ab.
   * Liest den Inhalt nur, wenn sich Größe oder mtime geändert haben.
   */
  function refresh(rel, { device = null } = {}) {
    const full = abs(rel);
    let st = null;
    try {
      st = lstatSync(full);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    }
    if (!st || !st.isFile()) return record(rel, { hash: null, device });
    const mtime = Math.floor(st.mtimeMs);
    const prev = stmt.get.get(rel);
    if (prev?.hash && Number(prev.size) === st.size && Number(prev.mtime) === mtime) return { changed: false, entry: row(prev) };
    if (st.size > maxFileBytes) {
      logger.warn?.(`Sync: ${rel} ist größer als ${Math.round(maxFileBytes / 1024 / 1024)} MB und wird nicht synchronisiert`);
      return { changed: false, entry: row(prev), tooLarge: true };
    }
    const data = readFileSync(full);
    return record(rel, { hash: sha256(data), size: st.size, mtime, data, device });
  }

  function readBlob(hash) {
    if (!/^[0-9a-f]{64}$/.test(String(hash))) return null;
    try {
      return readFileSync(blobPath(hash));
    } catch {
      return null;
    }
  }

  /** Schreibt atomar (Temp-Datei, dann umbenennen) und hält die neue Fassung fest. */
  function write(rel, data, { mtime = null, device = null } = {}) {
    const full = abs(rel);
    mkdirSync(dirname(full), { recursive: true });
    const tmp = join(dirname(full), `.sync-${randomBytes(6).toString('hex')}.tmp`);
    writeFileSync(tmp, data);
    if (Number.isFinite(mtime) && mtime > 0) utimesSync(tmp, new Date(), new Date(mtime));
    renameSync(tmp, full);
    const st = statSync(full);
    return record(rel, { hash: sha256(data), size: st.size, mtime: Math.floor(st.mtimeMs), data, device }).entry;
  }

  /** Freier Name für eine Konfliktkopie neben `rel`, oder null. */
  function freeConflictName(rel, deviceName) {
    const date = new Date(now()).toISOString().slice(0, 10);
    for (let n = 1; n <= 50; n += 1) {
      const candidate = conflictName(rel, deviceName, date, n);
      try {
        checkSyncPath(candidate);
        if (existsSync(abs(candidate)) || stmt.sameCase.get(candidate, candidate)) continue;
      } catch {
        return null;
      }
      return candidate;
    }
    return null;
  }

  /** Freier Name „Notiz (wiederhergestellt).md“ neben `rel`, oder null. */
  function freeRestoreName(rel) {
    const slash = rel.lastIndexOf('/');
    const dir = slash >= 0 ? rel.slice(0, slash + 1) : '';
    const file = rel.slice(slash + 1);
    const dot = file.lastIndexOf('.');
    const stem = dot > 0 ? file.slice(0, dot) : file;
    const ext = dot > 0 ? file.slice(dot) : '';
    for (let n = 1; n <= 50; n += 1) {
      const candidate = `${dir}${stem} (wiederhergestellt${n > 1 ? ` ${n}` : ''})${ext}`;
      try {
        checkSyncPath(candidate);
        if (existsSync(abs(candidate)) || stmt.sameCase.get(candidate, candidate)) continue;
      } catch {
        return null;
      }
      return candidate;
    }
    return null;
  }

  /** Alle sichtbaren Dateien unter dem Vault (rekursiv, ohne versteckte, ohne Symlinks). */
  /** Unlesbare Unterordner landen in `unreadable` (mit „/“ am Ende); ist der Vault selbst unlesbar, bricht es ab. */
  function* walk(dir, unreadable) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (dir === root) throw err;
      logger.warn?.(`Sync: Ordner nicht lesbar: ${dir} (${err.message})`);
      unreadable.push(`${toPosix(dir.slice(root.length + 1))}/`);
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = join(dir, e.name);
      const rel = toPosix(full.slice(root.length + 1));
      if (excluded(rel, e.isDirectory())) continue;
      if (e.isDirectory()) yield* walk(full, unreadable);
      else if (e.isFile()) yield rel;
    }
  }

  return {
    /** Gleicht das ganze Journal mit der Platte ab; liefert die geänderten Pfade. */
    scan() {
      const changed = [];
      const seen = new Set();
      // Was in einem gerade unlesbaren Ordner liegt, gilt nicht als gelöscht.
      const unreadable = [];
      db.exec('BEGIN');
      try {
        for (const rel of walk(root, unreadable)) {
          seen.add(rel);
          try {
            if (refresh(rel).changed) changed.push(rel);
          } catch (err) {
            logger.warn?.(`Sync: ${rel} übersprungen (${err.message})`);
          }
        }
        for (const r of stmt.live.all()) {
          if (seen.has(r.path) || unreadable.some((p) => r.path.startsWith(p))) continue;
          if (record(r.path, { hash: null }).changed) changed.push(r.path);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return changed;
    },

    refresh: (rel, opts) => (excluded(checkSyncPath(rel)) ? null : refresh(rel, opts).entry),

    cursor: () => seq,

    /** Die geltende Ausschlussliste (Muster wie in den Einstellungen). */
    exclude: () => [...excludeList],

    /** Neue Ausschlussliste; `true`, wenn sie sich geändert hat (dann `scan` aufrufen). */
    setExclude(list) {
      const next = [...(list ?? [])];
      if (JSON.stringify(next) === JSON.stringify(excludeList)) return false;
      excludeList = next;
      excluded = compileExclude(next);
      return true;
    },

    /** Aktuelle Fassung aller vorhandenen Dateien, für den ersten Abgleich eines Geräts. */
    snapshot: () => ({ cursor: seq, files: stmt.live.all().filter((r) => !excluded(r.path)).map(row) }),

    /**
     * Alles mit seq > since, älteste zuerst; Grabsteine haben `hash: null`.
     * Ausgeschlossenes fehlt, zählt aber für den Cursor mit.
     */
    changes(since = 0, limit = 1000) {
      const rows = stmt.since.all(since, limit + 1).map(row);
      const more = rows.length > limit;
      const list = more ? rows.slice(0, limit) : rows;
      return { cursor: more ? list[list.length - 1].seq : seq, changes: list.filter((r) => !excluded(r.path)), more };
    },

    /** Aktueller Inhalt einer Datei samt Eintrag, oder null. */
    read(rel) {
      if (excluded(checkSyncPath(rel))) return null;
      const entry = refresh(rel).entry;
      if (!entry?.hash) return null;
      const data = readFileSync(abs(rel));
      // Zwischen Ansehen und Lesen geändert: dann zählt, was gelesen wurde.
      const hash = sha256(data);
      if (hash !== entry.hash) return { entry: refresh(rel).entry, data };
      return { entry, data };
    },

    /** Eine frühere Fassung über ihren Hash, oder null. */
    blob: readBlob,

    /**
     * Schreibt eine Datei. Ist `base` der aktuelle Hash (`null` = Datei gibt
     * es noch nicht), einfach so; ist der Stand schon der neue, gilt das als
     * Erfolg (wiederholter Upload). Sonst entscheidet `resolution`:
     * - `restored`: auf dem Server inzwischen gelöscht, die Änderung gewinnt;
     * - `merged`: beide Fassungen zusammengeführt, das Ergebnis liegt auf dem Server;
     * - `copy`: nicht zusammenführbar, der Server behält seine Fassung, die des
     *   Geräts liegt als Konfliktkopie (`copy`) daneben.
     */
    put(rel, data, { base = null, mtime = null, device = null, deviceName = null } = {}) {
      checkIncluded(checkSyncPath(rel));
      if (readOnly) return { ok: false, reason: 'read_only' };
      if (data.length > maxFileBytes) return { ok: false, reason: 'too_large' };
      const hash = sha256(data);
      const seen = refresh(rel);
      // Liegt dort eine Datei über der Grenze, kennt das Journal sie nicht: nicht überschreiben.
      if (seen.tooLarge) return { ok: false, reason: 'too_large' };
      const current = seen.entry;
      const currentHash = current?.hash ?? null;
      if (currentHash === hash) return { ok: true, entry: current, unchanged: true };
      if (!currentHash) {
        // Auf Geräten mit Dateisystem ohne Groß-/Kleinschreibung wären das zwei Dateien am selben Ort.
        const other = stmt.sameCase.get(rel, rel);
        if (other) return { ok: false, reason: 'case', current: row(stmt.get.get(other.path)) };
        const entry = write(rel, data, { mtime, device });
        return base ? { ok: true, entry, resolution: 'restored' } : { ok: true, entry };
      }
      if (currentHash === (base || null)) return { ok: true, entry: write(rel, data, { mtime, device }) };

      // Veraltete Basis: zusammenführen oder Konfliktkopie, nie überschreiben.
      const ours = readFileSync(abs(rel));
      // Gerade eben auf der Platte geändert: das Gerät soll es noch einmal versuchen.
      if (sha256(ours) !== currentHash) return { ok: false, reason: 'conflict', current: refresh(rel).entry };
      // Ohne Basis (beide haben die Datei neu angelegt, etwa dieselbe Tagesdatei des
      // Session-Journals): der gemeinsame Anfang beider Fassungen dient als Basis.
      // Ohne gemeinsamen Anfang bleibt es bei der Konfliktkopie.
      const baseData = base ? readBlob(base) : commonPrefix(ours, data);
      const merged = baseData && mergeFile(rel, baseData, ours, data);
      if (merged) {
        if (sha256(merged) === currentHash) return { ok: true, entry: current, unchanged: true, resolution: 'merged' };
        return { ok: true, entry: write(rel, merged, { device }), resolution: 'merged' };
      }
      const copyRel = freeConflictName(rel, deviceName ?? device);
      if (!copyRel) return { ok: false, reason: 'conflict', current };
      const copy = write(copyRel, data, { mtime, device });
      return { ok: true, entry: current, unchanged: true, resolution: 'copy', copy };
    },

    /** Löscht eine Datei, wenn `base` der aktuelle Hash ist. Schon weg gilt als Erfolg. */
    remove(rel, { base = null, device = null } = {}) {
      checkIncluded(checkSyncPath(rel));
      if (readOnly) return { ok: false, reason: 'read_only' };
      const seen = refresh(rel);
      if (seen.tooLarge) return { ok: false, reason: 'too_large' };
      const current = seen.entry;
      if (!current?.hash) return { ok: true, entry: current, unchanged: true };
      // Inzwischen geändert: Ändern gewinnt, die Datei bleibt.
      if (current.hash !== base) return { ok: true, entry: current, unchanged: true, resolution: 'kept' };
      const full = abs(rel);
      unlinkSync(full);
      // Leer gewordene Ordner aufräumen, bis zum Vault hinauf.
      for (let dir = dirname(full); dir.startsWith(root + sep); dir = dirname(dir)) {
        try {
          rmdirSync(dir);
        } catch {
          break;
        }
      }
      return { ok: true, entry: record(rel, { hash: null, device }).entry };
    },

    /**
     * Verlauf einer Datei (VCP-124), neueste Fassung zuerst: `hash` NULL heißt
     * gelöscht, `current` ist der Stand jetzt, `available`, ob der Blob noch da
     * ist (große Dateien kommen nie hinein). `device` ist der Gerätename, `null`
     * für den Server selbst (Cockpit, Obsidian Headless, Änderungen auf der Platte).
     */
    history(rel, { limit = 200 } = {}) {
      checkIncluded(checkSyncPath(rel));
      const current = refresh(rel).entry?.hash ?? null;
      return stmt.history.all(rel, limit).map((v, i) => ({
        id: Number(v.id),
        hash: v.hash ?? null,
        size: Number(v.size),
        at: new Date(Number(v.at)).toISOString(),
        device: v.device ? (v.name ?? 'entferntes Gerät') : null,
        current: i === 0 && (v.hash ?? null) === current,
        available: v.hash ? existsSync(blobPath(v.hash)) : false,
      }));
    },

    /** Papierkorb: gelöschte Dateien, deren letzte Fassung sich noch zurückholen lässt, zuletzt gelöschte zuerst. */
    trash({ limit = 500 } = {}) {
      return stmt.trash
        .all(limit)
        // Ausgeschlossenes (VCP-139) wird beim Scan zum Grabstein, liegt aber noch auf der Platte: kein Papierkorb.
        .filter((r) => r.last_hash && !excluded(r.path) && existsSync(blobPath(r.last_hash)))
        .map((r) => ({
          path: r.path,
          hash: r.last_hash,
          size: Number(r.last_size),
          deletedAt: new Date(Number(r.deleted_at)).toISOString(),
          device: r.device ? (r.name ?? 'entferntes Gerät') : null,
        }));
    },

    /**
     * Holt eine frühere Fassung zurück (Verlauf oder Papierkorb). Die Fassung
     * muss zu `rel` gehören und als Blob da sein. Gibt es die Datei, wird sie
     * überschrieben (ihr Stand bleibt im Verlauf). Mit `keep` (Papierkorb)
     * wird nie überschrieben: Liegt inzwischen etwas am Ort, auch in anderer
     * Schreibweise, kommt die Fassung unter einem freien Namen daneben.
     * Liefert `{ path, entry, unchanged, renamed }`.
     */
    restore(rel, hash, { device = null, keep = false } = {}) {
      checkIncluded(checkSyncPath(rel));
      if (!stmt.version.get(rel, String(hash))) return { ok: false, reason: 'unknown' };
      const data = readBlob(hash);
      if (!data) return { ok: false, reason: 'gone' };
      const seen = refresh(rel);
      if (seen.tooLarge) return { ok: false, reason: 'too_large' };
      const currentHash = seen.entry?.hash ?? null;
      if (currentHash === hash) return { ok: true, path: rel, entry: seen.entry, unchanged: true };
      let target = rel;
      if (keep ? currentHash || existsSync(abs(rel)) || stmt.sameCase.get(rel, rel) : !currentHash && (existsSync(abs(rel)) || stmt.sameCase.get(rel, rel))) {
        target = freeRestoreName(rel);
        if (!target) return { ok: false, reason: 'conflict' };
      }
      return { ok: true, path: target, entry: write(target, data, { device }), renamed: target !== rel };
    },

    /**
     * Aufbewahrung (VCP-124): vergisst Fassungen, die älter als `before` (ms)
     * sind, außer der jeweils letzten Zeile einer Datei (aktueller Stand oder
     * Grabstein). Danach löscht es Blobs, auf die keine Zeile mehr zeigt und
     * die älter als `graceMs` sind (frisch geschriebene sind vielleicht gerade
     * in Arbeit). Liefert `{ versions, blobs, bytes }`.
     */
    prune({ before, graceMs = 86_400_000 } = {}) {
      const versions = Number.isFinite(before) ? Number(stmt.pruneVersions.run(before).changes) : 0;
      let blobs = 0;
      let bytes = 0;
      const old = now() - graceMs;
      let dirs = [];
      try {
        dirs = readdirSync(blobDir, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[0-9a-f]{2}$/.test(d.name));
      } catch {
        return { versions, blobs, bytes };
      }
      for (const d of dirs) {
        const dir = join(blobDir, d.name);
        for (const name of readdirSync(dir)) {
          const hash = d.name + name;
          if (!/^[0-9a-f]{64}$/.test(hash)) continue;
          if (stmt.hashUsed.get(hash, hash)) continue;
          const file = join(dir, name);
          try {
            const st = statSync(file);
            if (st.mtimeMs > old) continue;
            unlinkSync(file);
            blobs += 1;
            bytes += st.size;
          } catch {
            /* schon weg */
          }
        }
        try {
          rmdirSync(dir);
        } catch {
          /* nicht leer */
        }
      }
      return { versions, blobs, bytes };
    },

    /** Merkt sich, dass ein Gerät da war (und ob es geholt oder geschickt hat). */
    seen({ id, name, client = null }, { pulled = false, pushed = false, cursor = null } = {}) {
      const t = now();
      stmt.device.run(id, name ?? null, client, t, pulled ? t : null, pushed ? t : null, cursor);
    },

    /**
     * Geräte, die sich gemeldet haben, zuletzt gesehene zuerst. `client` ist
     * die Kopfzeile `x-sync-client` (z. B. `obsidian-plugin/0.3.0`),
     * `lastSyncAt` der letzte echte Abgleich (holen oder schicken).
     */
    devices: () =>
      stmt.devices.all().map((d) => {
        const iso = (ms) => (ms ? new Date(Number(ms)).toISOString() : null);
        const last = Math.max(Number(d.pull_at ?? 0), Number(d.push_at ?? 0));
        return {
          id: d.id,
          name: d.name,
          client: d.client,
          seenAt: iso(d.seen_at),
          pullAt: iso(d.pull_at),
          pushAt: iso(d.push_at),
          lastSyncAt: iso(last),
          cursor: d.cursor == null ? null : Number(d.cursor),
        };
      }),

    /** Vergisst ein Gerät samt seinen Vergleichsberichten, etwa nach dem Widerruf seines Tokens. */
    forgetDevice(id) {
      db.exec('BEGIN');
      try {
        stmt.forgetDevice.run(id);
        stmt.forgetDiffs.run(id);
        stmt.forgetReport.run(id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    readOnly,

    /**
     * Vergleichsbericht eines Geräts im Schattenbetrieb: `diffs` sind alle
     * Abweichungen, die es gerade sieht (`since` = zuerst gesehen, ms). Was
     * vorher offen war und fehlt, gilt ab jetzt als aufgelöst, außer die Liste
     * ist gekürzt (`truncated`).
     */
    report(dev, { compared = 0, diffs = [], truncated = false }) {
      const t = now();
      const key = (d) => `${d.kind}\u0000${d.path}`;
      // Ausgeschlossenes ist keine Abweichung (auch nicht von Geräten, die die Liste noch nicht kennen).
      const current = new Map(diffs.filter((d) => !excluded(d.path)).map((d) => [key(d), d]));
      db.exec('BEGIN');
      try {
        if (!truncated) {
          for (const d of stmt.openDiffs.all(dev.id)) {
            if (!current.has(key(d))) stmt.resolveDiff.run(t, dev.id, d.path, d.kind);
          }
        }
        for (const d of current.values()) {
          if (stmt.seeDiff.run(t, dev.id, d.path, d.kind).changes === 0) stmt.addDiff.run(dev.id, d.path, d.kind, Math.min(d.since ?? t, t), t);
        }
        stmt.setReport.run(dev.id, t, compared, truncated ? stmt.openDiffs.all(dev.id).length : current.size);
        // Aufgelöstes nach 30 Tagen vergessen.
        stmt.pruneDiffs.run(t - 30 * 86_400_000);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    /** Letzter Bericht je Gerät, mit den offenen und den aufgelösten Abweichungen (bis `since`, ms). */
    shadow({ since = now() - 30 * 86_400_000 } = {}) {
      const iso = (ms) => (ms == null ? null : new Date(Number(ms)).toISOString());
      // Offenes auf inzwischen ausgeschlossenen Pfaden zählt nicht mehr, auch vor dem nächsten Bericht.
      const all = stmt.diffs.all(since).filter((d) => d.resolved_at != null || !excluded(d.path));
      return stmt.reports.all().map((r) => ({
        device: r.device,
        name: r.name,
        client: r.client,
        at: iso(r.at),
        compared: Number(r.compared),
        diffs: all
          .filter((d) => d.device === r.device)
          .map((d) => ({ path: d.path, kind: d.kind, since: iso(d.since), lastSeen: iso(d.last_seen), resolvedAt: iso(d.resolved_at) })),
      }));
    },

    close: () => db.close(),
  };
}
