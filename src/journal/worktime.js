import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOURNAL_FOLDER } from './journal.js';

/**
 * Schickt das Session-Journal an r-worktime (`POST /api/tracking/journal`):
 * die Tagesdateien `_System/journal/<sphäre>/<tag>.md` der letzten Tage, sobald
 * sie sich ändern. r-worktime ersetzt je Datei die Einträge des Tags, doppeltes
 * Senden schadet also nicht. Aus, solange `WORKTIME_URL` oder `WORKTIME_TOKEN` fehlt.
 */

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.md$/;
const SPHERE = /^[a-z]{1,20}$/;
const BATCH = 20;
// r-worktime nimmt höchstens 200.000 Zeichen je Datei an
const MAX_CHARS = 190_000;

/** Vault-relativer Pfad einer Journal-Tagesdatei? */
export function isJournalDayFile(path) {
  const parts = String(path).split('/');
  const base = JOURNAL_FOLDER.split('/');
  return (
    parts.length === base.length + 2 &&
    base.every((p, i) => parts[i] === p) &&
    SPHERE.test(parts.at(-2)) &&
    DAY_FILE.test(parts.at(-1))
  );
}

export function createWorktimePush({ vaultPath, url, token, days = 14, fetch = globalThis.fetch, now = Date.now, log = console }) {
  const enabled = Boolean(url && token);
  const endpoint = enabled ? new URL('/api/tracking/journal', url).toString() : null;
  // Pfad → Änderungszeit beim letzten erfolgreichen Senden. Nach einem
  // Neustart leer: dann geht das Zeitfenster einmal komplett raus.
  const sent = new Map();
  const status = { okAt: null, errorAt: null, error: null, files: 0 };
  let running = null;
  let again = false;
  let timer = null;

  /**
   * Geänderte Tagesdateien im Zeitfenster, älteste zuerst, dazu gelöschte, die
   * schon gesendet waren (`deleted`). Symlinks bleiben außen vor, damit nichts
   * von außerhalb des Vaults rausgeht.
   */
  function changedFiles() {
    const cutoff = new Date(now() - days * 86_400_000).toISOString().slice(0, 10);
    const root = join(vaultPath, JOURNAL_FOLDER);
    const files = [];
    const seen = new Set();
    let spheres = [];
    try {
      spheres = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && SPHERE.test(d.name));
    } catch {
      spheres = [];
    }
    for (const sphere of spheres) {
      for (const name of readdirSync(join(root, sphere.name))) {
        if (!DAY_FILE.test(name) || name.slice(0, 10) < cutoff) continue;
        const rel = `${JOURNAL_FOLDER}/${sphere.name}/${name}`;
        let st;
        try {
          st = lstatSync(join(vaultPath, rel));
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        seen.add(rel);
        if (sent.get(rel) !== st.mtimeMs) files.push({ rel, mtime: st.mtimeMs });
      }
    }
    // shortcut: kennt nur seit dem Start gesendete Dateien; was gelöscht wird, während das Cockpit aus ist, bleibt in r-worktime
    for (const rel of [...sent.keys()]) {
      if (seen.has(rel)) continue;
      // aus dem Zeitfenster gefallen heißt nicht gelöscht: vergessen, in r-worktime bleibt der Tag
      if (rel.split('/').at(-1).slice(0, 10) < cutoff) sent.delete(rel);
      else files.push({ rel, mtime: null, deleted: true });
    }
    return files.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  /** Leerer Tag: r-worktime löscht damit die Einträge von Tag und Sphäre. */
  function emptyDay(rel) {
    const [sphere, name] = rel.split('/').slice(-2);
    return `---\ndate: ${name.slice(0, 10)}\nsphere: ${sphere}\n---\n`;
  }

  async function send(batch) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ files: batch.map((f) => f.content) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`r-worktime antwortet ${res.status}`);
    const body = await res.json().catch(() => null);
    return Number(body?.data?.skipped ?? 0);
  }

  async function runOnce() {
    const files = changedFiles();
    let count = 0;
    let skipped = 0;
    for (let i = 0; i < files.length; i += BATCH) {
      const batch = [];
      for (const f of files.slice(i, i + BATCH)) {
        if (f.deleted) {
          batch.push({ ...f, content: emptyDay(f.rel) });
          continue;
        }
        let content;
        try {
          content = readFileSync(join(vaultPath, f.rel), 'utf8');
        } catch (err) {
          if (err.code === 'ENOENT') continue; // gerade verschwunden, nächster Lauf
          throw new Error(`${f.rel} nicht lesbar: ${err.code ?? err.message}`);
        }
        if (content.length > MAX_CHARS) {
          log.warn?.(`worktime: ${f.rel} ist zu groß, übersprungen`);
          sent.set(f.rel, f.mtime);
          continue;
        }
        batch.push({ ...f, content });
      }
      if (!batch.length) continue;
      skipped += await send(batch);
      for (const f of batch) {
        if (f.deleted) sent.delete(f.rel);
        else sent.set(f.rel, f.mtime);
      }
      count += batch.length;
    }
    // Verworfene Dateien gelten als gesendet (erst eine Änderung kann sie retten), der Fehler bleibt aber sichtbar
    if (skipped) throw new Error(`r-worktime hat ${skipped} Datei(en) ohne gültiges Frontmatter verworfen`);
    return count;
  }

  /** Ein Lauf; läuft schon einer, folgt direkt danach ein weiterer. */
  async function round() {
    if (!enabled) return;
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        try {
          const count = await runOnce();
          status.okAt = new Date(now()).toISOString();
          status.error = null;
          status.files += count;
          if (count) log.log?.(`worktime: ${count} Journal-Datei(en) gesendet`);
        } catch (err) {
          status.errorAt = new Date(now()).toISOString();
          status.error = err.message;
          log.error?.(`worktime: ${err.message}`);
        }
      } while (again);
    })();
    try {
      await running;
    } finally {
      running = null;
    }
  }

  return {
    enabled,
    round,
    /** Nach Änderungen im Vault: kurz sammeln, dann senden. */
    changed(paths) {
      if (!enabled || !(paths ?? []).some(isJournalDayFile)) return;
      clearTimeout(timer);
      timer = setTimeout(() => round(), 5_000);
      timer.unref?.();
    },
    status: () => ({ ...status }),
  };
}

/** Eintrag für die Seite „Zustand“. */
export function worktimeService(push) {
  const base = { id: 'worktime', name: 'Journal → r-worktime' };
  if (!push.enabled) return { ...base, state: 'off', summary: 'aus (WORKTIME_URL, WORKTIME_TOKEN)', facts: [] };
  const st = push.status();
  const failing = Boolean(st.error);
  return {
    ...base,
    state: failing ? 'error' : st.okAt ? 'ok' : 'unknown',
    summary: failing ? `Fehler: ${st.error}` : st.okAt ? 'überträgt geänderte Tagesdateien' : 'noch kein Lauf',
    lastOkAt: st.okAt,
    lastErrorAt: st.errorAt,
    lastError: st.error,
    facts: [{ label: 'Gesendet seit Start', value: `${st.files} Datei(en)` }],
  };
}
