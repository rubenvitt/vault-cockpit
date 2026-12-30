import { readFileSync } from 'node:fs';
import { listJournalDays, parseJournalDay } from './journal.js';
import { filterWorkEntry } from './policy.js';
import { lintConflictsAndDrafts } from './mycel.js';

const OPEN_AFTER_DAYS = 14;
const MAX_DRAFTS = 10;
const MAX_CONFLICTS = 10;
const MAX_OPEN_ACTIVE = 100;
// VCP-173: höchstens so viele Punkte je Nacht einordnen, dazu eine Rate aus dem Nachlauf (`gemeldet`).
export const MAX_CLASSIFY = 40;
export const NACHLAUF_PER_NIGHT = 15;
const IDEA_DIR = '00-inbox/Ideen';

const dayMinus = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const words = (s) => new Set(String(s ?? '').toLowerCase().match(/[\p{L}\p{N}]{5,}/gu) ?? []);
const overlaps = (a, b) => { const wb = words(b); return [...words(a)].filter((w) => wb.has(w)).length >= 2; };
const inWiki = (hits) => hits.filter((h) => h.path.startsWith('wiki/'));

/** Wiki-Seiten, die seit `lastRun` neu oder geändert sind (Index-mtime oder `updated`). */
function changedWikiPaths(index, lastRun) {
  const since = lastRun ? Date.parse(lastRun) : 0;
  const sinceDay = lastRun ? lastRun.slice(0, 10) : '';
  return new Set(index.db.prepare("SELECT path, updated, mtime FROM notes WHERE path LIKE 'wiki/%'").all()
    .filter((r) => r.mtime > since || (r.updated && String(r.updated).slice(0, 10) >= sinceDay && sinceDay))
    .map((r) => r.path));
}

async function collectIdeas({ index, search, entries, lastRun }) {
  const changed = changedWikiPaths(index, lastRun);
  const ideas = [];
  for (const row of index.listFolder(IDEA_DIR, { limit: 1000 })) {
    if (row.path.slice(IDEA_DIR.length + 1).includes('/')) continue; // nur oberste Ebene
    const note = index.getNote(row.path);
    if (note?.frontmatter?.status === 'befoerdert') continue;
    const title = row.title || row.path;
    const near = (await search(title, { limit: 10 })).filter((h) => changed.has(h.path) && overlaps(title, h.title)).slice(0, 2)
      .map((h) => ({ path: h.path, why: 'Seite neu oder geändert seit dem letzten Lauf' }));
    for (const e of entries) {
      if (e.insights.some((i) => overlaps(title, i))) near.push({ path: e.id, why: 'Erkenntnis von heute Nacht' });
    }
    if (near.length) ideas.push({ path: row.path, title, near });
  }
  return ideas;
}

