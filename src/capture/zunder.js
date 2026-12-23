import { createMcpCaller } from './mcp-call.js';

/**
 * Schmaler Client für Zunder (persönliche Aufgabenverwaltung).
 *
 * Spricht den MCP-Endpunkt von Zunder an (`POST /mcp`, JSON-RPC, zustandslos),
 * weil dessen Werkzeuge ein eingefrorener Vertrag sind. Ohne Stelle legt
 * `create_task` die Aufgabe in der Zunder-Inbox an: Das Cockpit leitet weiter,
 * statt einen zweiten Aufgaben-Eingang zu bauen.
 *
 * Gebraucht wird ein API-Token (`zt_…`) aus der Zunder-Web-UI. Ein Eingangs-Token
 * (`zi_…`) reicht nicht: Eingänge schreiben nur in ein festes Projekt, nie in die Inbox.
 */
export function createZunderClient({ url, token, fetch = globalThis.fetch, timeoutMs = 10_000, monitor = null }) {
  const base = String(url).replace(/\/+$/, '');
  const callTool = createMcpCaller({ name: 'Zunder', url: base, token, fetch, timeoutMs, monitor });

  return {
    /** Web-Adresse einer Aufgabe, für Rücklinks im Vault. */
    taskUrl: (id) => `${base}/#/aufgabe/${id}`,

    /** Aufgaben nach Filtern (`filter_tasks`), für die Wochenansicht des Cockpits. */
    async filterTasks(filters) {
      const out = await callTool('filter_tasks', filters);
      return out?.tasks ?? [];
    },

    /** Änderungsverlauf einer Aufgabe (`get_task_history`), älteste zuerst; für alle Blöcke einer Flamme. */
    async taskHistory(id, { limit = 1000 } = {}) {
      const out = await callTool('get_task_history', { task_id: id, limit });
      return out?.entries ?? [];
    },

    /** Eine Aufgabe (`get_task`), für Aufgaben-Knoten im Graphen. */
    async getTask(id) {
      const out = await callTool('get_task', { task_id: id });
      return out?.task ?? null;
    },

    /** Setzt den Status einer Aufgabe (`update_task`), für die Zunder-Brücke. */
    async setStatus(id, status) {
      const out = await callTool('update_task', { task_id: id, status });
      return out?.task ?? null;
    },

    /** Ändert Felder einer Aufgabe (`update_task`, z. B. `due`); null entfernt einen Wert. */
    async updateTask(id, fields) {
      const out = await callTool('update_task', { task_id: id, ...fields });
      return out?.task ?? null;
    },

    /**
     * Legt den ganzen Tag fest (`plan_day`): Reihenfolge der Aufgaben-IDs. Was bis zu diesem
     * Tag eingeplant war und fehlt, verliert seinen Platz.
     */
    async planDay(date, ids) {
      return callTool('plan_day', { date, task_ids: ids });
    },

    /** „Heute nicht“ (`defer_task`); `err.code` ist `decision_due`, wenn eine Entscheidung ansteht. */
    async deferTask(id, until) {
      const out = await callTool('defer_task', { task_id: id, until });
      return out?.task ?? null;
    },

    /**
     * Fokus der Woche (`set_week_focus`, VCP-166): Zunder zeigt ihn in „Heute“. Ein Fokus je
     * Zunder, jeder Aufruf überschreibt; `text: null` löscht. `url` (optional) verlinkt die
     * Woche in der Laterne. Liefert den gespeicherten Stand oder null.
     */
    async setWeekFocus({ week, text, url = null }) {
      const args = { week, text: text ?? null };
      if (url) args.url = url;
      const out = await callTool('set_week_focus', args);
      return out?.week_focus ?? null;
    },

    /** Logbuch „Erledigt“ (`done_log`), neuester Tag zuerst. */
    async doneLog(from, to) {
      const out = await callTool('done_log', { from, to });
      return out?.days ?? [];
    },

    /** Legt eine Aufgabe an eine Stelle (`move_task`): `{kind: 'area'|'project'|'loose'|'inbox', id?}`. */
    async moveTask(id, location) {
      const out = await callTool('move_task', { task_id: id, location });
      return out?.task ?? null;
    },

    /** Bereiche mit ihren Projekten (`list_structure`), für „Zuordnen“. */
    async listStructure() {
      const out = await callTool('list_structure', {});
      return out?.areas ?? [];
    },

    /**
     * Startet bzw. stoppt die Flamme (Deep-Work-Block) einer Aufgabe. Liefert
     * `{ task, running, timing: { configured, used, error } }`; eine laufende
     * Flamme an einer anderen Aufgabe endet beim Start.
     */
    async startFlame(id) {
      return callTool('start_flame', { task_id: id });
    },
    async stopFlame(id) {
      return callTool('stop_flame', { task_id: id });
    },

    /**
     * Volltextsuche (`search`) über Titel, Beschreibung und Plan, für die
     * Wochenplanung. Findet auch Projekte und Bereiche; geliefert werden nur Aufgaben.
     */
    async search(query, { limit = 20 } = {}) {
      const out = await callTool('search', { query, limit });
      // Treffer kommen als `hits` mit `entity` (task, project, area).
      return (out?.hits ?? []).filter((h) => h.entity === 'task');
    },

    /**
     * Legt eine Aufgabe mit beliebigen Feldern an (`create_task`, z. B. `phoenix`,
     * `due`, `location`, `parent_id`) und liefert sie; für Flammen aus der Wochenplanung.
     */
    async addTask(fields) {
      const out = await callTool('create_task', { ...fields, title: clampTitle(fields.title) });
      if (!out?.task?.id) throw new Error('Zunder hat keine Aufgabe zurückgegeben');
      return out.task;
    },

    /**
     * Legt eine Aufgabe an und liefert `{ id, ref, url }`. Ohne `location`
     * landet sie in der Zunder-Inbox; `due` (JJJJ-MM-TT) und `phoenix` sind optional.
     *
     * `clientRef` geht als Idempotenzschlüssel (`client_ref`, ZUN-57) mit:
     * Kennt Zunder ihn schon, legt es nichts an und liefert die zuerst
     * angelegte Aufgabe. Dann kommen zusätzlich `existing: true`, `task` (die
     * Aufgabe, wie sie jetzt in Zunder liegt) und `deleted: true`, falls sie
     * inzwischen gelöscht ist. `recurrence` (braucht `due`) macht sie wiederkehrend,
     * z. B. `{ every: 1, unit: 'year', from: 'due' }`.
     */
    async createTask({ title, description, vaultLinks, due = null, location = null, phoenix = null, clientRef = null, recurrence = null }) {
      const args = { title: clampTitle(title) };
      if (description) args.description = description;
      if (vaultLinks?.length) args.vault_links = vaultLinks;
      if (due) args.due = due;
      if (location) args.location = location;
      if (phoenix) args.phoenix = phoenix;
      if (clientRef) args.client_ref = clientRef;
      if (recurrence) args.recurrence = recurrence;
      const out = await callTool('create_task', args);
      const task = out?.task;
      if (!task?.id) throw new Error('Zunder hat keine Aufgabe zurückgegeben');
      const created = { id: task.id, ref: task.ref ?? null, url: `${base}/#/aufgabe/${task.id}` };
      if (!out.existing) return created;
      return { ...created, existing: true, ...(out.deleted ? { deleted: true } : {}), task };
    },
  };
}

/** Zunder erlaubt höchstens 500 Zeichen im Titel. */
function clampTitle(title) {
  const t = String(title ?? '').trim();
  return t.length > 500 ? `${t.slice(0, 499)}…` : t;
}
