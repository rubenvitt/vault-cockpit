import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Laufzustand des Traums: Wasserstand je Eintrag, offene Punkte, erster/letzter Lauf und
 * die Zunder-Aufgaben des Traums (VCP-172) je Herkunft, samt Zähler für neu Anlegen nach Rückgängig.
 *
 * Status offener Punkte: `offen`, `altbestand`, `gemeldet` (einmal als fällig berichtet), `erledigt`,
 * seit VCP-173 dazu `uebernommen` (Zunder-Aufgabe, `task` = Herkunft der Aufgabe oder `ref` einer
 * bestehenden), `laeuft` (wartet auf Merge, CI oder Freigabe und wird schon verfolgt) und `hinfaellig`.
 * Unklare Punkte bleiben `offen` mit `einordnung: 'unklar'`; `by` trägt Beleg bzw. Grund.
 */
const OPEN_FIELDS = ['status', 'by', 'einordnung', 'task', 'ref'];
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
    openItem: (id) => s.open[id] ?? null,
    /** Kennung der angelegten Aufgabe an ihre übernommenen Punkte schreiben. */
    setOpenRef(ids, ref) { for (const id of ids ?? []) if (s.open[id]?.status === 'uebernommen') s.open[id].ref = ref; save(); },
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
    /** Einordnung eines Punkts (VCP-173); liefert den Stand davor, für Rückgängig. */
    classifyOpen(id, { status, by = null, einordnung = null, task = null, ref = null }) {
      const o = s.open[id];
      if (!o) return null;
      const prev = Object.fromEntries(OPEN_FIELDS.map((k) => [k, o[k] ?? null]));
      Object.assign(o, { status, by, einordnung, task, ref });
      save();
      return prev;
    },
    /** Rückgängig der Einordnung: `[{ id, prev }]` wie von classifyOpen geliefert. */
    restoreOpen(records) {
      let n = 0;
      for (const r of records) {
        const o = s.open[r?.id];
        if (!o || !r.prev) continue;
        for (const k of OPEN_FIELDS) {
          if (r.prev[k] === null || r.prev[k] === undefined) delete o[k];
          else o[k] = r.prev[k];
        }
        o.by ??= null;
        n += 1;
      }
      save();
      return n;
    },
    /** Nachlauf: wie oft ein Punkt schon angeboten wurde (wer nie eine Antwort bekam, kommt zuerst). */
    noteOffered(ids) { for (const id of ids) if (s.open[id]) s.open[id].offered = (s.open[id].offered ?? 0) + 1; save(); },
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
