import { addDays, describeWeek, localDate, weekId, weekOf } from '../cockpit/week.js';
import { baseName, cell, dayLabel, findFeuer, findFeuersturm } from '../cockpit/feuer.js';
import { answerText, DECISIONS, extraItems, line, LIST_USES, plain, remarkLines, RESULTS, takesItems } from './blocks.js';
import { dayStart, sectionText, slim } from './collect.js';

/**
 * Wochenbögen: Rückblick auf die alte und Planung der neuen Woche. Derselbe Weg wie beim Tag
 * (sammeln, Bausteine, eintragen, auswerten), aber mit Feuer-Notiz, Review-Notiz und Feuersturm
 * statt der Tagesnotiz. Ein Bogen liegt unter dem Montag seiner Woche.
 */

export const WEEK_KINDS = ['weekPlan', 'weekReview'];
const REVIEW_TYPE = 'feuer-review';
/** Nur noch für Bögen von vor 2027, die nach dem alten Muster gefragt haben. */
const GOAL_STATUS = { reached: ['erreicht', '✅'], partly: ['teilweise', '⚠️'], missed: ['verfehlt', '❌'] };
const DECISION = { keep: ['weiter', '▶️'], change: ['ändern', '🔄'], drop: ['lassen', '⏹️'] };
/** Abschnitte eines Wochen-Reviews, die die nächste Planung mitbekommt; die alten werden weiter gelesen. */
export const REVIEW_CARRY = ['Weiter, ändern oder lassen?', 'Welcher Lebensbereich kommt zu kurz?', 'Bewusst später', 'Anpassungen für nächste Woche', 'Carry-over → nächste Woche', 'Fazit'];
const WEIGHT = { brand: 0, glut: 1 };

const dow = (date) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
export const mondayOf = (date) => addDays(date, -dow(date));

/**
 * Ab diesem Wochentag (0 = Montag … 6 = Sonntag) zählt schon die nächste Woche: Rückblick und Planung
 * kommen am Wochenende vor dem Start und werden dann auch von selbst vorbereitet. 5 wäre ab Samstag;
 * dann auch `openingDay` in der App (SheetStore.swift) einen Tag früher beginnen lassen.
 */
export const AHEAD_FROM = 6;

/** Welche Woche an diesem Tag geplant und welche abgeschlossen wird; ab `AHEAD_FROM` schon die nächste. */
export function weekTargets(date) {
  const plan = dow(date) >= AHEAD_FROM ? mondayOf(addDays(date, 7)) : mondayOf(date);
  return { weekPlan: plan, weekReview: addDays(plan, -7) };
}

const bodyOf = (row) => String(row?.content ?? '').replace(/^---\n[\s\S]*?\n---\n/, '');

