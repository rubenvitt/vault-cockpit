/**
 * Phönix-Wochenziel aus dem Vault.
 *
 * Jede Woche hat eine Notiz vom Typ `1-wochen-feuer` mit `zeitraum`
 * („12.10.2026 – 18.10.2026“) im Frontmatter und einem Abschnitt
 * „## Feuer-Ziel“. Das Cockpit zeigt dessen ersten Absatz; gepflegt wird die
 * Notiz weiter in Obsidian. Fehlt die Notiz einer Woche, legt `planFeuer` sie
 * passend zum laufenden Feuersturm an.
 */

export const FEUER_TYPE = '1-wochen-feuer';

/** Erstes Datum aus `zeitraum` als JJJJ-MM-TT, sonst null. */
export function zeitraumStart(value) {
  const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(String(value ?? ''));
  if (!m) return null;
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** Erster Absatz unter einer Überschrift `## <name>`. */
export function sectionParagraph(content, name) {
  const lines = String(content ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${name}\\s*$`, 'i').test(l.trim()));
  if (start === -1) return null;
  const para = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    if (!line.trim()) {
      if (para.length) break;
      continue;
    }
    para.push(line.trim());
  }
  return para.length ? para.join(' ') : null;
}

/** Ganzer Abschnitt `## <name>` bis zur nächsten Überschrift dieser oder höherer Ebene; leer oder fehlend: null. */
export function sectionBody(content, name) {
  const lines = String(content ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${name}`.toLowerCase());
  if (start === -1) return null;
  const end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim() || null;
}

/**
 * Punkte eines Abschnitts wie „Außerdem“: eine Zeile je Punkt, ohne Aufzählungszeichen und Kästchen.
 * Eingerückte Zeilen zählen zum Punkt davor; leer oder fehlend: [].
 */
export function sectionItems(body) {
  const items = [];
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const text = raw.trim().replace(/^(?:[-*+•]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, '').trim();
    if (!text) continue;
    if (/^\s/.test(raw) && items.length) items[items.length - 1] += ` ${text}`;
    else items.push(text);
  }
  return items;
}

/**
 * Die Feuer-Notiz der Woche: die, deren `zeitraum` am Montag beginnt. Für die
 * laufende Woche zählt ersatzweise die Notiz mit `status: aktiv`.
 */
export function findFeuer(index, week, { current = false } = {}) {
  const notes = index.notesOfType(FEUER_TYPE);
  const note =
    notes.find((n) => zeitraumStart(n.frontmatter.zeitraum) === week.monday) ??
    (current ? notes.find((n) => String(n.status ?? '').toLowerCase() === 'aktiv') : null);
  if (!note) return null;
  const full = index.getNote(note.path);
  const fm = note.frontmatter;
  return {
    path: note.path,
    title: note.title ?? note.path.split('/').pop().replace(/\.md$/i, ''),
    status: note.status ?? null,
    zeitraum: typeof fm.zeitraum === 'string' ? fm.zeitraum : null,
    alignment: typeof fm.alignment === 'string' ? fm.alignment : null,
    goal: sectionParagraph(full?.content, 'Feuer-Ziel'),
    firstMove: sectionParagraph(full?.content, 'Erster Zug'),
    // Erst seit 2027; ältere Notizen haben diese Abschnitte nicht.
    also: sectionBody(full?.content, 'Außerdem'),
    later: sectionBody(full?.content, 'Bewusst später'),
  };
}

const FEUERSTURM_WEEKS = 12;
const DAY_NAMES = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const DAY_MS = 86_400_000;

const dmy = (iso) => iso.split('-').reverse().join('.');
const dm = (iso) => dmy(iso).slice(0, 6);
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Text für eine Tabellenzelle: eine Zeile, ohne Spaltentrenner. */
export const cell = (text) => oneParagraph(text).replaceAll('|', '/');
/** „Mi 30.12.“ */
export const dayLabel = (iso) => `${DAY_NAMES[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7]} ${dm(iso)}`;

/** Ein Absatz für die Notiz: Zeilenumbrüche werden zu Leerzeichen. */
const oneParagraph = (text) => String(text ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();

/** Dateiname ohne Endung, so wie Wikilinks ihn brauchen. */
export const baseName = (path) => path.split('/').pop().replace(/\.md$/i, '');
const folderOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Laufender Feuersturm (`type: feuersturm`), in dessen Zeitraum der Montag liegt, sonst null; `closed` nimmt auch abgeschlossene. */
export function findFeuersturm(index, monday, { closed = false } = {}) {
  const note = index.notesOfType('feuersturm').find((n) => {
    if (!closed && String(n.status ?? '').toLowerCase() === 'abgeschlossen') return false;
    const start = stormStart(n);
    const end = String(n.frontmatter.ende ?? '').slice(0, 10) || (start && plusDays(start, FEUERSTURM_WEEKS * 7 - 1));
    return start && start <= monday && monday <= end;
  });
  if (!note) return null;
  const title = baseName(note.path);
  // Die Notiz liegt in `feuerstürme/`, die der Wochen daneben in `feuer/` und `reviews/`.
  const own = folderOf(note.path);
  const base = /^feuerst/i.test(own.split('/').pop()) ? folderOf(own) : own;
  const inBase = (name) => (base ? `${base}/${name}` : name);
  return {
    path: note.path, title,
    label: title.replace(/^Feuersturm\s+/i, ''),
    number: Math.floor((Date.parse(monday) - Date.parse(stormStart(note))) / (7 * DAY_MS)) + 1,
    feuerFolder: inBase('feuer'),
    reviewFolder: inBase('reviews'),
  };
}
const stormStart = (n) => (/^\d{4}-\d{2}-\d{2}/.test(String(n.frontmatter.start ?? '')) ? String(n.frontmatter.start).slice(0, 10) : zeitraumStart(n.frontmatter.zeitraum));

/** Ort, Name und Wochennummer nach dem Muster der letzten Feuer-Notiz davor. */
function placeAfterLast(index, week) {
  const before = index
    .notesOfType(FEUER_TYPE)
    .map((n) => ({ ...n, start: zeitraumStart(n.frontmatter.zeitraum) }))
    .filter((n) => n.start && n.start < week.monday)
    .sort((a, b) => b.start.localeCompare(a.start));
  const last = before[0];
  if (!last) throw new Error('Es gibt noch keine Feuer-Notiz, nach deren Muster Laterne eine neue anlegen könnte. Die erste bitte in Obsidian planen.');

  const name = last.path.split('/').pop();
  const lastNo = Number(/^W(\d+)$/i.exec(String(last.frontmatter.woche ?? ''))?.[1] ?? /\bW(\d+)\b/.exec(name)?.[1]);
  if (!lastNo || !/\bW\d+\b/.test(name)) throw new Error(`„${name}“ hat keine Wochennummer (W1 …); danach kann Laterne keine neue Feuer-Notiz benennen.`);
  const number = lastNo + Math.round((Date.parse(week.monday) - Date.parse(last.start)) / (7 * DAY_MS));
  if (number > FEUERSTURM_WEEKS) {
    throw new Error(`Mit dieser Woche wäre es W${number}, der Feuersturm hat nur ${FEUERSTURM_WEEKS} Wochen. Den nächsten Feuersturm bitte in Obsidian planen.`);
  }
  return { folder: folderOf(last.path), fileName: name.replace(/\bW\d+\b/, `W${number}`), number, feuersturm: typeof last.frontmatter.feuersturm === 'string' ? last.frontmatter.feuersturm : null };
}

/**
 * Neue Feuer-Notiz für eine Woche: Name, Ordner und Wochennummer aus dem laufenden Feuersturm,
 * ohne einen solchen nach der letzten Feuer-Notiz weitergezählt („Feuer W3 - 2026-Q4“ → „Feuer
 * W4 - 2026-Q4“). Struktur wie in der Feuer-Planung, dazu „Außerdem“ und „Bewusst später“ (`also`, `later`: fertige
 * Listen). `steps` (`{date, text, id}`) und `flames`
 * (`{date, from, to, text, id}`) sind schon eingetragene Aufgaben; ohne sie bleiben die Tabellen leer.
 *
 * Wirft mit deutscher Meldung, wenn es kein Muster gibt oder der Feuersturm
 * mit dieser Woche vorbei wäre (dann gehört ein neuer Feuersturm geplant).
 */
export function planFeuer(index, week, { goal, firstMove = '', alignment = '', also = '', later = '', steps = [], flames = [], notes = '' }) {
  const storm = findFeuersturm(index, week.monday);
  const place = storm ? { folder: storm.feuerFolder, fileName: `Feuer W${storm.number} - ${storm.label}.md`, number: storm.number, feuersturm: `[[${storm.title}]]` } : placeAfterLast(index, week);
  const { folder, fileName, number, feuersturm } = place;
  const title = fileName.replace(/\.md$/i, '');
  const withId = (x) => `${cell(x.text)}${x.id ? ` \`${x.id}\`` : ''}`;
  const zeitraum = `${dmy(week.monday)} – ${dmy(week.sunday)}`;
  const days = DAY_NAMES.map((d, i) => {
    const own = steps.filter((x) => x.date === plusDays(week.monday, i));
    return `| ${d} ${dm(plusDays(week.monday, i))} | ${own.map(withId).join(' · ') || '–'} | 🔲 |`;
  });
  const flameRows = flames.map((f, i) => `| ${i + 1} | ${dayLabel(f.date)} | ${f.from}–${f.to} | ${withId(f)} | 🔲 |`);

  const content = [
    '---',
    `type: ${FEUER_TYPE}`,
    ...(feuersturm ? [`feuersturm: ${JSON.stringify(feuersturm)}`] : []),
    `woche: W${number}`,
    `zeitraum: "${zeitraum}"`,
    'status: aktiv',
    ...(alignment ? [`alignment: ${JSON.stringify(oneParagraph(alignment))}`] : []),
    'tags:',
    '  - phönix-progression',
    `  - ${FEUER_TYPE}`,
    '---',
    '',
    `# ${title}`,
    '',
    `> ${feuersturm ? `Feuersturm: ${feuersturm} · ` : ''}Woche **${number}/${FEUERSTURM_WEEKS}** · ${dm(week.monday)} – ${dmy(week.sunday)}`,
    '> In Laterne angelegt.',
    '',
    '## Feuer-Ziel',
    '',
    oneParagraph(goal),
    '',
    '## Erster Zug',
    '',
    ...(oneParagraph(firstMove) ? [oneParagraph(firstMove), ''] : []),
    '## Außerdem',
    '',
    ...(also.trim() ? [also.trim(), ''] : []),
    '## Bewusst später',
    '',
    ...(later.trim() ? [later.trim(), ''] : []),
    '## Tägliche Schritte',
    '',
    '| Tag | Schritt | Status |',
    '|-----|---------|--------|',
    ...days,
    '',
    '## Flammen',
    '',
    '| # | Tag | Uhrzeit | Thema | Status |',
    '|---|-----|---------|-------|--------|',
    ...flameRows,
    '',
    '## Notizen',
    '',
    ...(notes ? [notes, ''] : []),
    '## Daily Notes',
    '',
    '→ `/feuer-review`',
    '',
  ].join('\n');

  return { folder, name: fileName, title, number, content };
}
