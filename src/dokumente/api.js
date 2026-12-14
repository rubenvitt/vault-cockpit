import { SCOPES } from '../cockpit/tokens.js';
import { readLimited, FormError } from '../web/multipart.js';
import { DocumentError, MAX_DOCUMENT } from './store.js';

/**
 * `POST /dokumente/hochladen?name=…`: ein Dokument von außen in den Eingang der
 * Dokumente (VCP-154), für den iOS-Kurzbefehl aus dem Teilen-Menü.
 *
 * Vertrauensgrenze wie `/lesestapel/speichern` (src/lesen/api.js): nur mit einem
 * API-Token mit dem Recht „Dokumente“ (schließt nichts weiter ein und wird von
 * keinem anderen Recht eingeschlossen). Ein Token mit einem anderen Recht bekommt
 * 403, ein unbekannter 401. Der Body sind die Rohdaten der Datei, höchstens
 * `MAX_DOCUMENT`; der Typ kommt aus `Content-Type` oder dem Inhalt, der Name aus
 * `?name=`. Was im Eingang liegt, liest Claude über MCP und sortiert es ein.
 *
 * Antwort mit `message` als fertigem Satz für die Mitteilung auf dem iPhone,
 * Fehler zusätzlich mit `status` im Body (der Kurzbefehl sieht den HTTP-Status nicht).
 */

export const PATH = '/dokumente/hochladen';

function errorMessage(status, error) {
  if (status === 401) return 'Token abgelehnt. Den Dokumente-Token im Kurzbefehl prüfen.';
  if (status === 403) return 'Dieser Token darf keine Dokumente hochladen. Unter Einstellungen → API-Tokens einen mit dem Recht „Dokumente“ anlegen.';
  return `Nicht hochgeladen: ${error}`;
}

export function createDocumentApi({ tokens, store, logger = console }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, error) => json(res, status, { error, status, message: errorMessage(status, error) });

  /** 0 = darf, sonst der HTTP-Status. */
  const access = (req) => {
    const m = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ''));
    if (!m || !tokens) return 401;
    if (tokens.verify(m[1], 'dokumente')) return 0;
    return SCOPES.some((s) => tokens.verify(m[1], s)) ? 403 : 401;
  };

  return {
    matches: (path) => path === PATH,

    async handle(req, res, url) {
      const denied = access(req);
      if (denied) return fail(res, denied, denied === 401 ? 'unauthorized' : 'forbidden');
      if (req.method !== 'POST') return fail(res, 405, 'method not allowed');
      try {
        const data = await readLimited(req, MAX_DOCUMENT);
        const name = url.searchParams.get('name') || 'Dokument';
        const entry = store.addToInbox({ name, type: req.headers['content-type'] ?? '', data, source: 'kurzbefehl' });
        logger.info?.(`Dokumente (Kurzbefehl) → Eingang: ${entry.name} (${entry.type}, ${entry.size} Byte)`);
        return json(res, 201, {
          ok: true,
          id: entry.id,
          name: entry.name,
          type: entry.type,
          size: entry.size,
          message: `Im Eingang: ${entry.name}. Sag Claude: „Sortier meine Dokumente ein“.`,
        });
      } catch (err) {
        if (err instanceof FormError) return fail(res, err.status, err.status === 413 ? `Die Datei ist zu groß (höchstens ${MAX_DOCUMENT / 1024 / 1024} MB).` : err.message);
        if (err instanceof DocumentError) return fail(res, err.status ?? 400, err.message);
        throw err;
      }
    },
  };
}
