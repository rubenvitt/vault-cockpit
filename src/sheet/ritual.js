import { addDays } from '../cockpit/week.js';
import { baseName } from '../cockpit/feuer.js';
import { answerText, line, plain } from './blocks.js';
import { sectionText } from './collect.js';

/**
 * Große Rituale: Feuersturm-Rückblick, Aschezeit und Ära-Blick. Derselbe Weg wie bei Tag und
 * Woche. Ein Bogen liegt unter dem letzten Tag des Feuersturms, Zyklus oder Flugs, um den es geht.
 * Seit 2027 hat ein Feuersturm eine Richtung statt drei Zielen, und der Ära-Blick zum Jahreswechsel
 * ersetzt die Zyklus-Retro. Ältere Notizen bleiben lesbar; Bögen der Art `cycleRetro` bietet
 * Laterne nicht mehr an.
 *
 * shortcut: Archivieren, das MOC, offene Aufgaben in Zunder und die Ideen-Inventur bleiben bei den
 * Skills; hierher holen, wenn das am Telefon wirklich fehlt.
 */
export const RITUAL_KINDS = ['stormReview', 'ashes', 'eraReview'];
const NOTE_TYPE = { stormReview: 'feuersturm-review', ashes: 'aschezeit', eraReview: 'ära-blick' };
/** So lange nach dem Ende wird ein Ritual noch angeboten. */
const DAYS = { stormReview: 28, ashes: 14, eraReview: 28 };
/** Sammelordner der Feuerstürme; im Archiv liegt jeder in seinem eigenen. */
const STORMS = /^feuerst(ü|u\u0308)rme$/i;
const FLIGHT = 'flug';
const CYCLE = 'phönix-zyklus';
const ERAS = ['phönix-ära', 'ära'];

const day = (v) => /^\d{4}-\d{2}-\d{2}/.exec(v instanceof Date ? v.toISOString() : String(v ?? ''))?.[0] ?? null;
const dmy = (iso) => iso.split('-').reverse().join('.');
/** `[[Ordner/Name|Alias]]` → `Name` */
const linked = (v) => baseName(String(Array.isArray(v) ? v[0] : v ?? '').replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0]);
const folderOf = (path) => path.split('/').slice(0, -1).join('/');
/** Punkte einer Markdown-Liste, ohne Kästchen und Fettdruck. */
export const listItems = (text) => [...String(text ?? '').matchAll(/^\s*(?:[-*]|\d+\.)\s+(?:\[.\]\s+)?(.+)$/gm)].map((m) => m[1].replace(/\*\*/g, '').trim()).filter(Boolean);
/** Feuersturm aus dem Namen: `Feuersturm 2027-Q1` → `2027-Q1`. */
const labelOf = (title) => title.replace(/^Feuersturm\s+/i, '');

