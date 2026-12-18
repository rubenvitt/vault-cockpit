import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** vendor/mycel.py neben den Quellen (im Image /app/vendor/mycel.py). */
export const MYCEL_SCRIPT = fileURLToPath(new URL('../../vendor/mycel.py', import.meta.url));

/** Ruft mycel.py ohne Shell auf (Zeitlimit 120 s); liefert stdout. */
export function runMycel(args, { vaultPath, python = 'python3', script = MYCEL_SCRIPT }) {
  return new Promise((resolve, reject) => {
    execFile(python, [script, ...args], { cwd: vaultPath, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr).trim();
        const head = err.killed ? 'mycel.py nach 120 s abgebrochen' : `mycel.py ${args[0] ?? ''} fehlgeschlagen`;
        reject(new Error(msg ? `${head}: ${msg}` : err.killed ? head : `${head}: ${err.message}`));
      }
      else resolve(stdout);
    });
  });
}

const HIT = /^(.+):(\d+): [\w-]+ \(/;

/**
 * `mycel.py scan` über die Pfade (relativ zum Vault): Exit 0 → keine Treffer, Exit 1 mit
 * Trefferzeilen `pfad:zeile: art (anfang…)` → die Pfade mit Treffer. Alles andere wirft.
 * Die Ausgabe trägt den Anfang des Geheimnisses: sie landet nie in einer Meldung.
 */
export function runMycelScan(paths, { vaultPath, python = 'python3', script = MYCEL_SCRIPT }) {
  if (!paths.length) return Promise.resolve([]); // scan verlangt mindestens einen Pfad
  return new Promise((resolve, reject) => {
    execFile(python, [script, 'scan', ...paths], { cwd: vaultPath, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve([]);
      const lines = String(stdout).split('\n').filter((l) => l.trim());
      // Exit 1 heißt auch Absturz (Traceback) oder sys.exit("…"): Treffer nur mit leerem stderr und lauter Trefferzeilen.
      if (err.code === 1 && !String(stderr).trim() && lines.length && lines.every((l) => HIT.test(l))) {
        return resolve([...new Set(lines.map((l) => HIT.exec(l)[1]))]);
      }
      const why = err.killed ? 'nach 120 s abgebrochen' : typeof err.code === 'number' ? `Exit ${err.code}` : String(err.code ?? 'unbekannter Fehler');
      reject(new Error(`Secret-Scan (mycel.py scan) nicht gelaufen: ${why}`));
    });
  });
}

/** Widersprüche (Relationspaare) und Entwürfe ohne Entscheidung aus `lint --json`. */
export async function lintConflictsAndDrafts(vaultPath, { run = runMycel } = {}) {
  const out = await run(['lint', vaultPath, '--json'], { vaultPath });
  let findings;
  try {
    ({ findings } = JSON.parse(out));
  } catch (e) {
    throw new Error(`mycel.py lint lieferte kein gültiges JSON: ${e.message}`);
  }
  return {
    // Alle Befunde weiterreichen; Blockbefunde (ohne Gegenseite) tragen other: null.
    conflicts: (findings?.conflicts ?? []).map((c) => ({ ...c, other: c.other ?? null })),
    drafts: (findings?.consolidation ?? []).filter((c) => c.kind === 'Entwurf ohne Entscheidung'),
  };
}
