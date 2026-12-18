import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SPHERES = ['privat', 'arbeit'];
// Tolerant: ###+Leerzeichen, Ende optional, – oder - als Strich, · oder - vor dem Titel.
const HEADING = /^###\s+(\d{2}:\d{2})(?:\s*[–-]\s*(\d{2}:\d{2}))?\s*(?:[·-]\s*(.*))?$/;
const META = /^- \*\*Projekt:\*\* (.*?) · \*\*Session:\*\* `([^`]*)` · (\w+)/;

function parseEntry(raw, sphere, day) {
  const lines = raw.split('\n');
  const h = HEADING.exec(lines[0]);
  const e = h
    ? { sphere, day, session: '', start: h[1], end: h[2] ?? null, title: (h[3] ?? '').trim(), kind: '' }
    : { sphere, day, session: '', start: null, end: null, title: lines[0].replace(/^###\s*/, '').trim(), kind: 'unparsed' };
  Object.assign(e, { project: '', context: '', bullets: [], insights: [], open: [] });
  let last = null; // Liste + Index des zuletzt gelesenen Punkts, für Folgezeilen
  const push = (list, value) => { list.push(value); last = { list, i: list.length - 1 }; };
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const meta = META.exec(line);
    if (meta) { [, e.project, e.session, e.kind] = meta; last = null; continue; }
    const m = /^- (.*)$/.exec(line);
    if (!m) { // Umbruch: gehört zum vorigen Punkt
      if (last) last.list[last.i] += ' ' + line.trim();
      else e.context = (e.context + ' ' + line.trim()).trim();
      continue;
    }
    const body = m[1];
    if (body.startsWith('**Kontext:**')) { e.context = body.slice(12).trim(); last = null; }
    else if (body.startsWith('💡 **Erkenntnis:**')) push(e.insights, body.slice('💡 **Erkenntnis:**'.length).trim());
    else if (body.startsWith('⏳ **Offen:**')) push(e.open, body.slice('⏳ **Offen:**'.length).trim());
    else push(e.bullets, body.trim());
  }
  e.insights = e.insights.map((s) => s.replace(/\s*#mycel-candidate\s*$/, '').trim());
  e.hash = createHash('sha256').update(raw).digest('hex');
  // Ohne Session und Startzeit gibt es nichts zu entdoppeln: die ID hängt am Inhalt.
  e.id = e.session && e.start ? `${sphere}/${day}/${e.session}/${e.start}` : `${sphere}/${day}/h-${e.hash.slice(0, 12)}`;
  return e;
}

/** Liest die Einträge einer Tagesdatei; gleiche Session + Startzeit: letzte Fassung gewinnt. */
export function parseJournalDay(text, { sphere, day }) {
  const byId = new Map();
  for (const block of String(text).replace(/\r\n?/g, '\n').split(/\n(?=### )/)) {
    if (!block.startsWith('### ')) continue; // Kopfbereich vor dem ersten Eintrag
    const e = parseEntry(block.trimEnd(), sphere, day);
    byId.set(e.id, e);
  }
  return [...byId.values()];
}

/** Alle Journaltage vor `before`, aufsteigend nach Tag, dann Sphäre. */
export function listJournalDays(vaultPath, { before }) {
  const days = [];
  for (const sphere of SPHERES) {
    const dir = join(vaultPath, '_System/journal', sphere);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      const m = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(f);
      if (m && m[1] < before) days.push({ sphere, day: m[1], path: join(dir, f) });
    }
  }
  return days.sort((a, b) => a.day.localeCompare(b.day) || a.sphere.localeCompare(b.sphere));
}
