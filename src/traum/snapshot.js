import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, realpathSync, rmSync, readdirSync, unlinkSync, lstatSync } from 'node:fs';
import { join, dirname, resolve, isAbsolute, sep, posix } from 'node:path';

const RUN_ID = /^\d{4}-\d{2}-\d{2}-\d{4}$/;
const DAY_MS = 86_400_000;
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

function atomicWrite(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

/**
 * Vorher-Stände je Traum-Lauf und konservatives Rückgängig.
 * Rückgängig fasst nur Dateien an, die seit dem Lauf unverändert sind.
 */
export function createSnapshots({ dir, vaultPath, now = () => new Date(), onRestore = () => {} }) {
  const vaultReal = realpathSync(vaultPath);

  function runDir(runId) {
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error(`Ungültige Lauf-ID "${runId}"`);
    return join(dir, runId);
  }

  /** Absoluter Pfad im Vault; wirft bei Ausbruch (relativ, kein `..`, realpath des vorhandenen Elternteils). */
  function resolveInVault(relPath) {
    const bad = () => new Error(`Ungültiger Pfad "${relPath}": muss relativ sein und im Vault liegen`);
    if (typeof relPath !== 'string' || !relPath || isAbsolute(relPath) || relPath.split(/[\\/]/).includes('..')) throw bad();
    const abs = resolve(vaultPath, relPath);
    let probe = abs;
    while (!existsSync(probe)) probe = dirname(probe); // Symlink-Ziele zählen als vorhanden
    const real = realpathSync(probe);
    if (real !== vaultReal && !real.startsWith(vaultReal + sep)) throw bad();
    return abs;
  }

  // Nach der `..`-Prüfung: `./a`, `a//b` und `a/./b` sind derselbe Schlüssel.
  const normalizeKey = (rel) => posix.normalize(rel.replace(/\\/g, '/'));

  const readManifest = (runId) => {
    const file = join(runDir(runId), 'manifest.json');
    if (!existsSync(file)) throw new Error(`Lauf "${runId}" nicht gefunden`);
    return JSON.parse(readFileSync(file, 'utf8'));
  };
  const writeManifest = (runId, m) => atomicWrite(join(runDir(runId), 'manifest.json'), JSON.stringify(m, null, 2));
  const currentHash = (abs) => (existsSync(abs) ? sha(readFileSync(abs)) : null);

  /** Alle lesbaren Läufe; ein kaputtes Manifest wird übersprungen. */
  function listManifests() {
    if (!existsSync(dir)) return [];
    const out = [];
    for (const name of readdirSync(dir)) {
      if (!RUN_ID.test(name)) continue;
      try { out.push({ name, m: readManifest(name) }); } catch { /* kaputt oder unlesbar */ }
    }
    return out;
  }

  return {
    begin(runId) {
      const d = runDir(runId);
      if (existsSync(join(d, 'manifest.json'))) throw new Error(`Lauf "${runId}" existiert bereits`);
      writeManifest(runId, { runId, startedAt: now().toISOString(), sealed: false, files: {} });
    },

    before(runId, relPath) {
      const abs = resolveInVault(relPath);
      const key = normalizeKey(relPath);
      const m = readManifest(runId);
      if (m.sealed) throw new Error(`Lauf "${runId}" ist abgeschlossen`);
      if (m.files[key]) return;
      let st = null;
      try { st = lstatSync(abs); } catch { /* neue Datei */ }
      if (st?.isSymbolicLink()) throw new Error(`"${key}" ist ein Symlink und wird nicht gesichert`);
      if (st?.isDirectory()) throw new Error(`"${key}" ist ein Ordner und wird nicht gesichert`);
      // Erst der Inhalt, dann der Manifest-Eintrag: bricht es dazwischen ab, fehlt nur der Eintrag.
      if (st) atomicWrite(join(runDir(runId), 'vorher', key), readFileSync(abs));
      m.files[key] = { existed: !!st };
      writeManifest(runId, m);
    },

    /** Einzelne Datei vor dem Versiegeln zurücksetzen (z. B. nach Leck-Scan). */
    revertFile(runId, relPath) {
      const key = normalizeKey(relPath);
      const abs = resolveInVault(key);
      const m = readManifest(runId);
      if (m.sealed) throw new Error(`Lauf "${runId}" ist abgeschlossen, Einzel-Rückgängig nicht mehr möglich`);
      const f = m.files[key];
      if (!f) return 'unchanged';
      let result = 'unchanged';
      if (f.existed) {
        atomicWrite(abs, readFileSync(join(runDir(runId), 'vorher', key)));
        result = 'restored';
      } else if (existsSync(abs)) {
        unlinkSync(abs);
        result = 'removed';
      }
      delete m.files[key];
      writeManifest(runId, m);
      onRestore(key);
      return result;
    },

    seal(runId) {
      const m = readManifest(runId);
      if (m.sealed) throw new Error(`Lauf "${runId}" ist bereits abgeschlossen`);
      for (const [rel, f] of Object.entries(m.files)) f.after = currentHash(resolveInVault(rel));
      m.sealed = true;
      m.sealedAt = now().toISOString();
      writeManifest(runId, m);
    },

    /**
     * Eine Datei eines Laufs für den Vergleich: Vorher-Text, Hash nach dem Lauf, Text jetzt.
     * `null`, wenn Lauf oder Datei unbekannt sind; Symlinks und unlesbare Dateien zählen als fehlend.
     */
    fileOf(runId, relPath) {
      let m, key, abs;
      try {
        m = readManifest(runId);
        key = normalizeKey(relPath);
        abs = resolveInVault(key);
      } catch {
        return null;
      }
      const f = m.files[key];
      if (!f) return null;
      const text = (file) => {
        try {
          return lstatSync(file).isFile() ? readFileSync(file, 'utf8') : null;
        } catch {
          return null;
        }
      };
      return {
        existed: f.existed,
        after: f.after,
        before: f.existed ? text(join(runDir(runId), 'vorher', key)) : null,
        now: text(abs),
        restored: Boolean(m.restoredAt),
      };
    },

    /** Pfade, die der Lauf gesichert hat; leer bei unbekanntem Lauf. */
    paths(runId) {
      try {
        return Object.keys(readManifest(runId).files);
      } catch {
        return [];
      }
    },

    list() {
      return listManifests().map(({ m }) => ({ runId: m.runId, startedAt: m.startedAt, sealedAt: m.sealedAt, restoredAt: m.restoredAt, files: Object.keys(m.files).length }))
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
    },

    restore(runId) {
      const m = readManifest(runId);
      const out = { restored: [], removed: [], skipped: [] };
      const skip = (path, reason) => out.skipped.push({ path, reason });
      for (const [rel, f] of Object.entries(m.files)) {
        if (m.restoredAt) { skip(rel, 'bereits rückgängig gemacht'); continue; }
        try {
          const abs = resolveInVault(rel);
          const cur = currentHash(abs);
          if (!f.existed && cur === null) continue; // schon weg, nichts zu tun
          if (f.after === undefined) { skip(rel, 'Lauf nicht abgeschlossen, Stand unklar'); continue; }
          const saved = join(runDir(runId), 'vorher', rel);
          if (cur !== f.after) {
            // Gleich dem Vorher-Stand: ein früherer, an anderer Datei gescheiterter Versuch hat sie schon zurückgesetzt.
            if (!(f.existed && existsSync(saved) && cur === sha(readFileSync(saved)))) skip(rel, 'seitdem geändert');
            continue;
          }
          if (!f.existed) {
            unlinkSync(abs);
            out.removed.push(rel);
          } else {
            atomicWrite(abs, readFileSync(saved));
            out.restored.push(rel);
          }
          onRestore(rel);
        } catch (e) {
          skip(rel, `Fehler: ${e.message}`);
        }
      }
      // Nur ein Fehler lässt den Lauf offen für einen neuen Versuch; „seitdem geändert“ ist entschieden.
      if (!m.restoredAt && !out.skipped.some((x) => x.reason.startsWith('Fehler: '))) {
        m.restoredAt = now().toISOString();
        writeManifest(runId, m);
      }
      return out;
    },

    purge(days = 90) {
      const cutoff = now().getTime() - days * DAY_MS;
      for (const { name, m } of listManifests()) {
        if (new Date(m.startedAt).getTime() < cutoff) rmSync(join(dir, name), { recursive: true, force: true });
      }
    },
  };
}
