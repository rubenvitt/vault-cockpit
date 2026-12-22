import { ActionError } from '../cockpit/actions.js';

/** Aktionen und Leseweg des Tagesbogens für `createWebHttp`. */
export function sheetRoutes({ sheets }) {
  const json = (text) => {
    try {
      const v = JSON.parse(text || '{}');
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch {
      /* unten */
    }
    throw new ActionError('Die Antworten sind kein gültiges JSON');
  };
  const free = (v) => (v === '1' ? true : v === '0' ? false : null);
  return {
    path: '/api/blatt',
    today: (date) => sheets.today(date),
    actions: {
      '/aktion/blatt/erstellen': async (form) => ({
        message: 'Bogen erstellt',
        sheet: await sheets.create({ date: form.get('datum'), kind: form.get('art'), free: free(form.get('frei')), renew: form.get('neu') === '1' }),
      }),
      '/aktion/blatt/absenden': async (form) => ({
        message: 'Angekommen',
        sheet: await sheets.submit({ id: form.get('id'), revision: form.get('fassung'), answers: json(form.get('antworten')), sendId: form.get('sendung') }),
      }),
      '/aktion/blatt/erlebtes': async (form) => {
        const cid = form.get('cid');
        const { path } = await sheets.jot({ text: form.get('text'), cid, at: form.get('zeit') });
        return { message: 'Steht in der Tagesnotiz', path, undo: { action: '/aktion/blatt/erlebtes/zurueck', fields: { cid } } };
      },
      '/aktion/blatt/erlebtes/zurueck': async (form) => (sheets.unjot(form.get('cid')), { message: 'Aus der Tagesnotiz genommen' }),
      '/aktion/blatt/nochmal': async (form) => ({ message: 'Noch ein Versuch', sheet: await sheets.retry(form.get('id')) }),
      '/aktion/blatt/rueckfrage': async (form) => ({ message: 'Antwort angekommen', sheet: await sheets.answer(form.get('id'), form.get('antwort')) }),
      '/aktion/blatt/zuruecknehmen': async (form) => ({ message: 'Zurückgenommen', sheet: await sheets.undo(form.get('id'), form.get('eintrag')) }),
      '/aktion/blatt/aufgabe': async (form) => ({ message: 'Aufgabe übernommen', sheet: await sheets.accept(form.get('id'), form.get('vorschlag')) }),
    },
  };
}
