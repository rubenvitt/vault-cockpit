/** Morgenbericht des Traums, Altbestand-Liste und „gesehen“-Verwaltung. */

const DIR = '_System/traeume';
const LABELS = [
  ['bestaetigt', 'bestätigt'],
  ['ergaenzt', 'ergänzt'],
  ['neu', 'neu'],
  ['befoerdert', 'Entwürfe befördert'],
  ['zusammengelegt', 'zusammengelegt'],
  ['verblasst', 'verblasst'],
  ['widerspruch_geloest', 'Widersprüche gelöst'],
  ['prozedur', 'Prozeduren'],
];
const MAX_IDEAS = 2;
const MAX_REASONS = 10;

/** Fremdtext in eine Zeile zwingen: so kann er keine Überschrift oder Frontmatter einschleusen. */
const oneLine = (s) => String(s ?? '').replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim();
const link = (path) => `[[${oneLine(String(path).split('/').pop().replace(/\.md$/, '')).replace(/[[\]|#]/g, '')}]]`;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const NO_DATE = 'ohne Datum';
const germanDate = (iso) => (ISO.test(iso) ? iso.split('-').reverse().join('.') : NO_DATE);
const shortDate = (iso) => (ISO.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.` : NO_DATE);
const reason = (g) => oneLine(g) || 'ohne Begründung';
const cap = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** `undo: false`: Lauf ohne nutzbare Vorher-Stände (ruhige Nacht, unversiegelt) – keine Rückgängig-Zeile. */
export function renderReport({ runId, day, result, stats = {}, failed = null, undo = true }) {
  const s = stats ?? {};
  const out = ['---', 'type: traum', `lauf: ${oneLine(runId)}`, 'gesehen: null', '---', `# Traum vom ${germanDate(day)}`];
  if (failed) out.push(`⚠️ Abgebrochen: ${oneLine(failed)}`);
  out.push('');

  if (result) {
    const changes = result.aenderungen ?? [];
    const parts = LABELS.map(([art, label]) => [changes.filter((c) => c.art === art).length, label])
      .filter(([n]) => n > 0)
      .map(([n, label]) => `${n} ${label}`);
    const erledigt = (result.offen_erledigt ?? []).length;
    if (erledigt) parts.push(`${erledigt} Offen-Punkte erledigt`);
    if (parts.length) out.push(parts.join(' · '));
  } else if (!failed) {
    out.push('Ruhige Nacht – nichts Neues im Journal.');
  }
  if (s.pendingBacklog) out.push(`Rückstau: ${s.pendingBacklog} Einträge${s.drafts ? ` · Entwürfe im Angebot: ${s.drafts}` : ''}`);
  else if (s.drafts) out.push(`Entwürfe im Angebot: ${s.drafts}`);
  if (result?.zusammenfassung && oneLine(result.zusammenfassung)) out.push('', `> ${cap(oneLine(result.zusammenfassung), 300)}`);

  const ideas = (result?.ideen ?? []).slice(0, MAX_IDEAS);
  if (ideas.length) out.push('', '## 💭 Ideen, die wieder passen', ...ideas.map((i) => `- ${link(i.path)}: ${reason(i.grund)}`));

  const due = s.openDue ?? [];
  if (due.length) out.push('', '## ⏳ Seit über 14 Tagen offen', ...due.map((o) => `- ${shortDate(o.day)} · ${oneLine(o.text)}`));

  const changes = result?.aenderungen ?? [];
  if (changes.length) out.push('', '## Was sich geändert hat', ...changes.map((c) => `- ${oneLine(c.art)} ${link(c.path)} — ${reason(c.grund)}`));

  const rejected = result?.verworfen ?? [];
  const reset = s.zurueckgesetzt ?? [];
  const denied = s.deniedWork ?? 0;
  if (rejected.length || reset.length || denied) {
    out.push('', '## Verworfen');
    if (rejected.length) {
      out.push(`${rejected.length} Erkenntnisse verworfen`);
      out.push(...rejected.slice(0, MAX_REASONS).map((v) => `- ${reason(v.grund)}`));
      if (rejected.length > MAX_REASONS) out.push(`- … und ${rejected.length - MAX_REASONS} weitere`);
    }
    if (reset.length) out.push(`${reset.length} Seiten wegen Datenschutz-Treffer zurückgesetzt: ${reset.map(link).join(', ')}`);
    if (denied) out.push(`${denied} aus \`arbeit/\` per Policy (nur Zahl)`);
  }

  if (undo) out.push('', `↩️ Rückgängig: Seite „Träume“ im Cockpit, Lauf ${oneLine(runId)}`);
  out.push('');
  return out.join('\n');
}

/** Altbestand-Liste. `existing` bleibt unverändert (Ruben hakt von Hand ab); neue Punkte kommen nur hinten dran. */
export function renderLegacy(items, existing = '') {
  // Abgehakte Punkte zählen als bekannt: der Haken wird beim Vergleich ignoriert.
  const key = (l) => l.replace(/^- \[[ xX]\] /, '');
  const known = new Set(existing.split('\n').map(key));
  const byDay = new Map();
  for (const it of items.map((i) => ({ ...i, day: ISO.test(i.day) ? i.day : NO_DATE })).sort((a, b) => a.day.localeCompare(b.day))) {
    const line = `- [ ] ${it.day} · ${oneLine(it.text)}`;
    if (known.has(key(line))) continue;
    known.add(key(line));
    byDay.set(it.day, [...(byDay.get(it.day) ?? []), line]);
  }
  let base = existing;
  if (!base) {
    base = '---\ntype: traum-altbestand\n---\n# Altbestand offener Punkte\n\nDiese Liste arbeiten wir einmal gemeinsam vollständig ab.\n';
  }
  if (!byDay.size) return base;
  const lastHeading = base.split('\n').filter((l) => l.startsWith('### ')).pop();
  let add = base.endsWith('\n') ? '' : '\n';
  let last = lastHeading;
  for (const [day, lines] of byDay) {
    if (last !== `### ${day}`) add += `\n### ${day}\n`;
    last = `### ${day}`;
    add += `${lines.join('\n')}\n`;
  }
  return base + add;
}

const REPORT = new RegExp(`^${DIR}/(\\d{4}-\\d{2}-\\d{2})(?:-\\d+)?\\.md$`);

/** Berichte mit `type: traum` und leerem `gesehen`, älteste zuerst. */
export function unseenReports(index) {
  return index
    .listFolder(DIR, { limit: 1_000_000 })
    .map(({ path }) => ({ path, m: REPORT.exec(path) }))
    .filter(({ m }) => m)
    .filter(({ path }) => {
      const fm = index.getNote(path)?.frontmatter ?? {};
      return fm.type === 'traum' && (fm.gesehen == null || String(fm.gesehen).trim() === '');
    })
    .map(({ path, m }) => ({ path, day: m[1] }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.path.length - b.path.length || a.path.localeCompare(b.path));
}

export function markSeen(editor, path, day) {
  if (!REPORT.test(path)) throw new Error(`„${path}“ ist kein Traum-Bericht unter ${DIR}/`);
  return editor.setFrontmatter({ path, set: { gesehen: day } });
}
