import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, realpathSync, rmSync, readdirSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve, isAbsolute, sep } from 'node:path';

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

  const readManifest = (runId) => {
    const file = join(runDir(runId), 'manifest.json');
    if (!existsSync(file)) throw new Error(`Lauf "${runId}" nicht gefunden`);
    return JSON.parse(readFileSync(file, 'utf8'));
  };
  const writeManifest = (runId, m) => atomicWrite(join(runDir(runId), 'manifest.json'), JSON.stringify(m, null, 2));
  const currentHash = (abs) => (existsSync(abs) ? sha(readFileSync(abs)) : null);

  return {
    begin(runId) {
      const d = runDir(runId);
      if (existsSync(join(d, 'manifest.json'))) throw new Error(`Lauf "${runId}" existiert bereits`);
      writeManifest(runId, { runId, startedAt: now().toISOString(), sealed: false, files: {} });
    },

    before(runId, relPath) {
      const abs = resolveInVault(relPath);
      const m = readManifest(runId);
      if (m.sealed) throw new Error(`Lauf "${runId}" ist abgeschlossen`);
      if (m.files[relPath]) return;
      const existed = existsSync(abs);
      // Erst der Inhalt, dann der Manifest-Eintrag: bricht es dazwischen ab, fehlt nur der Eintrag.
      if (existed) atomicWrite(join(runDir(runId), 'vorher', relPath), readFileSync(abs));
      m.files[relPath] = { existed };
      writeManifest(runId, m);
    },

    seal(runId) {
      const m = readManifest(runId);
      for (const [rel, f] of Object.entries(m.files)) f.after = currentHash(resolveInVault(rel));
      m.sealed = true;
      m.sealedAt = now().toISOString();
      writeManifest(runId, m);
    },

    list() {
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((n) => RUN_ID.test(n) && existsSync(join(dir, n, 'manifest.json')))
        .map((n) => readManifest(n))
        .map((m) => ({ runId: m.runId, startedAt: m.startedAt, sealedAt: m.sealedAt, restoredAt: m.restoredAt, files: Object.keys(m.files).length }))
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
    },

    restore(runId) {
      const m = readManifest(runId);
      const out = { restored: [], removed: [], skipped: [] };
      const skip = (path, reason) => out.skipped.push({ path, reason });
      for (const [rel, f] of Object.entries(m.files)) {
        if (m.restoredAt) { skip(rel, 'bereits rückgängig gemacht'); continue; }
        const abs = resolveInVault(rel);
        const cur = currentHash(abs);
        if (!f.existed && cur === null) continue; // schon weg, nichts zu tun
        if (f.after === undefined) { skip(rel, 'Lauf nicht abgeschlossen, Stand unklar'); continue; }
        if (cur !== f.after) { skip(rel, 'seitdem geändert'); continue; }
        if (!f.existed) {
          unlinkSync(abs);
          out.removed.push(rel);
        } else {
          atomicWrite(abs, readFileSync(join(runDir(runId), 'vorher', rel)));
          out.restored.push(rel);
        }
        onRestore(rel);
      }
      if (!m.restoredAt) {
        m.restoredAt = now().toISOString();
        writeManifest(runId, m);
      }
      return out;
    },

    purge(days = 90) {
      const cutoff = now().getTime() - days * DAY_MS;
      for (const r of this.list()) {
        if (new Date(r.startedAt).getTime() < cutoff) rmSync(join(dir, r.runId), { recursive: true, force: true });
      }
    },
  };
}
