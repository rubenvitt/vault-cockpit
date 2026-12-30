import { addDays, describeWeek, localDate, weekOf, zonedParts, zonedToUtc } from '../cockpit/week.js';
import { findCompass } from '../cockpit/compass.js';
import { phoenixOverview } from '../cockpit/phoenix.js';
import { findFeuer, sectionItems } from '../cockpit/feuer.js';
import { line } from './blocks.js';

/** Punkt einer Feuer-Liste als Text: ohne Fettdruck, Wikilinks werden ihr Name. */
const plainItem = (t) => t.replace(/\*\*/g, '').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');

/**
 * Sammelt, was ein Bogen und die Tagesansicht brauchen: Zunder, Kalender, Fokus der Woche und
 * Tagesnotizen. Nur lesend. Fällt eine Quelle aus, steht sie mit `ok: false` in `sources`, der
 * Rest bleibt.
 */

const OPEN = ['open', 'in_progress', 'blocked', 'feedback', 'review'];
const WEIGHT = { brand: 0, glut: 1, rauch: 3, asche: 4 };
const weightOf = (t) => WEIGHT[t.weight] ?? 2;
const byRank = (a, b) => String(a.day_rank ?? '\uffff').localeCompare(String(b.day_rank ?? '\uffff')) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''));
const pad = (n) => String(n).padStart(2, '0');

