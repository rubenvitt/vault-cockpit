import { execFile } from 'node:child_process';

/** Ruft mycel.py ohne Shell auf (Zeitlimit 120 s); liefert stdout. */
export function runMycel(args, { vaultPath, python = 'python3', script = '/app/vendor/mycel.py' }) {
  return new Promise((resolve, reject) => {
    execFile(python, [script, ...args], { cwd: vaultPath, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`mycel.py ${args[0] ?? ''} fehlgeschlagen: ${String(stderr).trim() || err.message}`));
      else resolve(stdout);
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
    conflicts: (findings?.conflicts ?? []).filter((c) => c.other),
    drafts: (findings?.consolidation ?? []).filter((c) => c.kind === 'Entwurf ohne Entscheidung'),
  };
}