/** Deterministische Vorarbeit: wählt aus, was der Agent heute Nacht bekommt. */
export async function collectInput({
  vaultPath, index, search, state, rules, today, quota, includeConflicts = false, lint = lintConflictsAndDrafts, classify = false,
}) {
  if (!state.firstRunDay()) state.setFirstRunDay(today);
  const firstRunDay = state.firstRunDay();
  const lastRun = state.lastRun();
  // Erster Lauf (lastRun null): nur gestern vollständig, die Historie läuft über die Quote.
  const freshFrom = lastRun ? lastRun.slice(0, 10) : dayMinus(today, 1);
  const stats = { pendingBacklog: 0, deniedWork: 0, unparsed: 0 };
  const denied = [];

  const fresh = [];
  const backlog = [];
  for (const { sphere, day, path } of listJournalDays(vaultPath, { before: today })) {
    const text = readFileSync(path, 'utf8');
    for (const raw of parseJournalDay(text, { sphere, day })) {
      if (state.done(raw.id) === raw.hash) continue;
      let entry = raw;
      if (sphere === 'arbeit') {
        entry = filterWorkEntry(raw, rules);
        if (!entry) { // entschieden, nicht verloren: der Lauf vermerkt es (mit den verarbeiteten) als erledigt
          denied.push({ id: raw.id, hash: raw.hash });
          continue;
        }
      }
      // `>=`: der Tag des letzten Laufs ist beim Lauf nie fertig gewesen, Erledigtes ist oben schon ausgesiebt.
      (day >= freshFrom ? fresh : backlog).push(entry);
    }
  }
  stats.deniedWork = denied.length;
  // Höchstens 2 × Quote je Lauf, damit der Agent im Zeitlimit bleibt: frische zuerst (älteste zuerst), der Rest wartet im Rückstau.
  const freshTaken = fresh.slice(0, 2 * quota);
  const taken = backlog.slice(0, Math.min(quota, 2 * quota - freshTaken.length));
  stats.pendingBacklog = backlog.length - taken.length + fresh.length - freshTaken.length;
  const entries = [...taken, ...freshTaken];
  stats.unparsed = entries.filter((e) => e.kind === 'unparsed').length;

  // Offene Punkte
  const legacyBefore = dayMinus(firstRunDay, OPEN_AFTER_DAYS); // schon beim ersten Lauf über 14 Tage alt
  state.upsertOpen(entries.flatMap((e) => e.open.map((text, i) => ({
    id: `${e.id}#o${i}`, entryId: e.id, sphere: e.sphere, day: e.day, text, title: e.title,
    status: e.day < legacyBefore ? 'altbestand' : 'offen', by: null,
  }))));
  const all = state.openItems();
  const dueBefore = dayMinus(today, OPEN_AFTER_DAYS);
  // Unklare Punkte (VCP-173) stehen jede Nacht im Bericht, sie werden nie bloß einmal „gemeldet“.
  const openDue = all.filter((o) => o.status === 'offen' && !o.einordnung && o.day <= dueBefore);
  // Abgleich jede Nacht: die neuesten noch offenen Punkte und alle fälligen.
  const notDue = all.filter((o) => o.status === 'offen' && (o.einordnung || o.day > dueBefore)).sort((a, b) => b.day.localeCompare(a.day));
  const openActive = [...notDue.slice(0, MAX_OPEN_ACTIVE), ...openDue];
  const legacyOpen = all.filter((o) => o.status === 'altbestand' && !o.legacyEmitted).slice(0, quota);

  // Einordnen (VCP-173, nur mit Zunder-Aufgaben): offene Punkte ohne Einordnung, neueste zuerst, alle
  // fälligen dazu; der Nachlauf bietet je Nacht eine Rate der früher nur gemeldeten Punkte an.
  let toClassify = [];
  let nachlauf = [];
  if (classify) {
    const unsorted = all.filter((o) => o.status === 'offen' && !o.einordnung && o.day > dueBefore).sort((a, b) => b.day.localeCompare(a.day));
    toClassify = [...unsorted.slice(0, Math.max(0, MAX_CLASSIFY - openDue.length)), ...openDue];
    nachlauf = all.filter((o) => o.status === 'gemeldet')
      .sort((a, b) => (a.offered ?? 0) - (b.offered ?? 0) || a.day.localeCompare(b.day) || a.id.localeCompare(b.id))
      .slice(0, NACHLAUF_PER_NIGHT);
    state.noteOffered(nachlauf.map((o) => o.id));
  }

  // Nachbarn und Cluster
  const neighbours = {};
  const byTop = new Map();
  for (const e of entries) {
    const list = [];
    for (const insight of e.insights) {
      const hits = inWiki(await search(insight, { limit: 10 })).slice(0, 3);
      if (hits[0]) byTop.set(hits[0].path, [...new Set([...(byTop.get(hits[0].path) ?? []), e.id])]);
      for (const h of hits) if (!list.some((x) => x.path === h.path)) list.push(h);
    }
    if (list.length) neighbours[e.id] = list;
  }
  const clusters = [...byTop.values()].filter((ids) => ids.length > 1);

  const { conflicts, drafts } = await lint(vaultPath);
  return {
    entries,
    neighbours,
    clusters,
    drafts: [...drafts].sort((a, b) => (b.tage ?? 0) - (a.tage ?? 0)).slice(0, MAX_DRAFTS), // Schwelle prüft mycel
    conflicts: includeConflicts ? conflicts.slice(0, MAX_CONFLICTS) : [],
    openDue,
    openActive,
    legacyOpen,
    toClassify,
    nachlauf,
    unclear: all.filter((o) => o.status === 'offen' && o.einordnung === 'unklar').sort((a, b) => a.day.localeCompare(b.day)),
    denied,
    ideas: await collectIdeas({ index, search, entries, lastRun }),
    stats,
  };
}

