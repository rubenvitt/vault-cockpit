/**
 * Phönix-Kompass: wo die laufende Woche in Flug und Feuersturm steht.
 *
 * Liest nur, was die Planungsbögen schon schreiben: den Flug (`type: flug`, „## Kurs“) und den
 * Feuersturm (`type: feuersturm`, „## Richtung“, „## Aufwinde“). Läuft gerade keiner, zählt einer,
 * der in den nächsten zwei Wochen beginnt (`startsOn`), etwa in der Woche vor dem ersten Sturm.
 * Fehlt eine Ebene, ist sie null; die Oberfläche lässt die Zeile dann weg.
 */
import { findFeuersturm, sectionItems, sectionParagraph } from './feuer.js';

const STORM_WEEKS = 12;
const AHEAD_DAYS = 14;
const DAY_MS = 86_400_000;

const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v ?? '')) ? String(v).slice(0, 10) : null);
export const baseName = (path) => path.split('/').pop().replace(/\.md$/i, '');
const closed = (n) => String(n.status ?? '').toLowerCase() === 'abgeschlossen';
/** Schlichter Text: ohne Fettdruck, Wikilinks werden ihr Name. */
export const plain = (t) => String(t ?? '')
  .replace(/\*\*/g, '')
  .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
  .replace(/\[\[([^\]]+)\]\]/g, '$1')
  .trim() || null;

const content = (index, path) => index.getNote(path)?.content ?? '';

/** Flug, in dem `date` liegt, sonst der nächste, der bald beginnt. */
function findFlight(index, date) {
  const spans = index.notesOfType('flug')
    .filter((n) => !closed(n))
    .map((n) => {
      const year = /^\d{4}$/.test(String(n.frontmatter.zeitraum ?? '')) ? String(n.frontmatter.zeitraum) : null;
      const start = isoDate(n.frontmatter.start) ?? (year && `${year}-01-01`);
      const end = isoDate(n.frontmatter.ende) ?? (year && `${year}-12-31`);
      return { n, start, end };
    })
    .filter((s) => s.start && s.end);
  const running = spans.find((s) => s.start <= date && date <= s.end);
  const next = running ? null : spans.filter((s) => date < s.start && s.start <= plusDays(date, AHEAD_DAYS)).sort((a, b) => a.start.localeCompare(b.start))[0];
  const hit = running ?? next;
  if (!hit) return null;
  return {
    path: hit.n.path,
    title: baseName(hit.n.path),
    course: plain(sectionParagraph(content(index, hit.n.path), 'Kurs')),
    startsOn: running ? null : hit.start,
  };
}

/** Feuersturm der Woche mit Wochennummer, sonst der nächste, der bald beginnt. */
function findStorm(index, monday) {
  const running = findFeuersturm(index, monday);
  let path = running?.path;
  let startsOn = null;
  if (!running) {
    const next = index.notesOfType('feuersturm')
      .filter((n) => !closed(n))
      .map((n) => ({ n, start: isoDate(n.frontmatter.start) }))
      .filter((s) => s.start && monday < s.start && s.start <= plusDays(monday, AHEAD_DAYS))
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    if (!next) return null;
    path = next.n.path;
    startsOn = next.start;
  }
  const text = content(index, path);
  const title = baseName(path);
  return {
    path,
    title,
    label: title.replace(/^Feuersturm\s+/i, ''),
    direction: plain(sectionParagraph(text, 'Richtung')),
    upwinds: sectionItems(sectionBodyLoose(text, 'Aufwinde')).map(plain).filter(Boolean),
    number: running ? Math.min(running.number, STORM_WEEKS) : null,
    weeks: STORM_WEEKS,
    startsOn,
  };
}

/** Abschnitt `## <name>` bis zur nächsten Überschrift, Kommentare entfernt; fehlend: ''. */
export function sectionBodyLoose(text, name) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${name}`.toLowerCase());
  if (start === -1) return '';
  const end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n').replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Kompass für den Tag `date` in der Woche ab `monday`. null, wenn weder Flug noch Sturm da sind.
 * `upwinds` sind höchstens fünf Zeilen, wie es das Konzept vorsieht.
 */
export function findCompass(index, { date, monday }) {
  const flight = findFlight(index, date);
  const storm = findStorm(index, monday);
  if (!flight && !storm) return null;
  return { flight, storm: storm && { ...storm, upwinds: storm.upwinds.slice(0, 5) } };
}
