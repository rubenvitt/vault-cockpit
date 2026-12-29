import { addDays } from '../cockpit/week.js';
import { baseName, cell, dayLabel, zeitraumStart } from '../cockpit/feuer.js';
import { answerText, extraItems, line, LIST_USES, plain, remarkLines, takesItems } from './blocks.js';
import { sectionText } from './collect.js';

/**
 * Große Rituale: Feuersturm-Rückblick, Aschezeit und Ära-Blick, dazu die Planung von Feuersturm
 * und Flug. Derselbe Weg wie bei Tag und
 * Woche. Ein Bogen liegt unter dem letzten Tag des Feuersturms, Zyklus oder Flugs, um den es geht.
 * Seit 2027 hat ein Feuersturm eine Richtung statt drei Zielen, und der Ära-Blick zum Jahreswechsel
 * ersetzt die Zyklus-Retro. Ältere Notizen bleiben lesbar; Bögen der Art `cycleRetro` bietet
 * Laterne nicht mehr an.
 *
 * shortcut: Archivieren, das MOC, offene Aufgaben in Zunder und die Ideen-Inventur bleiben bei den
 * Skills; hierher holen, wenn das am Telefon wirklich fehlt.
 */
export const RITUAL_KINDS = ['stormReview', 'ashes', 'eraReview', 'stormPlan', 'flightPlan'];
/** Planungen werden nicht ausgewertet; was zählt, schreibt Ruben selbst. */
export const PLAN_KINDS = ['stormPlan', 'flightPlan'];
const NOTE_TYPE = { stormReview: 'feuersturm-review', ashes: 'aschezeit', eraReview: 'ära-blick', stormPlan: 'feuersturm', flightPlan: 'flug' };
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
const STORM_DAYS = 12 * 7;
const weekday = (iso) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
/** Erster Montag ab diesem Tag. */
const mondayFrom = (iso) => addDays(iso, (7 - weekday(iso)) % 7);
/** Quartal, in dem der größte Teil der zwölf Wochen liegt: `2027-Q1`. */
export const quarterOf = (start) => {
  const mid = addDays(start, 41);
  return `${mid.slice(0, 4)}-Q${Math.floor((Number(mid.slice(5, 7)) - 1) / 3) + 1}`;
};
const archived = (n) => n.path.includes('_archiv');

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
    const pick = (type, name) => {
      const n = name && notes(type).find((x) => baseName(x.path) === name);
      return n ? { ...n, type } : null;
    };
    return pick(FLIGHT, linked(fm.flug)) ?? pick(CYCLE, linked(fm.zyklus));
  };
  const eraOf = (fm) => {
    const name = linked(fm['ära']);
    return (name && ERAS.flatMap(notes).find((n) => baseName(n.path) === name)) || null;
  };

  /** Rituale, deren Zeit gekommen ist. `ok`: Es gibt noch keine Notiz dazu. */
  function due(today) {
    const out = [];
    const storm = ended('feuersturm').find((s) => addDays(s.end, -2) <= today);
    const reviewed = storm ? about(NOTE_TYPE.stormReview, 'feuersturm', storm.title).length > 0 : true;
    if (storm) {
      if (inside('stormReview', storm.end, today, addDays(storm.end, -2))) out.push({ kind: 'stormReview', date: storm.end, title: storm.title, parent: storm, ok: !reviewed });
      if (reviewed && inside('ashes', storm.end, today, addDays(storm.end, 1))) out.push({ kind: 'ashes', date: storm.end, title: storm.title, parent: storm, ok: !about(NOTE_TYPE.ashes, 'feuersturm', storm.title).length });
    }
    // Der Ära-Blick geht schon zwei Wochen vor dem Ende des Zyklus oder Flugs, sobald kein Feuersturm
    // mehr läuft und der letzte seinen Rückblick hat: Er ist die größte Ebene und kommt vor Flug- und
    // Sturmplanung.
    const early = reviewed && !storms().some((s) => s.start <= today && today <= s.end);
    const from = (c) => (early ? addDays(c.end, -14) : addDays(c.end, 1));
    const span = [...ended(CYCLE), ...ended(FLIGHT)].sort((a, b) => b.end.localeCompare(a.end)).find((c) => from(c) <= today);
    if (span && inside('eraReview', span.end, today, from(span))) {
      const key = span.type === FLIGHT ? 'flug' : 'zyklus';
      // Eine Zyklus-Retro alter Art zählt auch.
      const done = about(NOTE_TYPE.eraReview, key, span.title).length || (key === 'zyklus' && about('zyklus-retro', 'zyklus', span.title).length);
      out.push({ kind: 'eraReview', date: span.end, title: span.title, parent: span, ok: !done });
    }
    const plan = stormPlanDue(today);
    if (plan) out.push(plan);
    const flight = flightPlanDue(today);
    if (flight) out.push(flight);
    return out;
  }

  /** Feuerstürme mit Beginn und Ende, auch ohne `ende` im Frontmatter. */
  const storms = () => notes('feuersturm').map((n) => {
    const start = day(n.frontmatter.start) ?? zeitraumStart(n.frontmatter.zeitraum);
    return { path: n.path, title: baseName(n.path), start, end: day(n.frontmatter.ende) ?? (start && addDays(start, STORM_DAYS - 1)), frontmatter: n.frontmatter };
  }).filter((n) => n.start && n.end);

  /**
   * Sturmplanung: Für den nächsten Montag läuft kein Feuersturm und es ist keiner geplant. Erst, wenn
   * der letzte Feuersturm seinen Rückblick hat (oder dessen Zeit vorbei ist): Rückblick und Planung
   * sind getrennte Termine. Ist der neue angelegt, bleibt der Bogen bis zu seinem Beginn stehen.
   */
  function stormPlanDue(today) {
    const nextMonday = mondayFrom(addDays(today, 1));
    const all = storms();
    // Ohne Phönix im Vault keine Planung.
    if (!all.length && !notes(FLIGHT).length && !activeEra()) return null;
    const prev = all.filter((s) => s.end < nextMonday).sort((a, b) => b.end.localeCompare(a.end))[0] ?? null;
    const after = all.filter((s) => !prev || s.start > prev.end).sort((a, b) => a.start.localeCompare(b.start))[0];
    const date = prev?.end ?? `${today.slice(0, 7)}-01`;
    if (after) return prev && today <= after.start ? { kind: 'stormPlan', date, title: after.title, parent: prev, ok: false } : null;
    // Rückblick und Planung an getrennten Tagen: frühestens am Tag nach dem Rückblick.
    const reviews = prev ? about(NOTE_TYPE.stormReview, 'feuersturm', prev.title) : [];
    if (prev && today <= addDays(prev.end, DAYS.stormReview) && !reviews.some((n) => (day(n.frontmatter.date) ?? '') < today)) return null;
    const rhythm = mondayFrom([prev ? addDays(prev.end, 8) : nextMonday, nextMonday].sort().at(-1));
    // Der erste Feuersturm eines Flugs beginnt mit dem Flug (erster Montag ab dessen Start), sonst am
    // Montag nach der Aschezeit.
    const flight = flightOf(quarterOf(rhythm).slice(0, 4));
    const begins = flight ? day(flight.frontmatter.start) : null;
    const first = begins && begins > rhythm ? mondayFrom(begins) : rhythm;
    // Große Ebenen zuerst: Ohne Flug für das Jahr des Feuersturms (Ära-Blick und Flugplanung stehen
    // noch aus) gibt es keine Sturmplanung, wie es ohne Feuersturm keine Wochenplanung gibt.
    if (!flight) return null;
    return { kind: 'stormPlan', date, title: `Feuersturm ${quarterOf(first)}`, parent: prev, ok: true, first };
  }

  const flightOf = (year) => notes(FLIGHT).find((n) => baseName(n.path) === `Flug ${year}` || day(n.frontmatter.start)?.slice(0, 4) === String(year)) ?? null;
  const activeEra = () => ERAS.flatMap(notes).find((n) => !archived(n)) ?? null;

  /**
   * Flugplanung zum Jahreswechsel, ab Dezember bis Ende Januar, solange das Jahr keinen Flug hat.
   * Endet zum Jahreswechsel ein Zyklus oder Flug, kommt erst sein Ära-Blick.
   */
  function flightPlanDue(today) {
    const month = Number(today.slice(5, 7));
    if (month !== 12 && month !== 1) return null;
    const year = Number(today.slice(0, 4)) + (month === 12 ? 1 : 0);
    const date = `${year}-01-01`;
    const exists = flightOf(year);
    if (exists) return { kind: 'flightPlan', date, title: `Flug ${year}`, parent: null, ok: false };
    const turn = [...ended(CYCLE), ...ended(FLIGHT)].filter((c) => `${year - 1}-12-01` <= c.end && c.end <= `${year}-01-31`);
    const open = turn.some((c) => {
      const key = c.type === FLIGHT ? 'flug' : 'zyklus';
      return !about(NOTE_TYPE.eraReview, key, c.title).length && !(key === 'zyklus' && about('zyklus-retro', 'zyklus', c.title).length);
    });
    return open ? null : { kind: 'flightPlan', date, title: `Flug ${year}`, parent: null, ok: true, year };
  }

  const weeksOf = (storm) => about('feuer-review', 'feuersturm', storm.title)
    .map((n) => ({ path: n.path, title: baseName(n.path), week: Number(/\d+/.exec(String(n.frontmatter.woche ?? ''))?.[0] ?? 0) }))
    .filter((w) => w.week >= 1 && w.week <= 12)
    .sort((a, b) => a.week - b.week);

  function collectStormPlan({ title, parent, first }, today) {
    const start = first ?? mondayFrom(addDays(today, 1));
    // Der Beginn folgt aus dem Rhythmus (Montag nach der Aschezeit); gefragt wird danach nicht.
    const starts = [{ id: start, text: `ab ${dayLabel(start)}${start.slice(0, 4)}`, hint: `bis ${dayLabel(addDays(start, STORM_DAYS - 1))}${addDays(start, STORM_DAYS - 1).slice(0, 4)}` }];
    const flight = flightOf(quarterOf(start).slice(0, 4));
    const eraNote = (flight && eraOf(flight.frontmatter)) || activeEra();
    const flightText = bodyOf(flight?.path);
    const [review] = parent ? about(NOTE_TYPE.stormReview, 'feuersturm', parent.title) : [];
    // Neben dem laufenden Sammelordner, sonst neben der Ära; im Archiv legt Laterne nichts an.
    const own = parent && !parent.path.includes('_archiv') && STORMS.test(baseName(folderOf(parent.path))) ? folderOf(parent.path) : null;
    const folder = own ?? [eraNote ? folderOf(eraNote.path) : parent ? folderOf(folderOf(parent.path)) : '', 'feuerstürme'].filter(Boolean).join('/');
    return {
      ritual: {
        title, today, end: parent?.end ?? null, folder, starts, table: flight?.path ?? null,
        flight: flight ? baseName(flight.path) : null, era: eraNote ? baseName(eraNote.path) : null, facts: { start, end: addDays(start, STORM_DAYS - 1) },
      },
      top: [],
      material: {
        flight: flight ? { name: baseName(flight.path), course: sectionText(flightText, 'Kurs').slice(0, 1500), themes: sectionText(flightText, 'Themen je Sturm').slice(0, 2000) } : null,
        era: bodyOf(eraNote?.path).slice(0, 5000),
        lastReview: bodyOf(review?.path).slice(0, 8000),
      },
    };
  }

  function collectFlightPlan({ title, date }, today) {
    const year = date.slice(0, 4);
    const eraNote = activeEra();
    const [eraReview] = notes(NOTE_TYPE.eraReview).filter((n) => String(n.frontmatter.jahr ?? '') === String(Number(year) - 1));
    const before = [...ended(FLIGHT), ...ended(CYCLE)].filter((c) => c.end < date).sort((a, b) => b.end.localeCompare(a.end))[0];
    const folder = eraNote ? [folderOf(eraNote.path), 'flüge'].filter(Boolean).join('/') : before ? folderOf(before.path) : 'flüge';
    return {
      ritual: { title, today, end: null, year, folder, table: eraNote?.path ?? null, era: eraNote ? baseName(eraNote.path) : null, facts: { year } },
      top: [],
      material: {
        era: bodyOf(eraNote?.path).slice(0, 8000),
        eraReview: bodyOf(eraReview?.path).slice(0, 8000),
        lastYear: bodyOf(before?.path).slice(0, 5000),
      },
    };
  }

  function collect(target, today) {
    if (target.kind === 'stormPlan') return collectStormPlan(target, today);
    if (target.kind === 'flightPlan') return collectFlightPlan(target, today);
    const { kind, title, parent } = target;
    const text = bodyOf(parent.path);
    const base = { title, path: parent.path, folder: folderOf(parent.path), today, end: parent.end };
    if (kind === 'stormReview') {
      const holder = holderOf(parent.frontmatter);
      const weeks = weeksOf(parent);
      const direction = plain(sectionText(text, 'Richtung').split(/\n\s*\n/)[0] ?? '').slice(0, 400);
      const updrafts = listItems(sectionText(text, 'Aufwinde')).slice(0, 6).map((t, i) => ({ id: `u${i + 1}`, text: line(plain(t), 500) }));
      const facts = {
        direction: direction || null,
        updrafts: updrafts.map((u) => u.text),
        missingWeeks: Array.from({ length: 12 }, (_, i) => i + 1).filter((n) => !weeks.some((w) => w.week === n)).map((n) => `W${n}`),
      };
      const pick = (body) => ['Feuer-Ziel', 'Fokus', 'Was ist jetzt anders?', 'Weiter, ändern oder lassen?', 'Welcher Lebensbereich kommt zu kurz?', 'Was lief gut?', 'Was hat gebremst?', 'Anpassungen für nächste Woche', 'Fazit'].map((h) => sectionText(body, h)).filter(Boolean).join('\n').slice(0, 1800);
      return {
        ritual: { ...base, table: holder?.path ?? null, cycle: holder?.type === CYCLE ? baseName(holder.path) : null, label: labelOf(title), facts, updrafts, weeks: weeks.map((w) => w.title) },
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
        // Nur der Zyklus führt die Aschezeit als eigene Zeile.
        ritual: { ...base, table: holder?.type === CYCLE ? holder.path : null, cycle: holder?.type === CYCLE ? baseName(holder.path) : null, facts: {}, folder: last ? folderOf(last.path) : STORMS.test(baseName(own)) ? `${folderOf(own)}/aschezeiten` : own },
        top: [],
        material: {
          review: bodyOf(review?.path).slice(0, 12_000),
          // Wie sich die Wochen angefühlt haben, nicht was geschafft wurde.
          weeks: weeksOf(parent).map((w) => ({ week: `W${w.week}`, text: ['Was ist jetzt anders?', 'Welcher Lebensbereich kommt zu kurz?', 'Was lief gut?', 'Was hat gebremst?', 'Fazit'].map((h) => sectionText(bodyOf(w.path), h)).filter(Boolean).join('\n').slice(0, 800) })).filter((w) => w.text),
        },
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
const PLANNED = { heading: null, closes: null };
export const parentOf = (sheet) => (PLAN_KINDS.includes(sheet.kind) ? PLANNED : sheet.kind === 'eraReview' && sheet.ritual.span === 'flug' ? FLIGHT_PARENT : PARENT[sheet.kind]);

export function ritualEntries(sheet, add) {
  const { heading, closes } = parentOf(sheet);
  const planned = sheet.kind === 'stormPlan' ? stormOf(sheet).title : sheet.ritual.title;
  add('ritualNote', { stormReview: 'Rückblick-Notiz des Feuersturms', ashes: 'Notiz zur Aschezeit', eraReview: 'Notiz zum Ära-Blick', stormPlan: `Neue Notiz „${planned}“`, flightPlan: `Neue Notiz „${planned}“` }[sheet.kind]);
  if (heading) add('ritualLink', `Link in „${sheet.ritual.title}“`);
  if (sheet.ritual.table) add('ritualTable', `${sheet.kind === 'flightPlan' ? 'Kurs' : 'Status'} in „${baseName(sheet.ritual.table)}“`);
  if (sheet.kind === 'eraReview' && sheet.ritual.table) add('ritualYear', `Jahresbilanz in „${baseName(sheet.ritual.table)}“`);
  const task = firstTaskOf(sheet);
  if (task) add('ritualTask', `Erster Zug als Aufgabe: ${task.name}`, task);
  if (closes) add('ritualClose', closes);
}

/**
 * Der erste Zug als Aufgabe für Zunder, wenn Ruben es angehakt hat (VCP-170): Titel aus der Antwort,
 * fällig zum Beginn des Feuersturms.
 */
export function firstTaskOf(sheet) {
  if (sheet.kind !== 'stormPlan') return null;
  const { blocks, answers } = sheet;
  const ticked = blocks.find((b) => b.use === 'firstTask' && answers[b.id]?.options?.includes('task'));
  const move = blocks.find((b) => b.use === 'firstMove' && answers[b.id]);
  const name = move ? line(answerText(move, answers[move.id]), 500) : '';
  return ticked && name ? { name, due: stormOf(sheet).start } : null;
}

/** Beginn, Ende und Name des geplanten Feuersturms aus der Antwort; ohne Antwort der erste Vorschlag. */
export function stormOf({ blocks, answers, ritual }) {
  const b = blocks.find((x) => x.use === 'start');
  const chosen = b && answers[b.id]?.option;
  const start = chosen && b.options.some((o) => o.id === chosen) ? chosen : b?.options[0]?.id ?? ritual.starts[0].id;
  const label = quarterOf(start);
  return { start, end: addDays(start, STORM_DAYS - 1), label, title: `Feuersturm ${label}` };
}

/** Abschnitt mit neuem Stand in der Tabellenzeile dieses Rituals; `null`: keine passende Zeile. */
export function markRow(section, sheet, note) {
  const { kind, ritual } = sheet;
  if (kind === 'flightPlan') return markCourse(section, sheet, note);
  if (kind === 'stormPlan') return markPlanned(section, sheet, note);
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

/** Zeilen einer Tabelle mit Kopf; `change` ändert die Zellen der passenden Zeile oder gibt false. */
function editRow(section, change) {
  const lines = String(section ?? '').split('\n');
  let head = null;
  for (const [i, text] of lines.entries()) {
    const cells = text.trim().startsWith('|') ? text.split(/(?<!\\)\|/) : null;
    if (!cells) head = null;
    else if (!head) head = cells.map((c) => c.trim());
    else if (change(cells, head)) {
      lines[i] = cells.join('|');
      return lines.join('\n');
    }
  }
  return null;
}

/** Zeile des Feuersturms in „Themen je Sturm“ des Flugs: jetzt geplant. */
const markPlanned = (section, sheet, note) => {
  const { label } = stormOf(sheet);
  return editRow(section, (cells, head) => {
    const status = head.indexOf('Status');
    if (status === -1 || !cells.some((c) => c.trim() === label || c.includes(`[[${note}]]`))) return false;
    cells[status] = ` 🔥 geplant → [[${note}]] `;
    return true;
  });
};

/** Zeile des Jahres in der Flüge-Tabelle der Ära: Kurs und Link. */
const markCourse = (section, { ritual, blocks, answers }, note) => editRow(section, (cells, head) => {
  const [flight, course, link] = ['Flug', 'Kurs', 'Link'].map((h) => head.indexOf(h));
  if (flight === -1 || course === -1 || cells[flight]?.trim() !== String(ritual.year)) return false;
  const b = blocks.find((x) => x.use === 'course' && answers[x.id]);
  if (b) cells[course] = ` ${cell(answerText(b, answers[b.id], plain))} `;
  const at = link === -1 ? course : link;
  if (link !== -1 && !cells[at].includes(`[[${note}]]`)) cells[at] = ` ${[cells[at].trim(), `[[${note}]]`].filter(Boolean).join(' · ')} `;
  return true;
});

/** Link auf die neue Notiz; ein vorhandener bleibt, nur sein „wird … erstellt“ fällt weg. */
export function linkLine(before, link) {
  if (!before?.includes(link)) return [before ?? '', `- ${link}`].filter(Boolean).join('\n');
  return before.split('\n').map((l) => (l.includes(link) ? l.replace(/ — \*wird [^*]*\*$/, '') : l)).join('\n');
}

const nameOf = (sheet) => {
  const { kind, ritual } = sheet;
  if (kind === 'stormPlan') return stormOf(sheet).title;
  if (kind === 'flightPlan') return `Flug ${ritual.year}`;
  if (kind === 'ashes') return `Aschezeit ${addDays(ritual.end, 1).slice(0, 7)}`;
  return kind === 'eraReview' ? `Ära-Blick ${ritual.year}` : `Feuersturm-Review ${ritual.title}`;
};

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

/** Abschnitt der Ära-Notiz, in dem jedes Jahr seine Bilanz bekommt. */
export const YEAR_HEADING = 'Jährliche Zwischenbilanz';
const ERA_SHORT = { real: 'Wahr geworden', notMore: 'Nicht mehr', reachable: 'Erreichbar', course: 'Kurs' };

/**
 * „Jährliche Zwischenbilanz“ mit der Kurzfassung des Ära-Blicks unter „### Jahr N (JJJJ)“.
 * Platzhalter wie „> Wird beim Ära-Blick … ausgefüllt.“ fallen weg, Eigenes bleibt stehen;
 * fehlt das Jahr, kommt es ans Ende. Steht der Link schon da, bleibt alles, wie es ist.
 */
export function yearBalance(section, { ritual, blocks, answers }, note) {
  const lines = String(section ?? '').split('\n');
  const year = String(ritual.year);
  const isHead = (l) => /^#{1,3}\s/.test(l);
  let at = lines.findIndex((l) => /^###\s/.test(l) && new RegExp(`(^|\\D)${year}(\\D|$)`).test(l));
  if (at === -1) {
    lines.push('', `### ${year}`);
    at = lines.length - 1;
  }
  const next = lines.findIndex((l, i) => i > at && isHead(l));
  const end = next === -1 ? lines.length : next;
  const body = lines.slice(at + 1, end);
  if (body.some((l) => l.includes(`[[${note}`))) return String(section ?? '').trim();
  const kept = body.filter((l) => !/^>.*(ausgefüllt|ausfüllen)/i.test(l.trim())).join('\n').trim();
  const answer = (use) => {
    const b = blocks.find((x) => x.use === use && answers[x.id]);
    return b ? answerText(b, answers[b.id], plain).trim().replace(/\s*\n\s*/g, ' ') : '';
  };
  const summary = [
    `> Aus dem [[${note}|Ära-Blick]] vom ${dmy(ritual.today)}.`,
    '',
    ...Object.keys(ERA_QUESTIONS).filter(answer).map((use) => `- **${ERA_SHORT[use]}:** ${answer(use)}`),
  ];
  const filled = [...(kept ? [kept, ''] : []), ...summary].join('\n').trim();
  return [...lines.slice(0, at + 1), '', filled, ...(end < lines.length ? ['', ...lines.slice(end)] : [])].join('\n').trim();
}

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
  const notes = [...blocks.filter((b) => ['note', 'load'].includes(b.use) && answers[b.id]).map((b) => `- ${plain(b.question)} ${answerText(b, answers[b.id], plain).replace(/\s*\n\s*/g, ' ')}`), ...remarkLines(sheet, LIST_USES)].join('\n');
  const type = NOTE_TYPE[kind];
  const name = nameOf(sheet);
  const link = (t) => `[[${t}]]`;
  const head = (fields, heading, quote) => ['---', `type: ${type}`, `date: ${today}`, 'tags:', '  - phönix-progression', `  - ${type}`, ...fields.filter(Boolean), '---', '', `# ${heading}`, '', ...quote.filter(Boolean).map((q) => `> ${q}`)];
  /** Ein Absatz: der eigene Satz oder die gewählte Option. */
  const sentence = (use) => text(use).replace(/\s*\n\s*/g, ' ');
  /** Eine Zeile je Punkt; eigene Aufzählungszeichen fallen weg. */
  const items = (use) => {
    // Weitere Punkte (checks) zählen auch, wenn keiner der Kandidaten angehakt ist.
    const b = block(use) ?? blocks.find((x) => x.use === use && takesItems(x) && sheet.remarks?.[x.id]);
    if (!b) return '';
    const v = answers[b.id];
    const list = !v ? [] : v.options ? v.options.map((id) => plain(b.options.find((o) => o.id === id)?.text ?? '')) : text(use).split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim());
    const extra = takesItems(b) ? extraItems(sheet.remarks?.[b.id]).map((l) => l.replace(/^(#{1,6}\s)/, '\\$1')) : [];
    return [...list, ...extra].filter(Boolean).map((l) => `- ${l}`).join('\n');
  };
  /** Planungen: jeder Abschnitt steht da, auch leer, damit Laterne und Obsidian ihn finden. */
  const always = (heading, body) => ['', `## ${heading}`, ...(body ? ['', body] : [])];
  let lines;
  if (kind === 'stormPlan') {
    const { start, end, label } = stormOf(sheet);
    const flight = ritual.flight;
    lines = [
      '---', 'type: feuersturm', 'status: aktiv', `zeitraum: "${dmy(start)} – ${dmy(end)}"`, `start: ${start}`, `ende: ${end}`,
      ...(flight ? [`flug: "${link(flight)}"`] : []), ...(era ? [`ära: "${link(era)}"`] : []),
      'tags:', '  - phönix-progression', '  - feuersturm', '---', '',
      `# Feuersturm: ${label}`, '',
      `> Zeitraum: **${dmy(start)} – ${dmy(end)}** (12 Wochen)`, ...(flight ? [`> Flug: ${link(flight)}`] : []), ...(era ? [`> Ära: ${link(era)}`] : []), `> In Laterne geplant am ${dmy(today)}.`,
      ...always('Richtung', sentence('direction')), ...always('Woran man es sieht', text('evidence')), ...always('Aufwinde', items('updrafts')),
      ...always('Reisewochen', items('travel')), ...always('Außerdem', items('also')), ...always('Bewusst später', items('later')),
      ...always('Erster Zug', sentence('firstMove')),
      ...section('Notizen', notes), ...always('12-Wochen-Review'), ...always('Aschezeit danach'),
    ];
    return { path: `${ritual.folder}/${nameOf(sheet)}.md`, content: `${lines.join('\n').replace(/\n+$/, '')}\n` };
  }
  if (kind === 'flightPlan') {
    const { year } = ritual;
    const themes = ['q1', 'q2', 'q3', 'q4'].map((use, i) => `| ${year}-Q${i + 1} | ${cell(sentence(use)) || '–'} | ${i ? 'Vermutung' : 'festgelegt'} |`);
    lines = [
      '---', 'type: flug', 'status: aktiv', `zeitraum: "${year}"`, `start: ${year}-01-01`, `ende: ${year}-12-31`, ...(era ? [`ära: "${link(era)}"`] : []),
      'tags:', '  - phönix-progression', '  - flug', '---', '',
      `# Flug ${year}`, '',
      `> Zeitraum: **01.01.${year} – 31.12.${year}** (4 Feuerstürme)`, ...(era ? [`> Ära: ${link(era)}`] : []), `> In Laterne geplant am ${dmy(today)}.`,
      ...always('Kurs', sentence('course')),
      '', '## Themen je Sturm', '', '> Nur der erste Sturm ist festgelegt, die anderen sind Vermutungen.', '', '| Sturm | Thema | Status |', '|-------|-------|--------|', ...themes,
      ...always('Feste Termine', items('dates')), ...always('Was draußen bleibt', items('outside')),
      ...section('Notizen', notes), ...always('Ära-Blick'),
    ];
    return { path: `${ritual.folder}/${nameOf(sheet)}.md`, content: `${lines.join('\n').replace(/\n+$/, '')}\n` };
  }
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
      ...section('Notizen', notes),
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
