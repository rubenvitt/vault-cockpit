/**
 * Phönix-Übersicht (`/phoenix`): Ära, Flug, laufender Feuersturm mit seinen Wochen und die
 * vergangenen Stürme. Liest nur die Notizen, die Planungen und Rückblicke ohnehin schreiben:
 * `phönix-ära`, `flug`, `feuersturm`, `1-wochen-feuer`, `feuer-review`, `feuersturm-review`.
 * Was fehlt, bleibt null oder leer; die Seite lässt es dann weg.
 */
import { baseName, findCompass, isoDate, plain, sectionBodyLoose } from './compass.js';
import { sectionItems, sectionParagraph, zeitraumStart } from './feuer.js';

const PAST_STORMS = 8;
const content = (index, path) => index.getNote(path)?.content ?? '';
/** „[[Feuersturm 2027-Q1|Q1]]“ → „Feuersturm 2027-Q1“ */
const linkTarget = (v) => /\[\[([^\]|#]+)/.exec(String(v ?? ''))?.[1]?.trim() ?? null;
const items = (text, name) => sectionItems(sectionBodyLoose(text, name)).map(plain).filter(Boolean);
const weekNo = (fm, path) => Number(/^W(\d+)$/i.exec(String(fm.woche ?? ''))?.[1] ?? /\bW(\d+)\b/.exec(baseName(path))?.[1]) || null;

/** Erster Absatz eines Abschnitts, der kein Zitat ist (Stand-Vermerke stehen als Zitat davor). */
function ownParagraph(text, name) {
  const para = [];
  for (const line of sectionBodyLoose(text, name).split('\n')) {
    if (/^#{1,6}\s/.test(line)) break;
    if (!line.trim() || line.trim().startsWith('>')) {
      if (para.length) break;
      continue;
    }
    para.push(line.trim());
  }
  return plain(para.join(' '));
}

/** Zeilen einer Markdown-Tabelle als Objekte nach den Spaltennamen (klein). */
function tableRows(body) {
  const lines = String(body ?? '').split('\n').filter((l) => l.trim().startsWith('|'));
  if (lines.length < 2) return [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const names = cells(lines[0]).map((n) => n.toLowerCase());
  return lines.slice(2).map((l) => Object.fromEntries(cells(l).map((c, i) => [names[i], plain(c)])));
}

function era(index, flightPath) {
  const eras = index.notesOfType('phönix-ära');
  const linked = flightPath && linkTarget(index.notesOfType('flug').find((n) => n.path === flightPath)?.frontmatter['ära']);
  const note = (linked && eras.find((n) => baseName(n.path) === linked)) ?? eras.at(-1);
  if (!note) return null;
  const text = content(index, note.path);
  return { path: note.path, title: note.title ?? baseName(note.path), vision: ownParagraph(text, 'Langzeitvision') };
}

function weeksOf(index, storm) {
  const reviews = index.notesOfType('feuer-review').filter((n) => linkTarget(n.frontmatter.feuersturm) === storm.title);
  return index.notesOfType('1-wochen-feuer')
    .filter((n) => linkTarget(n.frontmatter.feuersturm) === storm.title)
    .map((n) => {
      const number = weekNo(n.frontmatter, n.path);
      const review = reviews.find((r) => linkTarget(r.frontmatter.feuer) === baseName(n.path) || (number && weekNo(r.frontmatter, r.path) === number));
      return {
        number,
        path: n.path,
        start: zeitraumStart(n.frontmatter.zeitraum),
        goal: plain(sectionParagraph(content(index, n.path), 'Feuer-Ziel')),
        review: review ? { path: review.path, decision: typeof review.frontmatter.entscheidung === 'string' ? review.frontmatter.entscheidung : null } : null,
      };
    })
    .sort((a, b) => (a.number ?? 99) - (b.number ?? 99) || String(a.start).localeCompare(String(b.start)));
}

function pastStorms(index) {
  const reviews = index.notesOfType('feuersturm-review');
  return index.notesOfType('feuersturm')
    .filter((n) => String(n.status ?? '').toLowerCase() === 'abgeschlossen')
    .map((n) => ({ n, start: isoDate(n.frontmatter.start) ?? zeitraumStart(n.frontmatter.zeitraum), end: isoDate(n.frontmatter.ende) }))
    .sort((a, b) => String(b.start).localeCompare(String(a.start)))
    .slice(0, PAST_STORMS)
    .map(({ n, start, end }) => {
      const title = baseName(n.path);
      const review = reviews.find((r) => linkTarget(r.frontmatter.feuersturm) === title);
      const text = content(index, n.path);
      return { path: n.path, title, label: title.replace(/^Feuersturm\s+/i, ''), start, end, direction: plain(sectionParagraph(text, 'Richtung')), review: review ? { path: review.path } : null };
    });
}

/** Alles für die Übersicht am Tag `date` (Woche ab `monday`). */
export function phoenixOverview(index, { date, monday }) {
  const compass = findCompass(index, { date, monday }) ?? { flight: null, storm: null };
  const flightText = compass.flight ? content(index, compass.flight.path) : '';
  const stormText = compass.storm ? content(index, compass.storm.path) : '';
  const flight = compass.flight && {
    ...compass.flight,
    themes: tableRows(sectionBodyLoose(flightText, 'Themen je Sturm')).map((r) => ({ storm: r.sturm ?? null, theme: r.thema ?? null, status: r.status ?? null })).filter((r) => r.storm),
    dates: items(flightText, 'Feste Termine'),
    outside: items(flightText, 'Was draußen bleibt'),
  };
  const storm = compass.storm && {
    ...compass.storm,
    sign: plain(sectionParagraph(stormText, 'Woran man es sieht')),
    travel: items(stormText, 'Reisewochen'),
    also: items(stormText, 'Außerdem'),
    later: items(stormText, 'Bewusst später'),
    firstMove: plain(sectionParagraph(stormText, 'Erster Zug')),
    fires: weeksOf(index, compass.storm),
  };
  return { date, era: era(index, compass.flight?.path), flight, storm, past: pastStorms(index) };
}
