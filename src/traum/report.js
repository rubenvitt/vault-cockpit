/** Morgenbericht des Traums, Altbestand-Liste und „gesehen“-Verwaltung. */
import { readdirSync, readFileSync, writeFileSync, lstatSync, realpathSync, openSync, closeSync, constants } from 'node:fs';
import { join, sep } from 'node:path';
import { parseNote } from '../vault/markdown.js';
import { linkTitle } from './aufgaben.js';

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
const MAX_UNCLEAR = 20;
const einordnungCount = (e) => (e ? (e.uebernommen ?? 0) + (e.laeuft ?? 0) + (e.erledigt ?? 0) + (e.hinfaellig ?? 0) + (e.unklar ?? 0) : 0);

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
  if (s.secretScanFailed) out.push('⚠️ Secret-Scan nicht gelaufen: geänderte Seiten sind nur auf Deny-Begriffe geprüft.');
  const tasks = s.tasks ?? null;
  if (tasks?.error) out.push(`⚠️ Zunder nicht erreichbar, ${tasks.waiting} Aufgaben warten auf die nächste Nacht: ${oneLine(tasks.error)}`);
  out.push('');
  const created = tasks?.created ?? [];

  if (result) {
    const changes = result.aenderungen ?? [];
    const parts = LABELS.map(([art, label]) => [changes.filter((c) => c.art === art).length, label])
      .filter(([n]) => n > 0)
      .map(([n, label]) => `${n} ${label}`);
    const erledigt = (result.offen_erledigt ?? []).length;
    if (erledigt) parts.push(`${erledigt} Offen-Punkte erledigt`);
    if (created.length) parts.push(`${created.length} Aufgaben angelegt`);
    const sorted = einordnungCount(s.einordnung);
    if (sorted) parts.push(`${sorted} Offen-Punkte eingeordnet`);
    if (parts.length) out.push(parts.join(' · '));
  } else if (created.length) {
    out.push(`${created.length} Aufgaben angelegt`);
  } else if (!failed) {
    out.push('Ruhige Nacht – nichts Neues im Journal.');
  }
  if (s.pendingBacklog) out.push(`Rückstau: ${s.pendingBacklog} Einträge${s.drafts ? ` · Entwürfe im Angebot: ${s.drafts}` : ''}`);
  else if (s.drafts) out.push(`Entwürfe im Angebot: ${s.drafts}`);
  if (s.legacyAdded) out.push(`${s.legacyAdded} Punkte nach [[altbestand-offen]] übernommen`);
  if (s.unparsed) out.push(`${s.unparsed} Einträge ohne erkennbares Format`);
  if (result?.zusammenfassung && oneLine(result.zusammenfassung)) out.push('', `> ${cap(oneLine(result.zusammenfassung), 300)}`);

  const ideas = (result?.ideen ?? []).slice(0, MAX_IDEAS);
  if (ideas.length) out.push('', '## 💭 Ideen, die wieder passen', ...ideas.map((i) => `- ${link(i.path)}: ${reason(i.grund)}`));

  const due = s.openDue ?? [];
  if (due.length) out.push('', '## ⏳ Seit über 14 Tagen offen', ...due.map((o) => `- ${shortDate(o.day)} · ${oneLine(o.text)}`));

  // Einordnung offener Punkte (VCP-173): was daraus wurde, und was noch auf Ruben wartet.
  const e = s.einordnung;
  if (einordnungCount(e) || e?.wartet) {
    const parts = [
      [e.uebernommen, 'übernommen'], [e.laeuft, 'laufen von selbst'], [e.erledigt, 'erledigt'],
      [e.hinfaellig, 'hinfällig'], [e.unklar, 'unklar'],
    ].filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
    out.push('', '## 📥 Offene Punkte eingeordnet');
    if (parts.length) out.push(parts.join(' · '));
    if (e.verknuepft?.length) out.push(`- Mit bestehenden Aufgaben verknüpft: ${e.verknuepft.map(oneLine).join(', ')}`);
    if (e.wartet) out.push(`- ${e.wartet} Punkte brauchen eine Aufgabe, die heute keinen Platz hatte (höchstens ${e.max ?? '?'} je Nacht). Sie kommen in der nächsten Nacht wieder.`);
  }
  const unclear = s.unclear ?? [];
  if (unclear.length) {
    out.push('', '## ❓ Offen, bis du entscheidest', ...unclear.slice(0, MAX_UNCLEAR).map((o) => `- ${shortDate(o.day)} · ${oneLine(o.text)}${o.by ? ` — ${oneLine(o.by)}` : ''}`));
    if (unclear.length > MAX_UNCLEAR) out.push(`- … und ${unclear.length - MAX_UNCLEAR} weitere`);
  }

  // Titel sind Agenten-Text (vor dem Anlegen auf Deny-Begriffe und Secrets geprüft): eine Zeile, ohne Link-Zeichen.
  if (created.length) {
    out.push('', '## ✅ In Zunder angelegt', ...created.map((t) => `- [${linkTitle(t.title) || 'Aufgabe'}](${String(t.url).replace(/[\s()]/g, '')})${t.ref ? ` · ${oneLine(t.ref)}` : ''}`));
  }

  const changes = result?.aenderungen ?? [];
  if (changes.length) out.push('', '## Was sich geändert hat', ...changes.map((c) => `- ${oneLine(c.art)} ${link(c.path)} — ${reason(c.grund)}`));

  const rejected = result?.verworfen ?? [];
  const reset = s.zurueckgesetzt ?? [];
  const denied = s.deniedWork ?? 0;
  const tasksDenied = s.tasksDenied ?? 0;
  if (rejected.length || reset.length || denied || tasksDenied) {
    out.push('', '## Verworfen');
    if (rejected.length) {
      out.push(`${rejected.length} Erkenntnisse verworfen`);
      out.push(...rejected.slice(0, MAX_REASONS).map((v) => `- ${reason(v.grund)}`));
      if (rejected.length > MAX_REASONS) out.push(`- … und ${rejected.length - MAX_REASONS} weitere`);
    }
    const secretReset = s.secretZurueckgesetzt ?? [];
    const denyReset = reset.filter((p) => !secretReset.includes(p));
    if (denyReset.length) out.push(`${denyReset.length} Seiten wegen Datenschutz-Treffer zurückgesetzt: ${denyReset.map(link).join(', ')}`);
    if (secretReset.length) out.push(`${secretReset.length} Seiten wegen Secret-Treffer zurückgesetzt: ${secretReset.map(link).join(', ')}`);
    if (denied) out.push(`${denied} aus \`arbeit/\` per Policy (nur Zahl)`);
    if (tasksDenied) out.push(`${tasksDenied} Aufgaben wegen Datenschutz- oder Secret-Treffer nicht in Zunder angelegt`);
  }

  if (undo) out.push('', `↩️ Rückgängig: Seite „Träume“ in Laterne, Lauf ${oneLine(runId)}`);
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

