import { deniedTerm } from './policy.js';

/**
 * Einordnung offener Punkte (VCP-173). Der Agent ordnet jeden angebotenen Punkt unter `einordnung`
 * ein; Laterne prüft und schreibt den Status. Arten:
 *
 * - `aufgabe`: jemand muss etwas tun. Mit `aufgabe` = Kennung einer im Paket genannten Zunder-Aufgabe
 *   wird der Punkt mit ihr verknüpft (`uebernommen`, nichts Neues). Ohne Kennung muss ein Vorschlag
 *   unter `aufgaben` ihn tragen (src/traum/aufgaben.js); fehlt der oder liegt er über der Höchstzahl,
 *   bleibt der Punkt uneingeordnet und kommt in der nächsten Nacht wieder.
 * - `laeuft`: wartet auf Merge, CI oder Freigabe und wird in GitHub oder Zunder schon verfolgt.
 * - `erledigt`, `hinfaellig`: geschlossen, mit Beleg.
 * - `unklar`: bleibt offen und steht jede Nacht im Bericht, bis Ruben oder ein späterer Eintrag entscheidet.
 *
 * Den echten Stand holt Laterne vorher selbst: `findCandidates` sucht zu jedem Punkt passende
 * Zunder-Aufgaben (auch erledigte), über genannte Kennungen und die Volltextsuche. Einen eigenen
 * GitHub-Zugang hat das Cockpit nicht; ob ein PR läuft, zeigt der Status der Zunder-Aufgabe (`review`).
 */

export const ARTEN_EINORDNUNG = ['aufgabe', 'laeuft', 'erledigt', 'hinfaellig', 'unklar'];
const STATUS = { laeuft: 'laeuft', erledigt: 'erledigt', hinfaellig: 'hinfaellig' };
const REF = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
const IS_REF = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/;
const MAX_CALLS = 60;
const PER_POINT = 3;
const STOP = new Set(['werden', 'wurden', 'worden', 'sollte', 'sollen', 'müssen', 'muessen', 'stehen', 'steht', 'danach', 'dafür', 'damit', 'darauf', 'weiterhin', 'bereits', 'zwischen', 'gegen', 'wieder', 'jemand', 'anderes', 'anderen', 'nicht', 'noch', 'kein', 'keine', 'ebenfalls', 'aber', 'sowie', 'oder']);

const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Suchwörter für Zunder (dort müssen alle Wörter vorkommen): die zwei längsten unterscheidenden. */
export function searchWords(text) {
  const words = [...new Set(String(text ?? '').match(/[\p{L}\p{N}][\p{L}\p{N}-]{5,}/gu) ?? [])]
    .filter((w) => !STOP.has(w.toLowerCase()) && !IS_REF.test(w));
  return words.sort((a, b) => b.length - a.length || a.localeCompare(b)).slice(0, 2);
}

/**
 * Passende Zunder-Aufgaben je Punkt: `{ candidates: { [id]: [{ ref, title, status }] }, error }`.
 * Höchstens MAX_CALLS Aufrufe je Nacht; beim ersten Fehler hört die Suche auf (Zunder meist ganz weg).
 * Punkte und Titel mit Deny-Begriff bleiben außen vor.
 */
export async function findCandidates({ zunder, points, rules, maxCalls = MAX_CALLS }) {
  const candidates = {};
  let calls = 0;
  const cache = new Map();
  const call = async (key, fn) => {
    if (cache.has(key)) return cache.get(key);
    if (calls >= maxCalls) return [];
    calls += 1;
    const v = await fn();
    cache.set(key, v);
    return v;
  };
  try {
    for (const o of points) {
      if (!o?.text || deniedTerm(o.text, rules)) continue;
      const found = new Map();
      const add = (t) => {
        if (!t?.ref || found.has(t.ref) || found.size >= PER_POINT) return;
        if (t.title && deniedTerm(t.title, rules)) return;
        found.set(t.ref, { ref: String(t.ref), title: oneLine(t.title, 160), status: String(t.status ?? '?') });
      };
      for (const ref of [...new Set(String(o.text).match(REF) ?? [])].slice(0, PER_POINT)) {
        if (!zunder.getTask) break;
        try {
          add(await call(`get:${ref}`, () => zunder.getTask(ref)));
        } catch (err) {
          if (!/nicht gefunden|not found|unbekannt|existiert nicht/i.test(err.message)) throw err; // eine fremde Kennung ist kein Ausfall
        }
      }
      const words = searchWords(o.text);
      if (zunder.search && words.length === 2) {
        for (const t of await call(`search:${words.join(' ')}`, () => zunder.search(words.join(' '), { limit: PER_POINT }))) add(t);
      }
      if (found.size) candidates[o.id] = [...found.values()];
    }
    return { candidates, error: null, calls };
  } catch (err) {
    return { candidates, error: oneLine(err.message, 300) || 'unbekannter Fehler', calls };
  }
}

/**
 * Einordnung des Agenten prüfen: nur angebotene Punkte, bekannte Arten, je Punkt einmal; `laeuft`,
 * `erledigt` und `hinfaellig` brauchen einen Beleg, eine Verknüpfung nur mit einer angebotenen Kennung.
 * `mask(text)` macht Agenten-Text berichtsfest. Liefert `{ items, ignored }`.
 */
export function digestEinordnung({ raw, offered, refs, mask, note = () => {} }) {
  const items = [];
  const seen = new Set();
  let ignored = 0;
  const skip = (why) => {
    ignored += 1;
    note(`Einordnung ignoriert (${why})`);
  };
  for (const x of Array.isArray(raw) ? raw : []) {
    const id = String(x?.id ?? '');
    const art = String(x?.art ?? '');
    if (!offered.has(id)) { skip('Punkt nicht im Paket'); continue; }
    if (seen.has(id)) continue;
    if (!ARTEN_EINORDNUNG.includes(art)) { skip(`unbekannte Art für ${id}`); continue; }
    const beleg = mask(oneLine(x?.beleg, 200));
    const ref = oneLine(x?.aufgabe, 20);
    if (STATUS[art] && !beleg) { skip(`ohne Beleg: ${id}`); continue; }
    if (art === 'aufgabe' && ref && !refs.has(ref)) { skip(`Kennung ${ref} nicht im Paket, ${id}`); continue; }
    seen.add(id);
    items.push({ id, art, beleg, ref: art === 'aufgabe' ? ref : '' });
  }
  return { items, ignored };
}

/**
 * Einordnung schreiben, außer `aufgabe` ohne Kennung (das erledigen die Aufgaben-Vorschläge).
 * `classified(id, prev)` hält den Stand davor für Rückgängig fest. Liefert Zähler und die Verknüpfungen.
 */
export function applyEinordnung({ items, state, classified = () => {} }) {
  const out = { laeuft: 0, erledigt: 0, hinfaellig: 0, unklar: 0, verknuepft: [] };
  for (const it of items) {
    if (it.art === 'aufgabe') {
      if (!it.ref) continue;
      classified(it.id, state.classifyOpen(it.id, { status: 'uebernommen', einordnung: 'aufgabe', ref: it.ref, by: it.beleg || null }));
      if (!out.verknuepft.includes(it.ref)) out.verknuepft.push(it.ref);
      continue;
    }
    if (it.art === 'unklar') {
      classified(it.id, state.classifyOpen(it.id, { status: 'offen', einordnung: 'unklar', by: it.beleg || null }));
      out.unklar += 1;
      continue;
    }
    classified(it.id, state.classifyOpen(it.id, { status: STATUS[it.art], einordnung: it.art, by: it.beleg }));
    out[it.art] += 1;
  }
  return out;
}