const bullet = (s) => `- ${s}`;

/** Eingabe für den Agenten; Arbeitseinträge tragen nie ein Projekt (kommt gefiltert an). */
export function renderPackage(pkg) {
  const out = ['<traum>', '## Journal-Einträge dieser Nacht', 'Melde jede verarbeitete Eintrags-ID unter „verarbeitet“.'];
  for (const e of pkg.entries) {
    out.push('', `### ${e.id}`, `Titel: ${e.title}`, ...(e.project ? [`Projekt: ${e.project}`] : []), `Art: ${e.kind}`);
    if (e.context) out.push(`Kontext: ${e.context}`);
    out.push(...e.bullets.map(bullet), ...e.insights.map((i) => `- Erkenntnis: ${i}`), ...e.open.map((o) => `- Offen: ${o}`));
    for (const n of pkg.neighbours[e.id] ?? []) out.push(`- Nachbar: ${n.path} (${n.title})`);
  }
  if (pkg.clusters.length) out.push('', '## Cluster (gleiche Wiki-Seite als nächster Nachbar)', ...pkg.clusters.map((c) => bullet(c.join(', '))));
  if (pkg.drafts.length) out.push('', '## Entwürfe ohne Entscheidung', ...pkg.drafts.map((d) => bullet(`${d.page} (${d.tage ?? '?'} Tage)`)));
  if (pkg.conflicts.length) out.push('', '## Widersprüche', ...pkg.conflicts.map((c) => bullet(`${c.page}${c.other ? ` ↔ ${c.other}` : ''}${c.vorschlag ? ` – ${c.vorschlag}` : ''}`)));
  const classifying = pkg.toClassify?.length || pkg.nachlauf?.length;
  // Beim Einordnen stehen die fälligen Punkte unter „Einordnen“, nicht doppelt.
  const due = new Set([...pkg.openDue, ...(pkg.toClassify ?? [])].map((o) => o.id));
  const active = (pkg.openActive ?? []).filter((o) => !due.has(o.id)); // fällige stehen unten
  if (active.length) out.push('', '## Noch offene Punkte – erledigt einer davon sich durch einen Eintrag?', ...active.map((o) => bullet(`${o.id}: ${o.text} (${o.day})${o.einordnung === 'unklar' ? ' [unklar]' : ''}`)));
  const dueOnly = pkg.openDue.filter((o) => !(pkg.toClassify ?? []).some((c) => c.id === o.id));
  if (dueOnly.length) out.push('', '## Fällige offene Punkte', ...dueOnly.map((o) => bullet(`${o.id}: ${o.text} (${o.day})`)));
  if (classifying) {
    const cand = pkg.candidates ?? {};
    const point = (o) => [
      bullet(`${o.id}: ${o.text} (${o.day}${o.title ? `, Eintrag „${o.title}“` : ''})`),
      ...(cand[o.id] ?? []).map((c) => `  - Zunder: ${c.ref} [${c.status}] ${c.title}`),
    ];
    if (pkg.toClassify?.length) out.push('', '## Offene Punkte zum Einordnen', 'Ordne jeden unter „einordnung“ ein, wie der Skill es beschreibt.', ...pkg.toClassify.flatMap(point));
    if (pkg.nachlauf?.length) out.push('', '## Nachlauf: früher nur gemeldete Punkte', 'Ebenso einordnen; neue Punkte gehen bei der Höchstzahl vor.', ...pkg.nachlauf.flatMap(point));
  }
  if (pkg.legacyOpen.length) out.push('', '## Altbestand offener Punkte', ...pkg.legacyOpen.map((o) => bullet(`${o.id}: ${o.text} (${o.day})`)));
  if (pkg.ideas.length) {
    out.push('', '## Ideen mit Anknüpfung');
    for (const i of pkg.ideas) out.push(bullet(`${i.path} – ${i.title}`), ...i.near.map((n) => `  - ${n.path}: ${n.why}`));
  }
  const s = pkg.stats;
  out.push('', '## Zahlen', `- Rückstau: ${s.pendingBacklog}`, `- Verworfene Arbeitseinträge: ${s.deniedWork}`, `- Ungeparste Einträge: ${s.unparsed}`, '</traum>');
  return out.join('\n');
}
