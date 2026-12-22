import { createMcpCaller } from '../capture/mcp-call.js';

/**
 * Flammen als Termine über Lichtung. Geschrieben wird ausschließlich in den einen Kalender aus
 * den Einstellungen; welche Kalender ein Token beschreiben darf, begrenzt zusätzlich Lichtung.
 */
export function createFlameCalendar({ url, token, calendarId, tz, fetch = globalThis.fetch }) {
  const call = createMcpCaller({ name: 'Lichtung', url, token, fetch });
  const same = (a, b) => new Date(a).getTime() === new Date(b).getTime();
  /** Gleicher Titel zur gleichen Zeit in diesem Kalender, sonst null. */
  async function find({ title, start, end }) {
    const found = await call('query_events', { start, end, calendar_ids: [calendarId], time_zone: tz });
    return (found?.events ?? []).find((e) => e.calendar?.id === calendarId && e.title === title && same(e.start, start) && same(e.end, end))?.event_id ?? null;
  }
  return {
    find,
    /** Legt den Block an; steht er nach einem abgebrochenen Versuch schon da, gilt dieser. */
    async create({ title, start, end, notes }) {
      const known = await find({ title, start, end });
      if (known) return known;
      const out = await call('create_event', { calendar_id: calendarId, title, start, end, time_zone: tz, notes });
      const id = out?.events?.[0]?.event_id;
      if (!id) throw new Error('Lichtung hat keinen Termin zurückgegeben');
      return id;
    },
    remove: (id) => call('delete_event', { event_id: id }),
  };
}