export const dayStart = (date, tz) => {
  const [year, month, day] = date.split('-').map(Number);
  return zonedToUtc({ year, month, day }, tz);
};
export const clock = (at, tz) => {
  const p = zonedParts(new Date(at), tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
};

/** Reihenfolge des Tages wie „Heute“ in Zunder: eingeplant, liegen geblieben, dann fällig nach Gewicht. */
export function dayTasks(tasks, date) {
  const open = tasks.filter((t) => !['done', 'dropped'].includes(t.status));
  const planned = open.filter((t) => t.planned_on === date).sort(byRank);
  const left = open.filter((t) => t.planned_on && t.planned_on < date).sort((a, b) => a.planned_on.localeCompare(b.planned_on) || byRank(a, b));
  const due = open.filter((t) => !t.planned_on && t.due && String(t.due).slice(0, 10) <= date).sort((a, b) => weightOf(a) - weightOf(b) || String(a.due).localeCompare(String(b.due)));
  return [...planned, ...left, ...due];
}

/** Inhalt eines Abschnitts `## heading`, ohne Kommentare; '' wenn leer oder nicht da. */
export function sectionText(content, heading) {
  const lines = String(content ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (at === -1) return '';
  const end = lines.findIndex((l, i) => i > at && /^##? /.test(l));
  return lines.slice(at + 1, end === -1 ? undefined : end).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim();
}

export const slim = (t) => ({
  id: t.id,
  ref: t.ref ?? null,
  title: t.title,
  status: t.status,
  done: t.status === 'done',
  due: t.due ?? null,
  weight: t.weight ?? null,
  forWhom: t.for_whom ?? null,
  deferrals: t.deferrals ?? 0,
  goal: t.goal?.name ?? null,
  recurring: Boolean(t.recurrence),
  flame: t.phoenix?.role === 'flamme',
  running: Boolean(t.flame_running),
  plannedOn: t.planned_on ?? null,
});

export function createCollector({ index, settings, zunder, calendars, now = () => new Date(), logger = console }) {
  const notePath = (date) => `${settings.get().sheet.notesFolder}/${date}.md`;
  const noteOf = (date) => {
    const row = index.getNote(notePath(date));
    return row && !row.sensitivity ? (row.content ?? '') : null;
  };

  const restOf = (date) => index.notesOfType('aschezeit').find((n) => {
    const [from, to] = [...String(n.frontmatter?.zeitraum ?? '').matchAll(/(\d{2})\.(\d{2})\.(\d{4})/g)].map((m) => `${m[3]}-${m[2]}-${m[1]}`);
    return from && to ? from <= date && date <= to : String(n.status ?? '').toLowerCase() === 'aktiv';
  }) ?? null;

  async function read(sources, name, fn, empty) {
    try {
      const data = await fn();
      sources[name] = { ok: true };
      return data;
    } catch (err) {
      logger.warn?.(`Bogen: ${name} nicht gelesen: ${err.message}`);
      sources[name] = { ok: false, error: line(err.message, 200) };
      return empty;
    }
  }

  /** Alle Aufgaben, die für den Tag zählen können, roh aus Zunder. */
  async function rawTasks(z, date) {
    const pages = [];
    for (let offset = 0; offset < 5000; offset += 500) {
      const page = await z.filterTasks({ status: OPEN, limit: 500, offset });
      pages.push(...page);
      if (page.length < 500) break;
    }
    const planned = await z.filterTasks({ planned_on: date, include_closed: true, limit: 200 });
    return [...new Map([...pages, ...planned].map((t) => [t.id, t])).values()];
  }

  /** Feuer-Notiz der Woche, in der `date` liegt. */
  async function feuerOf(date) {
    const { tz } = settings.get();
    const week = describeWeek(weekOf(dayStart(date, tz), tz), tz);
    const today = localDate(now(), tz);
    return findFeuer(index, week, { current: week.monday <= today && today <= week.sunday });
  }

  /** Kompass ohne Einfluss auf `sources`: fehlt er, bleibt nur die Zeile weg. */
  function compassOf(date, week) {
    try {
      return findCompass(index, { date, monday: week.monday });
    } catch (err) {
      logger.warn?.(`Bogen: Kompass nicht gelesen: ${err.message}`);
      return null;
    }
  }

  async function rawEvents(date, days) {
    if (!calendars?.configured()) throw new Error('Kein Kalender eingerichtet');
    const { tz } = settings.get();
    const r = await calendars.events(dayStart(date, tz), dayStart(addDays(date, days), tz));
    if (r.errors?.length && !r.events.length) throw new Error('Kein Kalender war erreichbar');
    return r.events;
  }
  const event = (e) => {
    const { tz } = settings.get();
    return { title: line(e.title, 200), date: localDate(new Date(e.start), tz), allDay: Boolean(e.allDay), from: e.allDay ? null : clock(e.start, tz), to: e.allDay ? null : clock(e.end, tz), location: line(e.location, 120) || null };
  };

  return {
    index,
    read,
    /** Termine ab `date` für so viele Tage. */
    events: async (date, days) => (await rawEvents(date, days)).map(event),
    feuer: feuerOf,
    /** Phönix-Übersicht für die Woche, in der `date` liegt (src/cockpit/phoenix.js). */
    phoenix(date) {
      const { tz } = settings.get();
      const week = describeWeek(weekOf(dayStart(date, tz), tz), tz);
      return phoenixOverview(index, { date, monday: week.monday });
    },
    notePath,
    noteOf,
    rawTasks,

    /** Tag in einem Stück: Aufgaben in Reihenfolge, Termine, Fokus der Woche, Quellen. */
    async day(date, { free = false } = {}) {
      const { tz } = settings.get();
      const sources = {};
      const start = dayStart(date, tz);
      const week = describeWeek(weekOf(start, tz), tz);
      const z = zunder();
      const [raw, events] = await Promise.all([
        // Freier Tag: Zunder bleibt ganz außen vor.
        free ? [] : read(sources, 'zunder', () => {
          if (!z) throw new Error('Zunder ist nicht eingerichtet');
          return rawTasks(z, date);
        }, []),
        read(sources, 'calendar', () => rawEvents(date, 3), []),
      ]);
      const feuer = free ? null : await read(sources, 'vault', () => feuerOf(date), null);
      const compass = free ? null : compassOf(date, week);
      const dayEnd = dayStart(addDays(date, 1), tz);
      const order = dayTasks(raw, date);
      return {
        date,
        week: week.id,
        goal: feuer?.goal?.replace(/\*\*/g, '') ?? null,
        // „Außerdem“ und „Bewusst später“ der Woche, als schlichte Zeilen wie das Ziel.
        also: sectionItems(feuer?.also).map(plainItem),
        later: sectionItems(feuer?.later).map(plainItem),
        feuer: feuer ? { path: feuer.path, title: feuer.title } : null,
        // Flug und Feuersturm über der Woche; fehlt beides, null.
        compass,
        tasks: order.map(slim),
        done: raw.filter((t) => t.planned_on === date && t.status === 'done').sort(byRank).map(slim),
        events: events.filter((e) => new Date(e.start) < dayEnd && new Date(e.end) > start).map(event),
        upcoming: events.filter((e) => new Date(e.start) >= dayEnd).map(event),
        sources,
      };
    },

    /** Logbuch des Tages für den Abschluss; ohne Zunder leer. */
    async log(date, sources) {
      return read(sources, 'log', async () => {
        const [d] = (await zunder().doneLog(date, date)) ?? [];
        return { minutes: d?.minutes ?? 0, done: (d?.done ?? []).map((t) => ({ title: t.title, minutes: t.minutes })), worked: (d?.worked ?? []).map((t) => ({ title: t.title, minutes: t.minutes })) };
      }, { minutes: 0, done: [], worked: [] });
    },

    /** Liegt der Tag laut Vault in einer Aschezeit? Ohne lesbaren Zeitraum zählt der Status. */
    isRest: (date) => Boolean(restOf(date)),

    /** Text der Aschezeit-Notiz, in der der Tag liegt; '' ohne oder wenn vertraulich. */
    restText(date) {
      const n = restOf(date);
      const row = n ? index.getNote(n.path) : null;
      return row && !row.sensitivity ? String(row.content ?? '').replace(/^---\n[\s\S]*?\n---\n/, '') : '';
    },

    /**
     * Was die Tage vor `date` in den Tagesnotizen steht (Review und Notizen), ältester zuerst,
     * ohne leere Tage. `after`: nur Tage danach, etwa seit dem Ende eines Feuersturms.
     */
    lastDays(date, count, { after = null } = {}) {
      return Array.from({ length: count }, (_, i) => addDays(date, i - count))
        .filter((d) => !after || d > after)
        .map((d) => {
          const note = noteOf(d);
          return { date: d, review: sectionText(note, '🔥 Tages-Review').slice(0, 1500), notes: sectionText(note, '📝 Notizen').slice(0, 1500) };
        })
        .filter((d) => d.review || d.notes);
    },
  };
}
