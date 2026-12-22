/**
 * Notiz zu einem Dokument (VCP-154): YAML-Frontmatter mit `type: dokument`,
 * Kerninfos als Text, Fristen und der Link aufs verschlüsselte Original.
 *
 * Das Frontmatter schreiben wir selbst, mit vorsichtigem Quoting: Ohne
 * Anführungszeichen bleibt nur, was jeder YAML-Leser genau als diesen String
 * liest (oder ISO-Datum, Zahl, Wahrheitswert). Alles andere geht als
 * JSON-String ohne Escapes (gültiges YAML), mit " oder \ einfach gequotet
 * (siehe `yamlScalar`), weil der Vault-Parser keine Escapes auflöst. Zeilenumbrüche und
 * Steuerzeichen in Werten werden abgelehnt.
 *
 * Der Vault-Parser (`src/vault/markdown.js`) kennt keine Listen von Objekten,
 * deshalb liest `parseDeadlines` die Fristen direkt aus dem Notiztext.
 */

export const TIME_ZONE = 'Europe/Berlin';
export const FIELD_KEY = /^[a-z][a-z0-9_]{0,40}$/;
export const REPEATS = { jaehrlich: 'jährlich', monatlich: 'monatlich' };

/** Felder, die die Notiz selbst setzt, samt Aliassen des Vault-Parsers (typ → type usw.). */
export const RESERVED_FIELDS = new Set([
  'type', 'typ', 'title', 'titel', 'dokument_id', 'kategorie', 'bereich', 'fristen', 'ersetzt',
  'tags', 'tag', 'erfasst', 'created', 'aliases', 'alias', 'quelle', 'source', 'autor', 'autoren', 'author',
  'organization', 'org', 'status', 'updated', 'date', 'captured', 'fetched',
]);

const CTRL = new RegExp('[\\u0000-\\u0008\\u000a-\\u001f\\u007f\\u2028\\u2029]');
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RESERVED_WORDS = /^(true|false|yes|no|on|off|y|n|null|~)$/i;
const PLAIN = /^[\p{L}_][\p{L}\p{N} _./()+€-]*$/u;
const TAG = /^[\p{L}\p{N}_/-]+$/u;

export class NoteError extends Error {}