export function createRitualCollector({ index }) {
  const notes = (type) => index.notesOfType(type);
  const bodyOf = (path) => {
    const row = path ? index.getNote(path) : null;
    return row && !row.sensitivity ? String(row.content ?? '').replace(/^---\n[\s\S]*?\n---\n/, '') : '';
  };
  const about = (type, key, title) => notes(type).filter((n) => linked(n.frontmatter[key]) === title);
  const ended = (type) => notes(type).map((n) => ({ path: n.path, type, title: baseName(n.path), end: day(n.frontmatter.ende), frontmatter: n.frontmatter })).filter((n) => n.end).sort((a, b) => b.end.localeCompare(a.end));
  const inside = (kind, end, today, from) => from <= today && today <= addDays(end, DAYS[kind]);
  /** Zyklus oder Flug, zu dem ein Feuersturm gehört. */
  const holderOf = (fm) => {
    const flight = linked(fm.flug);
    const found = flight && notes(FLIGHT).find((n) => baseName(n.path) === flight);
    if (found) return found;
    const cycle = linked(fm.zyklus);
    return (cycle && notes(CYCLE).find((n) => baseName(n.path) === cycle)) || null;
  };
  const eraOf = (fm) => {
    const name = linked(fm['ära']);
    return (name && ERAS.flatMap(notes).find((n) => baseName(n.path) === name)) || null;
  };

  /** Rituale, deren Zeit gekommen ist. `ok`: Es gibt noch keine Notiz dazu. */
  function due(today) {
    const out = [];
    const storm = ended('feuersturm').find((s) => addDays(s.end, -2) <= today);
    if (storm) {
      const reviewed = about(NOTE_TYPE.stormReview, 'feuersturm', storm.title).length > 0;
      if (inside('stormReview', storm.end, today, addDays(storm.end, -2))) out.push({ kind: 'stormReview', date: storm.end, title: storm.title, parent: storm, ok: !reviewed });
      if (reviewed && inside('ashes', storm.end, today, addDays(storm.end, 1))) out.push({ kind: 'ashes', date: storm.end, title: storm.title, parent: storm, ok: !about(NOTE_TYPE.ashes, 'feuersturm', storm.title).length });
    }
    // Erst nach dem letzten Tag. Der Zyklus 2026-H2 ist der letzte; danach endet jedes Jahr ein Flug.
    const span = [...ended(CYCLE), ...ended(FLIGHT)].sort((a, b) => b.end.localeCompare(a.end)).find((c) => c.end < today);
    if (span && inside('eraReview', span.end, today, addDays(span.end, 1))) {
      const key = span.type === FLIGHT ? 'flug' : 'zyklus';
      // Eine Zyklus-Retro alter Art zählt auch.
      const done = about(NOTE_TYPE.eraReview, key, span.title).length || (key === 'zyklus' && about('zyklus-retro', 'zyklus', span.title).length);
      out.push({ kind: 'eraReview', date: span.end, title: span.title, parent: span, ok: !done });
    }
    return out;
  }

  const weeksOf = (storm) => about('feuer-review', 'feuersturm', storm.title)
    .map((n) => ({ path: n.path, title: baseName(n.path), week: Number(/\d+/.exec(String(n.frontmatter.woche ?? ''))?.[0] ?? 0) }))
    .filter((w) => w.week >= 1 && w.week <= 12)
    .sort((a, b) => a.week - b.week);

  function collect({ kind, title, parent }, today) {
    const text = bodyOf(parent.path);
    const base = { title, path: parent.path, folder: folderOf(parent.path), today, end: parent.end };
    if (kind === 'stormReview') {
      const holder = holderOf(parent.frontmatter);
      const weeks = weeksOf(parent);
      const direction = plain(sectionText(text, 'Richtung').split(/\n\s*\n/)[0] ?? '').slice(0, 400);
      const updrafts = listItems(sectionText(text, 'Aufwinde')).slice(0, 6).map((t, i) => ({ id: `u${i + 1}`, text: line(plain(t), 120) }));
      const facts = {
        direction: direction || null,
        updrafts: updrafts.map((u) => u.text),
        missingWeeks: Array.from({ length: 12 }, (_, i) => i + 1).filter((n) => !weeks.some((w) => w.week === n)).map((n) => `W${n}`),
      };
      const pick = (body) => ['Feuer-Ziel', 'Fokus', 'Was lief gut?', 'Was hat gebremst?', 'Anpassungen für nächste Woche', 'Fazit'].map((h) => sectionText(body, h)).filter(Boolean).join('\n').slice(0, 1800);
      return {
        ritual: { ...base, table: holder?.path ?? null, cycle: holder && holder.type !== FLIGHT ? baseName(holder.path) : null, label: labelOf(title), facts, updrafts, weeks: weeks.map((w) => w.title) },
        top: [],
        material: {
          storm: text.slice(0, 12_000),
          course: holder ? sectionText(bodyOf(holder.path), 'Kurs').slice(0, 1500) || null : null,
          weeks: weeks.map((w) => ({ week: `W${w.week}`, text: pick(bodyOf(w.path)) })),
          experiments: about('experiment', 'feuersturm', title).slice(0, 8).map((n) => ({ name: baseName(n.path), result: n.frontmatter.ergebnis ?? null, text: bodyOf(n.path).slice(0, 1200) })),
        },
      };
    }
    if (kind === 'ashes') {
      const holder = holderOf(parent.frontmatter);
      const [review] = about(NOTE_TYPE.stormReview, 'feuersturm', title);
      const last = notes(NOTE_TYPE.ashes).filter((n) => !n.path.includes('_archiv')).at(-1);
      const own = folderOf(parent.path);
      return {
        ritual: { ...base, table: holder?.path ?? null, cycle: holder && holder.type !== FLIGHT ? baseName(holder.path) : null, facts: {}, folder: last ? folderOf(last.path) : STORMS.test(baseName(own)) ? `${folderOf(own)}/aschezeiten` : own },
        top: [],
        material: { review: bodyOf(review?.path).slice(0, 12_000) },
      };
    }
    // Ära-Blick: das Jahr des Zyklus oder Flugs, der gerade zu Ende ging.
    const span = parent.type === FLIGHT ? 'flug' : 'zyklus';
    const storms = about('feuersturm', span, title).sort((a, b) => String(day(a.frontmatter.ende)).localeCompare(String(day(b.frontmatter.ende)))).map((n) => {
      const name = baseName(n.path);
      const [review] = about(NOTE_TYPE.stormReview, 'feuersturm', name);
      return { name, path: review?.path ?? null };
    });
    const eraNote = eraOf(parent.frontmatter);
    return {
      ritual: {
        ...base, span, year: parent.end.slice(0, 4), table: eraNote?.path ?? null, era: eraNote ? baseName(eraNote.path) : linked(parent.frontmatter['ära']) || null,
        folder: eraNote ? [folderOf(eraNote.path), 'flüge'].filter(Boolean).join('/') : base.folder,
        facts: { storms: storms.map((s) => s.name) },
      },
      top: [],
      material: {
        [span === 'flug' ? 'flight' : 'cycle']: text.slice(0, 10_000),
        reviews: storms.map((s) => ({ storm: s.name, text: bodyOf(s.path).slice(0, 8000) })),
        between: span === 'zyklus' ? about('zwischenbilanz', 'zyklus', title).map((n) => bodyOf(n.path).slice(0, 4000)) : [],
        ashes: about(NOTE_TYPE.ashes, span, title).map((n) => bodyOf(n.path).slice(0, 3000)),
        era: bodyOf(eraNote?.path).slice(0, 8000),
      },
    };
  }

  return { due, collect };
}

