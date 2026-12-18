import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SPHERES = ['privat', 'arbeit'];
const HEADING = /^### (\d{2}:\d{2})–(\d{2}:\d{2}) · (.*)$/;
const META = /^- \*\*Projekt:\*\* (.*?) · \*\*Session:\*\* `([^`]*)` · (\w+)/;

function parseEntry(raw, sphere, day) {
  const lines = raw.split('\n');
  const [, start, end, title] = HEADING.exec(lines[0]);
  const e = { sphere, day, session: '', start, end, title: title.trim(), kind: '', project: '', context: '', bullets: [], insights: [], open: [] };
  let last = null; // Liste + Index des zuletzt gelesenen Punkts, für Folgezeilen
  const push = (list, value) => { list.push(value); last = { list, i: list.length - 1 }; };
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const meta = META.exec(line);
    if (meta) { [, e.project, e.session, e.kind] = meta; last = null; continue; }
    const m = /^- (.*)$/.exec(line);
    if (!m) { // Umbruch: gehört zum vorigen Punkt
      if (last) last.list[last.i] += ' ' + line.trim();
      else if (e.context) e.context += ' ' + line.trim();
      continue;
    }
    const body = m[1];
    if (body.startsWith('**Kontext:**')) { e.context = body.slice(12).trim(); last = null; }
    else if (body.startsWith('💡 **Erkenntnis:**')) push(e.insights, body.slice('💡 **Erkenntnis:**'.length).trim());
    else if (body.startsWith('⏳ **Offen:**')) push(e.open, body.slice('⏳ **Offen:**'.length).trim());
    else push(e.bullets, body.trim());
  }
  e.insights = e.insights.map((s) => s.replace(/\s*#mycel-candidate\s*$/, '').trim());
  e.id = `${sphere}/${day}/${e.session}/${start}`;
  e.hash = createHash('sha256').update(raw).digest('hex');
  return e;
}

/** Liest die Einträge einer Tagesdatei; gleiche Session + Startzeit: letzte Fassung gewinnt. */
export function parseJournalDay(text, { sphere, day }) {
  const byId = new Map();
  for (const block of String(text).split(/\n(?=### )/)) {
    if (!HEADING.test(block.split('\n')[0])) continue;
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