const REPORT = new RegExp(`^${DIR}/(\\d{4}-\\d{2}-\\d{2})(?:-(\\d+))?\\.md$`);

/** Absoluter Pfad eines Berichts, nur wenn er eine echte Datei (kein Symlink) im Vault ist; sonst null. */
function safeFile(vaultPath, path) {
  try {
    const abs = join(vaultPath, path);
    const real = realpathSync(abs);
    const root = realpathSync(vaultPath);
    return lstatSync(abs).isFile() && real.startsWith(root + sep) ? abs : null;
  } catch {
    return null;
  }
}

/** Text eines Berichts von der Platte; null bei Symlink, fremdem Ziel oder Fehler. */
export function readReport(vaultPath, path) {
  if (!REPORT.test(path)) return null;
  const abs = safeFile(vaultPath, path);
  if (!abs) return null;
  try {
    const fd = openSync(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

const bareName = (path) => path.slice(DIR.length + 1, -3);
const isUnseen = (fm) => fm.type === 'traum' && (fm.gesehen == null || String(fm.gesehen).trim() === '');

/**
 * Alle Berichte `{ path, day, n, name, frontmatter }` (Neueste zuerst nicht garantiert).
 * Mit `vaultPath` direkt von der Platte: die Policy kann `_System/` aus dem Index ausnehmen,
 * ein Bericht darf dann nicht unsichtbar werden. Ohne `vaultPath` aus dem Index.
 */
export function listReports(index, { vaultPath } = {}) {
  let found;
  if (vaultPath) {
    let names = [];
    try {
      names = readdirSync(join(vaultPath, DIR));
    } catch {
      /* noch kein Bericht */
    }
    found = names.map((f) => `${DIR}/${f}`).filter((p) => REPORT.test(p)).flatMap((path) => {
      const text = readReport(vaultPath, path);
      return text == null ? [] : [{ path, frontmatter: parseNote(text).frontmatter ?? {} }];
    });
  } else {
    found = index.listFolder(DIR, { limit: 1_000_000 }).filter(({ path }) => REPORT.test(path)).map(({ path }) => ({ path, frontmatter: index.getNote(path)?.frontmatter ?? {} }));
  }
  return found.map(({ path, frontmatter }) => {
    const m = REPORT.exec(path);
    return { path, day: m[1], n: m[2] ? Number(m[2]) : 1, name: bareName(path), frontmatter };
  });
}

/** Berichte mit `type: traum` und leerem `gesehen`, älteste zuerst. */
export function unseenReports(index, opts) {
  return listReports(index, opts)
    .filter((r) => isUnseen(r.frontmatter))
    .map(({ path, day }) => ({ path, day }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.path.length - b.path.length || a.path.localeCompare(b.path));
}

/**
 * `gesehen` setzen. Der Editor lehnt Pfade ab, die der Index nicht kennt (Policy-Ausschluss):
 * dann das Frontmatter direkt auf der Platte ändern, nur für den geprüften Berichtspfad.
 */
export function markSeen(editor, path, day, { vaultPath } = {}) {
  if (!REPORT.test(path)) throw new Error(`„${path}“ ist kein Traum-Bericht unter ${DIR}/`);
  try {
    return editor.setFrontmatter({ path, set: { gesehen: day } });
  } catch (err) {
    // Nur „dem Index unbekannt“ (Policy-Ausschluss); vertraulich/importiert bleibt abgelehnt.
    if (!vaultPath || !/nicht gefunden/.test(err.message)) throw err;
    const abs = safeFile(vaultPath, path);
    const text = abs && readReport(vaultPath, path);
    const m = text && /^---\r?\n([^]*?)\r?\n---(?=\r?\n|$)/.exec(text);
    if (!m) throw err;
    const fm = /^gesehen:.*$/m.test(m[1]) ? m[1].replace(/^gesehen:.*$/m, `gesehen: ${day}`) : `${m[1]}\ngesehen: ${day}`;
    const fd = openSync(abs, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW);
    try {
      writeFileSync(fd, `---\n${fm}\n---${text.slice(m[0].length)}`);
    } finally {
      closeSync(fd);
    }
    return { path, changed: true };
  }
}

const COUNT_PART = new RegExp(`^\\d+ (?:${[...LABELS.map(([, l]) => l), 'Offen-Punkte erledigt', 'Aufgaben angelegt'].join('|')})$`);
const CHANGE = /^- (\S+) \[\[([^\]]+)\]\] — (.*)$/;

/**
 * Bericht (ohne Frontmatter) in Teile für die Karte. Gegenstück zu `renderReport`:
 * Kopfzeilen bis zum ersten `##`, dann Abschnitte; die Rückgängig-Zeile gehört zu keinem.
 */
export function parseReport(body) {
  const out = { warnings: [], counts: [], meta: [], summary: null, sections: {}, changes: [] };
  let section = null;
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('# ') || line.startsWith('↩️')) continue;
    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      out.sections[section] ??= [];
      continue;
    }
    if (section) {
      out.sections[section].push(line);
      const m = section === 'Was sich geändert hat' && CHANGE.exec(line);
      if (m) out.changes.push({ art: m[1], slug: m[2], reason: m[3] });
    } else if (line.startsWith('⚠️')) out.warnings.push(line);
    else if (line.startsWith('> ')) out.summary = line.slice(2);
    else if (!out.counts.length && line.split(' · ').every((p) => COUNT_PART.test(p))) out.counts = line.split(' · ');
    else out.meta.push(line);
  }
  return out;
}

const unseenCache = new Map(); // abs → { mtimeMs, unseen }

/**
 * Zahl der ungesehenen Berichte für die Kopfzeile, ohne `unseenReports` je Seitenaufruf.
 * Merkt sich je Datei die mtime: Obsidian ändert `gesehen` an Ort und Stelle, der Ordner bleibt dabei gleich.
 */
export function countUnseen(vaultPath) {
  let names = [];
  try {
    names = readdirSync(join(vaultPath, DIR));
  } catch {
    return 0;
  }
  let n = 0;
  for (const f of names) {
    const path = `${DIR}/${f}`;
    if (!REPORT.test(path)) continue;
    const abs = join(vaultPath, path);
    let mtimeMs;
    try {
      mtimeMs = lstatSync(abs).mtimeMs;
    } catch {
      continue;
    }
    let hit = unseenCache.get(abs);
    if (hit?.mtimeMs !== mtimeMs) {
      const text = readReport(vaultPath, path);
      hit = { mtimeMs, unseen: text != null && isUnseen(parseNote(text).frontmatter ?? {}) };
      unseenCache.set(abs, hit);
    }
    if (hit.unseen) n++;
  }
  return n;
}