export function createWeekCollector({ index, collector, settings, zunder, now = () => new Date() }) {
  const tz = () => settings.get().tz;
  const weekAt = (monday) => describeWeek(weekOf(dayStart(monday, tz()), tz()), tz());
  const fireOf = (monday) => weekId(weekOf(dayStart(monday, tz()), tz()));
  const visible = (path) => {
    const row = path ? index.getNote(path) : null;
    return row && !row.sensitivity ? row : null;
  };
  const reviewPath = (storm) => `${storm.reviewFolder}/Feuer-Review W${storm.number} - ${storm.label}.md`;

  /** Was sich für diese Woche gerade tun lässt, und warum nicht. */
  function possible(kind, monday) {
    const feuer = findFeuer(index, weekAt(monday));
    if (kind === 'weekPlan') {
      if (feuer) return { ok: false, hint: null };
      return findFeuersturm(index, monday) ? { ok: true, hint: null } : { ok: false, hint: 'Für diese Woche läuft kein Feuersturm. Erst wenn seine Notiz im Vault steht, lässt sich hier die Woche planen.' };
    }
    const storm = findFeuersturm(index, monday, { closed: true });
    return { ok: Boolean(feuer && storm && !index.getNote(reviewPath(storm))), hint: null };
  }

  /** Alles für den Bogen einer Woche. */
  async function collect(kind, monday) {
    const week = weekAt(monday);
    const sunday = week.sunday;
    const fire = fireOf(monday);
    const sources = {};
    const z = zunder();
    const isPlan = kind === 'weekPlan';
    const storm = findFeuersturm(index, monday, { closed: !isPlan });
    const [raw, marked, events] = await Promise.all([
      collector.read(sources, 'zunder', () => {
        if (!z) throw new Error('Zunder ist nicht eingerichtet');
        return collector.rawTasks(z, monday);
      }, []),
      collector.read(sources, 'feuer', () => z.filterTasks(isPlan ? { phoenix_role: 'feuer_schritt', include_closed: true, limit: 100, order_by: 'created', reverse: true } : { phoenix_fire: fire, include_closed: true, limit: 200 }), []),
      collector.read(sources, 'calendar', () => collector.events(monday, isPlan ? 14 : 7), []),
    ]);
    const open = raw.filter((t) => !['done', 'dropped'].includes(t.status));
    const base = {
      day: { date: monday, week: week.id, goal: null, feuer: null, events: events.filter((e) => e.date <= sunday), upcoming: events.filter((e) => e.date > sunday), sources },
      week: { monday, sunday, fire, storm },
    };
    if (isPlan) {
      const rank = (t) => WEIGHT[t.weight] ?? 2;
      const counts = (t) => (t.planned_on && t.planned_on <= sunday) || (t.due && String(t.due).slice(0, 10) <= sunday) || rank(t) < 2 || t.phoenix?.fire === fire;
      const tasks = open.filter(counts).sort((a, b) => rank(a) - rank(b) || String(a.due ?? '\uffff').localeCompare(String(b.due ?? '\uffff'))).slice(0, 40).map(slim);
      const stormText = bodyOf(visible(storm?.path));
      // Ab 2027 hat ein Feuersturm Richtung und Aufwinde statt `### Ziel …`; beides wird gelesen.
      const direction = sectionNamed(stormText, 'Richtung');
      const upwindText = sectionNamed(stormText, 'Aufwinde');
      const upwinds = listItems(upwindText);
      const goals = (upwinds.length ? upwinds : [...stormText.matchAll(/^### (Ziel .+)$/gm)].map((m) => m[1])).slice(0, 5).map((t, i) => ({ id: `g${i + 1}`, text: plain(line(t, 500)), hint: '' }));
      const stormGoals = upwinds.length || direction ? [`## Richtung\n\n${direction}`, `## Aufwinde\n\n${upwindText}`].join('\n\n') : sectionText(stormText, 'Ziele (max. 3)') || stormText.slice(0, 6000);
      const last = index.notesOfType(REVIEW_TYPE).find((n) => String(n.frontmatter.zeitraum ?? '').includes(dmy(addDays(monday, -7))));
      const review = bodyOf(visible(last?.path));
      const today = localDate(now(), tz());
      // Neue Schritte kommen dorthin, wo die bisherigen liegen.
      const home = marked.filter((t) => t.location?.kind === 'project').sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))[0]?.location;
      return {
        ...base,
        day: { ...base.day, tasks },
        week: {
          ...base.week,
          days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter((d) => d >= today),
          goals: goals.length ? [...goals, { id: 'none', text: 'Keinem direkt', hint: '' }] : [],
          upwinds: upwinds.length > 0,
          home: home ? { kind: 'project', id: home.id } : null,
        },
        material: { stormGoals: stormGoals.slice(0, 6000), tactics: sectionText(stormText, 'Wöchentliche Taktiken').slice(0, 2000), lastReview: REVIEW_CARRY.map((h) => sectionText(review, h)).filter(Boolean).join('\n\n').slice(0, 4000) },
      };
    }
    const feuer = findFeuer(index, week);
    const feuerText = bodyOf(visible(feuer?.path));
    const log = await collector.read(sources, 'log', async () => ((await z.doneLog(monday, sunday)) ?? []).map((d) => ({ date: d.date, minutes: d.minutes ?? 0, done: (d.done ?? []).map((t) => line(t.title, 160)) })), []);
    const deferred = open.filter((t) => (t.deferrals ?? 0) >= 2).sort((a, b) => b.deferrals - a.deferrals).slice(0, 8).map(slim);
    return {
      ...base,
      day: { ...base.day, goal: feuer?.goal ?? null, feuer: feuer ? { path: feuer.path, title: feuer.title } : null, tasks: deferred },
      // „Bewusst später“ der Woche wird im Rückblick abgeglichen: Was davon ist jetzt dran?
      week: { ...base.week, minutes: log.map(({ date, minutes }) => ({ date, minutes })), later: listItems(feuer?.later ?? '').slice(0, 8).map((t, i) => ({ id: `l${i + 1}`, text: plain(line(t, 300)), hint: '' })) },
      top: marked.filter((t) => t.status !== 'dropped').slice(0, 20).map((t) => ({ id: t.id, title: t.title, done: t.status === 'done', carried: carried(feuerText, t.id) })),
      material: { feuerNote: feuerText.slice(0, 8000), log, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => ({ date: d, review: sectionText(collector.noteOf(d), '🔥 Tages-Review').slice(0, 2000), notes: sectionText(collector.noteOf(d), '📝 Notizen').slice(0, 1200) })).filter((d) => d.review || d.notes) },
    };
  }

  return { possible, collect, reviewPath };
}

