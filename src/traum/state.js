import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Laufzustand des Traums: Wasserstand je Eintrag, offene Punkte, erster/letzter Lauf und
 * die Zunder-Aufgaben des Traums (VCP-172) je Herkunft, samt Zähler für neu Anlegen nach Rückgängig.
 */
export function createTraumState({ file }) {
  let s = { done: {}, open: {}, firstRunDay: null, lastRun: null, tasks: {}, taskGen: {} };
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
    // Rückgängig eines Laufs: die Einträge kommen in der nächsten Nacht wieder.
    unmarkDone(ids) { for (const id of ids) delete s.done[id]; save(); },
    openItems: () => Object.values(s.open),
    // Bekannte Punkte behalten ihren Status.
    upsertOpen(items) { for (const i of items) s.open[i.id] ??= { by: null, ...i }; save(); },
    resolveOpen: (id, by) => setStatus(id, 'erledigt', by),
    reportedOpen: (id) => setStatus(id, 'gemeldet'),
    /** Erledigte Punkte wieder auf `offen` (Rückgängig); liefert die Zahl. */
    reopenOpen(ids) {
      const hit = ids.filter((id) => s.open[id]?.status === 'erledigt');
      for (const id of hit) Object.assign(s.open[id], { status: 'offen', by: null });
      save();
      return hit.length;
    },
    markLegacyEmitted(ids) { for (const id of ids) if (s.open[id]) s.open[id].legacyEmitted = true; save(); },
    firstRunDay: () => s.firstRunDay,
    setFirstRunDay(d) { s.firstRunDay = d; save(); },
    lastRun: () => s.lastRun,
    setLastRun(iso) { s.lastRun = iso; save(); },

    // Zunder-Aufgaben (src/traum/aufgaben.js): `wartet` bis Zunder sie angelegt hat, dann `angelegt`.
    task: (herkunft) => s.tasks[herkunft] ?? null,
    tasks: () => Object.values(s.tasks),
    pendingTasks: () => Object.values(s.tasks).filter((t) => t.status === 'wartet'),
    tasksOfRun: (runId) => Object.values(s.tasks).filter((t) => t.runId === runId),
    queueTask(rec) { s.tasks[rec.herkunft] = { ...rec, status: 'wartet', error: null }; save(); },
    updateTask(herkunft, fields) {
      if (!s.tasks[herkunft]) return false;
      Object.assign(s.tasks[herkunft], fields);
      save();
      return true;
    },
    /** Nach Rückgängig: Aufzeichnung weg, der Zähler macht den nächsten `client_ref` neu. */
    forgetTask(herkunft) {
      if (!s.tasks[herkunft]) return;
      delete s.tasks[herkunft];
      s.taskGen[herkunft] = (s.taskGen[herkunft] ?? 0) + 1;
      save();
    },
    taskGen: (herkunft) => s.taskGen[herkunft] ?? 0,
  };
}