/** Gültiges Kalenderdatum JJJJ-MM-TT? */
export function isIsoDate(s) {
  if (typeof s !== 'string' || !ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Datum JJJJ-MM-TT eines Zeitpunkts in einer Zeitzone. */
export function dateIn(date, tz = TIME_ZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** Datum um `days` Tage verschieben (UTC-Rechnung auf reinen Daten). */
export function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Datum um `months` Monate verschieben; der Tag bleibt, in kürzeren Monaten der letzte. */
export function addMonths(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}

/** YAML-Skalar für einen Wert; Strings mit Zeilenumbruch werden abgelehnt. */
export function yamlScalar(value, what = 'Wert') {
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new NoteError(`${what} ist keine gültige Zahl.`);
    return String(value);
  }
  const s = String(value ?? '');
  if (CTRL.test(s)) throw new NoteError(`${what} darf keine Zeilenumbrüche oder Steuerzeichen enthalten.`);
  if (isIsoDate(s)) return s;
  if (PLAIN.test(s) && !/\s$/.test(s) && !RESERVED_WORDS.test(s)) return s;
  // Der Vault-Parser entfernt nur die äußeren Anführungszeichen und kennt keine
  // Escapes. Mit " oder \ deshalb einfach gequotet (dort ist beides wörtlich);
  // kommt auch ' vor (müsste verdoppelt werden), wird " zu ' und \ zu /.
  if (/["\\]/.test(s)) {
    if (!s.includes("'")) return `'${s}'`;
    return JSON.stringify(s.replace(/"/g, "'").replace(/\\/g, '/'));
  }
  return JSON.stringify(s);
}

/** Linkziel aus `[[Ziel]]`, `[[Ziel|Alias]]` oder `Ziel.md`; null, wenn leer. */
export function linkTarget(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/^\[\[(.*)\]\]$/);
  if (m) s = m[1].split('|')[0].trim();
  s = s.replace(/\.md$/i, '').trim();
  if (!s || /[[\]|#^]/.test(s) || CTRL.test(s)) throw new NoteError(`„${raw}“ ist kein gültiger Verweis auf eine Notiz.`);
  return s;
}

/** Tags ohne Raute, klein, ohne Doppelte; `dokument` immer zuerst. */
export function normalizeTags(tags = []) {
  const out = ['dokument'];
  for (const raw of tags ?? []) {
    const t = String(raw ?? '').replace(/^#/, '').trim().toLowerCase();
    if (!t) continue;
    if (!TAG.test(t)) throw new NoteError(`„${raw}“ ist kein gültiger Tag (Buchstaben, Ziffern, _, - und /).`);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/** Wiederholung aus der Notiz (`jaehrlich`, auch `jährlich`) oder null. */
const repeatKey = (v) => {
  const s = String(v ?? '').toLowerCase().replace('ä', 'ae');
  return s in REPEATS ? s : null;
};

/**
 * Markdown der Notiz. `deadlines`: `[{ date, title, repeat?, task? }]`, `task`
 * ist `{ ref, url }` einer Zunder-Aufgabe. `captured` ist ein Date (oder ein
 * fertiges Datum JJJJ-MM-TT).
 */
export function renderDocumentNote({
  id, title, category, area = null, fields = {}, summary = '', deadlines = [], tags = [], replaces = null, captured, publicUrl, tz = TIME_ZONE,
}) {
  if (!id) throw new NoteError('Die Dokument-ID fehlt.');
  const t = String(title ?? '').trim();
  if (!t) throw new NoteError('Der Titel fehlt.');
  const fm = ['---', 'type: dokument', `title: ${yamlScalar(t, 'Der Titel')}`, `dokument_id: ${yamlScalar(String(id), 'Die Dokument-ID')}`];
  if (category) fm.push(`kategorie: ${yamlScalar(String(category).trim(), 'Die Kategorie')}`);
  if (area) fm.push(`bereich: ${yamlScalar(String(area).trim(), 'Der Bereich')}`);
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (!FIELD_KEY.test(key)) throw new NoteError(`Feldname „${key}“ ist ungültig (nur a–z, 0–9 und _, beginnt mit einem Buchstaben, höchstens 41 Zeichen).`);
    if (RESERVED_FIELDS.has(key)) throw new NoteError(`Feldname „${key}“ ist reserviert und wird von der Notiz selbst gesetzt.`);
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw new NoteError(`Feld „${key}“: nur Text, Zahl oder Wahrheitswert.`);
    fm.push(`${key}: ${yamlScalar(value, `Feld „${key}“`)}`);
  }
  if (deadlines.length) {
    fm.push('fristen:');
    for (const d of deadlines) {
      if (!isIsoDate(d.date)) throw new NoteError(`„${d.date}“ ist kein Datum (JJJJ-MM-TT).`);
      fm.push(`  - datum: ${d.date}`, `    titel: ${yamlScalar(String(d.title ?? '').trim(), 'Der Titel einer Frist')}`);
      if (d.repeat) fm.push(`    wiederholung: ${repeatKey(d.repeat) ?? yamlScalar(d.repeat)}`);
      if (d.task?.ref || d.task?.id) fm.push(`    aufgabe: ${yamlScalar(d.task.ref ?? d.task.id, 'Die Aufgabe')}`);
    }
  }
  const target = replaces ? linkTarget(replaces) : null;
  if (target) fm.push(`ersetzt: ${yamlScalar(`[[${target}]]`, 'Der Verweis')}`);
  fm.push(`tags: [${normalizeTags(tags).map((x) => yamlScalar(x)).join(', ')}]`);
  fm.push(`erfasst: ${typeof captured === 'string' && isIsoDate(captured) ? captured : dateIn(captured ?? new Date(), tz)}`);
  fm.push('---');

  const body = ['', `# ${t}`, ''];
  const text = String(summary ?? '').trim();
  if (text) body.push(text, '');
  if (target) body.push(`Ersetzt [[${target}]].`, '');
  if (deadlines.length) {
    body.push('## Fristen', '');
    for (const d of deadlines) {
      const repeat = repeatKey(d.repeat);
      const task = d.task ? ` → ${d.task.url ? `[${d.task.ref ?? 'Aufgabe'}](${d.task.url})` : d.task.ref ?? d.task.id}` : '';
      body.push(`- ${d.date}: ${String(d.title).trim()}${repeat ? ` (${REPEATS[repeat]})` : ''}${task}`);
    }
    body.push('');
  }
  const base = String(publicUrl ?? '').replace(/\/+$/, '');
  body.push('## Original', '', `Verschlüsselt abgelegt. Öffnen in Laterne: ${base}/dokumente#${id}`, '');
  return [...fm, ...body].join('\n');
}

/** Wert aus einer Frontmatter-Zeile: JSON- oder einfach gequotet oder roh. */
function unquote(raw) {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

const KEYS = { datum: 'date', titel: 'title', aufgabe: 'task', wiederholung: 'repeat', date: 'date', title: 'title', task: 'task', repeat: 'repeat' };

function fromItem(item) {
  const out = {};
  for (const [k, v] of Object.entries(item ?? {})) if (KEYS[k] && v != null && v !== '') out[KEYS[k]] = String(v);
  if (!isIsoDate(out.date)) return null;
  return { date: out.date, title: out.title ?? '', task: out.task ?? null, repeat: repeatKey(out.repeat) };
}

/**
 * Fristen einer Dokument-Notiz als `[{ date, title, task, repeat }]`. Nimmt den
 * Notiztext (Frontmatter mit `fristen:` als Blockliste) oder ein Frontmatter-
 * Objekt, dessen `fristen` schon Objekte sind. Unlesbare Einträge fallen weg.
 */
export function parseDeadlines(input) {
  if (input && typeof input === 'object') {
    return Array.isArray(input.fristen) ? input.fristen.map((x) => (x && typeof x === 'object' ? fromItem(x) : null)).filter(Boolean) : [];
  }
  const lines = String(input ?? '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return [];
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end === -1) return [];
  const start = lines.findIndex((l, i) => i > 0 && i < end && /^fristen\s*:\s*$/.test(l));
  if (start === -1) return [];
  const items = [];
  let current = null;
  for (let i = start + 1; i < end; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) break; // nächster Schlüssel auf oberster Ebene
    const m = line.match(/^\s*(-\s+)?([A-Za-z_]+)\s*:\s*(.*)$/);
    if (!m) continue;
    if (m[1]) {
      current = {};
      items.push(current);
    }
    if (current) current[m[2]] = unquote(m[3]);
  }
  return items.map(fromItem).filter(Boolean);
}