const dmy = (iso) => iso.split('-').reverse().join('.');

/** Abschnitt `## …`, dessen Überschrift das Wort enthält („## 🧭 Richtung“), ohne Kommentare; sonst ''. */
function sectionNamed(content, word) {
  const heading = String(content ?? '').split(/\r?\n/).find((l) => /^## /.test(l) && l.includes(word));
  return heading ? sectionText(content, heading.slice(3).trim()) : '';
}
/** Punkte einer Liste ohne Einrückung, ohne Aufzählungszeichen und Kästchen. */
const listItems = (text) => text.split('\n').map((l) => /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(l)?.[1].trim()).filter(Boolean);

/** Wie oft die Aufgabe laut Feuer-Notiz schon mitgenommen wurde. */
const carried = (text, id) => Number(/⏳ (\d+)×/.exec(text.split('\n').find((l) => l.includes(id)) ?? '')?.[1] ?? 0);

const answered = (sheet, use) => sheet.blocks.filter((b) => b.use === use && sheet.answers[b.id]).map((b) => ({ block: b, value: sheet.answers[b.id] }));
const textOf = (sheet, use) => {
  const [a] = answered(sheet, use);
  return a ? answerText(a.block, a.value, plain) : '';
};
const notesOf = (sheet) => [...answered(sheet, 'note').map(({ block, value }) => `- ${plain(block.question)} ${answerText(block, value, plain).replace(/\s*\n\s*/g, ' ')}`), ...remarkLines(sheet, LIST_USES)].join('\n');

/** Einträge eines Wochenbogens, in der Reihenfolge, in der sie wirken. */
export function weekEntries(sheet, add) {
  if (sheet.kind === 'weekPlan') {
    for (const { block, value } of answered(sheet, 'steps')) {
      for (const id of value.options) {
        const o = block.options.find((x) => x.id === id);
        add('step', `Schritt ${o.text}`, { step: o.id, name: o.step, date: o.date });
      }
    }
    for (const { block, value } of answered(sheet, 'flame').filter((f) => !f.value.none)) {
      const name = block.options.find((o) => o.id === value.task).text;
      add('flame', `Flamme ${dayLabel(block.date)} ${value.from}–${value.to}: ${name}`, { task: value.task, from: value.from, to: value.to, name, date: block.date });
    }
    add('weekNote', 'Feuer-Notiz der Woche');
    return;
  }
  add('weekNote', 'Review-Notiz der Woche');
  add('closeWeek', 'Feuer-Notiz abgeschlossen');
  add('tracker', 'Woche in der Feuersturm-Notiz');
}

/**
 * Antwort als Liste für die Notiz: Angehakte Kandidaten (von Claude, darum entschärft) oder eigene
 * Zeilen; als Listenpunkt wird keine davon zur Überschrift.
 */
function listOf(sheet, use) {
  // Weitere Punkte zählen auch, wenn keiner der Kandidaten angehakt ist.
  const block = sheet.blocks.find((b) => b.use === use && (sheet.answers[b.id] || (takesItems(b) && sheet.remarks?.[b.id])));
  if (!block) return '';
  const v = sheet.answers[block.id];
  const lines = !v ? [] : v.options ? block.options.filter((o) => v.options.includes(o.id)).map((o) => plain(o.text)) : (v.text ?? '').split('\n').map((l) => line(l).replace(/^(?:[-*+]|\d+[.)])\s+/, ''));
  const extra = takesItems(block) ? extraItems(sheet.remarks?.[block.id]) : [];
  return [...lines, ...extra].filter(Boolean).map((l) => `- ${l}`).join('\n');
}