/** Wohin die Notiz verlinkt wird und ob das, was endet, damit abgeschlossen ist. */
const PARENT = {
  stormReview: { type: 'feuersturm', heading: '12-Wochen-Review', closes: 'Feuersturm abgeschlossen' },
  ashes: { type: 'feuersturm', heading: 'Aschezeit danach', closes: null },
  eraReview: { type: CYCLE, heading: 'Reviews & Bilanzen', closes: 'Zyklus abgeschlossen' },
};
const FLIGHT_PARENT = { type: FLIGHT, heading: 'Ära-Blick', closes: 'Flug abgeschlossen' };
export const parentOf = (sheet) => (sheet.kind === 'eraReview' && sheet.ritual.span === 'flug' ? FLIGHT_PARENT : PARENT[sheet.kind]);

export function ritualEntries(sheet, add) {
  const { closes } = parentOf(sheet);
  add('ritualNote', { stormReview: 'Rückblick-Notiz des Feuersturms', ashes: 'Notiz zur Aschezeit', eraReview: 'Notiz zum Ära-Blick' }[sheet.kind]);
  add('ritualLink', `Link in „${sheet.ritual.title}“`);
  if (sheet.ritual.table) add('ritualTable', `Status in „${baseName(sheet.ritual.table)}“`);
  if (closes) add('ritualClose', closes);
}

/** Abschnitt mit neuem Stand in der Tabellenzeile dieses Rituals; `null`: keine passende Zeile. */
export function markRow(section, { kind, ritual }, note) {
  const start = dmy(addDays(ritual.end, 1));
  const mine = (cells) => (kind === 'ashes'
    ? cells.some((c) => c.trim() === start)
    : cells.some((c) => c.includes(`[[${ritual.title}]]`) || (kind === 'stormReview' && (c.trim() === dmy(ritual.end) || c.trim() === ritual.label))));
  const lines = String(section ?? '').split('\n');
  let head = null;
  for (const [i, text] of lines.entries()) {
    const cells = text.trim().startsWith('|') ? text.split(/(?<!\\)\|/) : null;
    if (!cells) head = null;
    else if (!head) head = cells.map((c) => c.trim());
    else if (mine(cells)) {
      const status = head.indexOf('Status');
      if (status === -1) return null;
      if (kind === 'ashes') cells[status] = ` 🌑 läuft → [[${note}]] `;
      if (kind === 'stormReview') cells[status] = ` ✅ abgeschlossen → [[${ritual.title}]] · [[${note}\\|Rückblick]] `;
      if (kind === 'eraReview') {
        cells[status] = ' ✅ Abgeschlossen ';
        const link = head.indexOf('Link') === -1 ? status : head.indexOf('Link');
        if (!cells[link].includes(`[[${note}`)) cells[link] = ` ${[cells[link].trim(), `[[${note}\\|Ära-Blick]]`].filter(Boolean).join(' · ')} `;
      }
      lines[i] = cells.join('|');
      return lines.join('\n');
    }
  }
  return null;
}

/** Link auf die neue Notiz; ein vorhandener bleibt, nur sein „wird … erstellt“ fällt weg. */
export function linkLine(before, link) {
  if (!before?.includes(link)) return [before ?? '', `- ${link}`].filter(Boolean).join('\n');
  return before.split('\n').map((l) => (l.includes(link) ? l.replace(/ — \*wird [^*]*\*$/, '') : l)).join('\n');
}

const nameOf = ({ kind, ritual }) => ({
  stormReview: `Feuersturm-Review ${ritual.title}`,
  ashes: `Aschezeit ${addDays(ritual.end, 1).slice(0, 7)}`,
  eraReview: `Ära-Blick ${ritual.year}`,
})[kind];

function folderFor({ kind, ritual }) {
  if (kind !== 'stormReview') return ritual.folder;
  const parts = ritual.folder.split('/');
  return STORMS.test(parts.at(-1)) ? [...parts.slice(0, -1), 'reviews'].join('/') : ritual.folder;
}

