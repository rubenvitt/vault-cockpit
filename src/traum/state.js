import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Laufzustand des Traums: Wasserstand je Eintrag, offene Punkte, erster/letzter Lauf. */
export function createTraumState({ file }) {
  let s = { done: {}, open: {}, firstRunDay: null, lastRun: null };
  if (existsSync(file)) {
    try {
      s = { ...s, ...JSON.parse(readFileSync(file, 'utf8')) };
    } catch (e) {
      // Nie still zurücksetzen: sonst gingen alle Wasserstände verloren.
      throw new Error(`Traum-Zustand ${file} ist beschädigt (${e.message}) – bitte prüfen oder bewusst entfernen`);
    }
  }
  const save = () => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, file);
  };
  const setStatus = (id, status, by = null) => {
    if (!s.open[id]) return false;
    Object.assign(s.open[id], { status, by });
    save();
    return true;
  };
  return {
    done: (id) => s.done[id] ?? null,
    markDone(entries) { for (const e of entries) s.done[e.id] = e.hash; save(); },
    openItems: () => Object.values(s.open),
    // Bekannte Punkte behalten ihren Status.
    upsertOpen(items) { for (const i of items) s.open[i.id] ??= { by: null, ...i }; save(); },
    resolveOpen: (id, by) => setStatus(id, 'erledigt', by),
    reportedOpen: (id) => setStatus(id, 'gemeldet'),
    markLegacyEmitted(ids) { for (const id of ids) if (s.open[id]) s.open[id].legacyEmitted = true; save(); },
    firstRunDay: () => s.firstRunDay,
    setFirstRunDay(d) { s.firstRunDay = d; save(); },
    lastRun: () => s.lastRun,
    setLastRun(iso) { s.lastRun = iso; save(); },
  };
}