/** Angaben für `planFeuer` aus Antworten und schon angelegten Aufgaben. */
export function feuerInput(sheet) {
  const ids = sheet.entries.filter((e) => e.kind === 'step' && e.state === 'applied');
  const steps = answered(sheet, 'steps').flatMap(({ block, value }) => block.options.filter((o) => value.options.includes(o.id)).map((o) => ({ date: o.date, text: plain(o.step), id: ids.find((e) => e.step === o.id)?.after.task })));
  const flames = answered(sheet, 'flame').filter((f) => !f.value.none).map(({ block, value }) => ({ date: block.date, from: value.from, to: value.to, text: plain(block.options.find((o) => o.id === value.task).text), id: value.task })).sort((a, b) => a.date.localeCompare(b.date));
  // Eine Überschrift im eigenen Text darf die Notiz nicht zerteilen.
  const inline = (t) => t.replace(/\s*\n\s*/g, ' ').replace(/^#+\s*/, '');
  return { goal: inline(textOf(sheet, 'goal')), firstMove: inline(textOf(sheet, 'firstMove')), alignment: textOf(sheet, 'alignment'), also: listOf(sheet, 'also'), later: listOf(sheet, 'later'), steps, flames, notes: notesOf(sheet) };
}

/**
 * Ergebnis der Woche: die Entscheidung (weiter, ändern, lassen) und was aus den Schritten wurde. Ohne
 * Score (entfällt ab 2027); `goalStatus` kennen nur noch Bögen von vorher.
 */
export function weekResult(sheet) {
  const [decision] = answered(sheet, 'decision');
  const [status] = answered(sheet, 'goalStatus');
  const [results] = answered(sheet, 'results');
  const items = results?.value.items ?? {};
  const all = results?.block.options ?? [];
  const [word, icon] = DECISION[decision?.value.option] ?? GOAL_STATUS[status?.value.option] ?? [null, '–'];
  return { decided: Boolean(decision), word, icon, own: (decision ?? status)?.value.text ?? '', items, all };
}

export function weekReviewText(sheet) {
  const { week, day } = sheet;
  const { storm } = week;
  const r = weekResult(sheet);
  const range = `${dmy(week.monday)} – ${dmy(week.sunday)}`;
  const section = (title, text) => (text ? ['', `## ${title}`, '', text] : []);
  const quote = (t) => t.replace(/^(#{1,6}\s)/gm, '\\$1');
  const [outputs] = answered(sheet, 'outputs');
  const [later] = answered(sheet, 'later');
  const title = `Feuer-Review W${storm.number} - ${storm.label}`;
  const open = r.all.filter((o) => ['partly', 'missed'].includes(r.items[o.id]));
  const minutes = week.minutes.filter((d) => d.minutes > 0);
  const decision = r.decided ? [r.word && `**${DECISIONS.find((d) => d.text.toLowerCase() === r.word).text}**`, r.own && quote(r.own)].filter(Boolean).join('\n\n') : '';
  return `${[
    '---', `type: ${REVIEW_TYPE}`, `feuersturm: "[[${storm.title}]]"`, `feuer: "[[${baseName(day.feuer.path)}]]"`, `woche: W${storm.number}`, `zeitraum: "${range}"`,
    ...(r.word ? [r.decided ? `entscheidung: ${r.word}` : `ziel_status: ${r.word}`] : []),
    'tags:', '  - phönix-progression', `  - ${REVIEW_TYPE}`, '---', '',
    `# ${title}`, '', `> Feuersturm: [[${storm.title}]] · Woche **${storm.number}/12** · ${range} · Feuer: [[${baseName(day.feuer.path)}]]`,
    ...section('Fokus', [day.goal ?? '', !r.decided && (r.word ? `→ ${r.icon} ${r.word}` : r.own && `→ ${quote(r.own)}`)].filter(Boolean).join('\n\n')),
    ...section('Strukturelle Outputs', outputs ? outputs.block.options.filter((o) => outputs.value.options.includes(o.id)).map((o) => `- ${plain(o.text)}`).join('\n') : ''),
    ...section('Was ist jetzt anders?', quote(textOf(sheet, 'different'))),
    ...section('Weiter, ändern oder lassen?', decision),
    ...section('Welcher Lebensbereich kommt zu kurz?', quote(textOf(sheet, 'area'))),
    ...section('Bewusst später', later ? later.block.options.map((o) => `- ${plain(o.text)}: ${later.value.options.includes(o.id) ? 'jetzt dran' : 'bleibt später'}`).join('\n') : ''),
    ...section('Schritte und Flammen', r.all.length ? [
      '| Schritt | Ergebnis |', '|---------|----------|',
      ...r.all.map((o) => `| ${cell(plain(o.text))} | ${RESULTS.find((x) => x.id === r.items[o.id])?.text ?? 'offen gelassen'} |`),
    ].join('\n') : ''),
    // Bögen von vor 2027 fragten noch so; ihre Antworten gehen nicht verloren.
    ...section('Was lief gut?', quote(textOf(sheet, 'good'))),
    ...section('Was hat gebremst?', quote(textOf(sheet, 'blocked'))),
    ...section('Anpassungen für nächste Woche', quote(textOf(sheet, 'adjust'))),
    ...section('Notizen', notesOf(sheet)),
    ...section('Carry-over → nächste Woche', open.map((o) => `- ${plain(o.text)} \`${o.id}\`: ⏳ ${(sheet.top.find((t) => t.id === o.id)?.carried ?? 0) + 1}× verschoben`).join('\n')),
    ...section('Flammen-Log', minutes.map((d) => `- ${dayLabel(d.date)}: ${d.minutes} min`).join('\n')),
  ].join('\n')}\n`;
}

/**
 * Trägt eine Woche in eine Tabelle des Feuersturms ein. Welche Spalten es gibt, legt die Notiz
 * fest: Bekannte werden gefüllt, sofern sie leer sind, fremde bleiben. Ohne Zeile kommt eine dazu.
 * Liefert den neuen Abschnitt oder null, wenn es nichts zu ändern gibt.
 */
export function fillTracker(section, number, values) {
  const lines = String(section ?? '').split('\n');
  const head = lines.findIndex((l) => /^\|\s*Woche\s*\|/i.test(l));
  if (head === -1) return null;
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const names = cells(lines[head]).map((n) => n.toLowerCase());
  let last = head + 1;
  while (lines[last + 1]?.trim().startsWith('|')) last += 1;
  const at = lines.findIndex((l, i) => i > head + 1 && i <= last && cells(l)[0] === `W${number}`);
  const empty = (c) => ['', '–', '-', '🔲'].includes(c);
  const row = at === -1 ? names.map(() => '') : cells(lines[at]);
  // Ein `|` in einem Link verschiebt die Spalten: dann lieber nichts anfassen.
  if (row.length !== names.length) return null;
  const next = row.map((c, i) => (i === 0 ? `W${number}` : empty(c) ? values[names[i]] ?? (c || '–') : c));
  if (at !== -1 && next.join('|') === row.join('|')) return null;
  const text = `| ${next.join(' | ')} |`;
  if (at === -1) lines.splice(last + 1, 0, text);
  else lines[at] = text;
  return lines.join('\n');
}

/** Werte je Spaltenname (klein) für `fillTracker`. */
export function trackerValues(sheet) {
  const r = weekResult(sheet);
  const { week, day } = sheet;
  return {
    zeitraum: `${dmy(week.monday).slice(0, 6)}–${dmy(week.sunday).slice(0, 6)}`,
    fokus: day.goal ? cell(line(day.goal, 120)) : undefined,
    'feuer-ziel': day.goal ? cell(line(day.goal, 120)) : undefined,
    status: r.icon,
    entscheidung: r.decided ? r.word : undefined,
    review: `[[Feuer-Review W${week.storm.number} - ${week.storm.label}]]`,
  };
}