/** Fragen des Ära-Blicks, so stehen sie auch in der Notiz. */
export const ERA_QUESTIONS = {
  real: 'Was ist wahr geworden oder näher gerückt?',
  notMore: 'Was will ich nicht mehr, oder nicht mehr so?',
  reachable: 'Was ist unter heutigen Umständen erreichbar?',
  course: 'Welchen Kurs nimmt der nächste Flug?',
};

export function ritualNote(sheet) {
  const { kind, ritual, blocks, answers } = sheet;
  if (!RITUAL_KINDS.includes(kind)) throw new Error('Diesen Bogen gibt es nicht mehr; die Notiz bitte in Obsidian schreiben');
  const { title, facts, today, era, weeks = [] } = ritual;
  const block = (use) => blocks.find((b) => b.use === use && answers[b.id]);
  const text = (use) => {
    const b = block(use);
    return b ? answerText(b, answers[b.id], plain).trim().replace(/^(#{1,6}\s)/gm, '\\$1') : '';
  };
  const section = (heading, body, level = '##') => (body ? ['', `${level} ${heading}`, '', body] : []);
  const notes = blocks.filter((b) => b.use === 'note' && answers[b.id]).map((b) => `- ${plain(b.question)} ${answerText(b, answers[b.id], plain).replace(/\s*\n\s*/g, ' ')}`).join('\n');
  const type = NOTE_TYPE[kind];
  const name = nameOf(sheet);
  const link = (t) => `[[${t}]]`;
  const head = (fields, heading, quote) => ['---', `type: ${type}`, `date: ${today}`, 'tags:', '  - phönix-progression', `  - ${type}`, ...fields.filter(Boolean), '---', '', `# ${heading}`, '', ...quote.filter(Boolean).map((q) => `> ${q}`)];
  let lines;
  if (kind === 'stormReview') {
    const carried = block('updrafts');
    const updrafts = carried ? carried.options.map((o) => `- [${answers[carried.id].options.includes(o.id) ? 'x' : ' '}] ${plain(o.text)}`).join('\n') : '';
    lines = [
      ...head([`feuersturm: "${link(title)}"`], `Feuersturm-Rückblick: ${title}`, [`Datum: **${dmy(today)}**`, `Feuersturm: ${link(title)}`]),
      ...section('Richtung', facts.direction ? plain(facts.direction) : ''),
      ...section('Wohin die Richtung geführt hat', text('led')),
      ...section('Aufwinde, die getragen haben', updrafts),
      ...section('Was ist anders?', text('different')), ...section('Was habe ich gelernt?', text('learned')),
      ...section('Stimmt der Kurs noch?', text('course')), ...section('Was kommt als Nächstes?', text('next')),
      ...section('Notizen', notes), ...section('Verlinkte Feuer-Reviews', weeks.map((w) => `- ${link(w)}`).join('\n')),
    ];
  } else if (kind === 'ashes') {
    const energy = block('energy') && answers[block('energy').id].number;
    lines = [
      ...head(['status: aktiv', `feuersturm: "${link(title)}"`, ritual.cycle && `zyklus: "${link(ritual.cycle)}"`, energy && `energie_start: ${energy}`], name, [`Start: **${dmy(today)}**`, `Nach: ${link(title)}`]),
      ...section('Energie-Check (Start)', energy ? `- Aufladung: **${energy}/10**` : ''),
      ...(text('moment') || text('learned') ? ['', '## Rückblick'] : []),
      ...section('Wichtigster Moment', text('moment'), '###'), ...section('Über mich gelernt', text('learned'), '###'),
      ...section('Mitnehmen in die nächste Phase', text('keep')), ...section('Loslassen mit dem Feuersturm', text('letGo')),
      ...section('Erholung diese Woche', text('recovery')), ...section('Bewusst nicht', text('avoid')), ...section('Ausblick (leise)', text('outlook')),
      '', '## Notizen während der Woche',
    ];
  } else {
    const span = ritual.span === 'flug' ? 'flug' : 'zyklus';
    lines = [
      ...head([`jahr: ${ritual.year}`, `${span}: "${link(title)}"`, era && `ära: "${link(era)}"`], `Ära-Blick ${ritual.year}`, [`Datum: **${dmy(today)}**`, `${span === 'flug' ? 'Flug' : 'Zyklus'}: ${link(title)}`, era && `Ära: ${link(era)}`]),
      ...section('Feuerstürme', facts.storms.map((s) => `- ${link(s)}`).join('\n')),
      ...Object.entries(ERA_QUESTIONS).flatMap(([use, question]) => section(question, text(use))),
      ...section('Notizen', notes),
    ];
  }
  return { path: `${folderFor(sheet)}/${name}.md`, content: `${lines.join('\n')}\n` };
}
