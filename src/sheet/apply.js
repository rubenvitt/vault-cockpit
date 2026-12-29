import { addDays, localDate, weekId, weekOf, zonedToUtc } from '../cockpit/week.js';
import { answerText, line, plain, remarkLines, RESULTS } from './blocks.js';
import { dayStart, dayTasks } from './collect.js';
import { baseName, FEUER_TYPE, planFeuer } from '../cockpit/feuer.js';
import { linkLine, markRow, parentOf, RITUAL_KINDS, ritualEntries, ritualNote, YEAR_HEADING, yearBalance } from './ritual.js';
import { feuerInput, fillTracker, trackerValues, weekEntries, weekReviewText } from './week.js';

/**
 * Trägt Antworten ein. Jede Änderung ist ein Eintrag im Bogen mit `state`: `pending`, `applied`,
 * `failed`, `undone`. Der Stand davor wird gespeichert, bevor etwas geschieht; so lässt sich nach
 * einem Abbruch fortsetzen und jeder Eintrag einzeln zurücknehmen. Hat jemand die Stelle
 * inzwischen geändert, bleibt sie, wie sie ist.
 */

export const H = { top: '🎯 TOP 3', events: '📅 Termine', order: '📋 Reihenfolge (Zunder „Heute“)', flames: '🕯️ Flammen', notes: '📝 Notizen', review: '🔥 Tages-Review' };
const ORDER = [H.top, H.events, H.order, H.flames, H.notes, H.review];
const CLOSED = ['done', 'dropped'];
const PLACEHOLDER = /<!--[\s\S]*?-->/g;
const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

/** Steht im Abschnitt mehr als Vorlage (Kommentare, Unterüberschriften, leere Listenpunkte)? */
export const written = (text) => String(text ?? '').replace(PLACEHOLDER, '').split('\n').some((l) => l.trim() && !/^#{1,6}\s/.test(l) && !/^\s*(?:[-*]|\d+\.)?\s*(?:\[ \])?\s*$/.test(l));

const quote = (text) => String(text).trim().replace(/\r\n?/g, '\n').replace(/^(#{1,6}\s)/gm, '\\$1');
const linkTo = (path) => `[[${path.split('/').pop().replace(/\.md$/i, '')}]]`;

function nextMonday(date) {
  const dow = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(date, 7 - dow);
}

/** Aus den Antworten die Einträge ableiten; noch ohne Wirkung. */
export function planEntries(sheet) {
  const entries = [];
  const add = (kind, title, data = {}) => entries.push({ id: `${kind}-${entries.length + 1}`, kind, title, state: 'pending', error: null, ...data });
  const by = (use) => sheet.blocks.filter((b) => b.use === use && sheet.answers[b.id]).map((b) => ({ block: b, value: sheet.answers[b.id] }));
  const titleOf = (b, id) => b.options.find((o) => o.id === id).text;

  for (const { block, value } of [...by('tasks'), ...by('leftover'), ...by('deferred')]) {
    for (const id of value.buckets.drop ?? []) add('drop', `Gestrichen: ${titleOf(block, id)}`, { task: id });
    for (const id of value.buckets.done ?? []) add('done', `Erledigt: ${titleOf(block, id)}`, { task: id });
    for (const id of value.buckets.rest ?? []) add('rest', `Ruht: ${titleOf(block, id)}`, { task: id });
    for (const id of value.buckets.tomorrow ?? []) add('defer', `Auf morgen: ${titleOf(block, id)}`, { task: id, until: addDays(sheet.date, 1) });
    for (const id of value.buckets.later ?? []) add('defer', `Auf nächste Woche: ${titleOf(block, id)}`, { task: id, until: nextMonday(sheet.date) });
  }
  if (RITUAL_KINDS.includes(sheet.kind)) {
    ritualEntries(sheet, add);
    return entries;
  }
  if (sheet.kind.startsWith('week')) {
    weekEntries(sheet, add);
    return entries;
  }
  // Neuer Fokus mitten in der Woche; „Ja, weiter“ und Überspringen ändern nichts.
  const [focus] = by('focus').filter((f) => f.value.text);
  if (focus) add('focus', 'Neuer Fokus in der Feuer-Notiz', { text: line(focus.value.text, 1000).replace(/^#+\s*/, '') });
  const [flame] = by('flame').filter((f) => !f.value.none);
  if (flame) {
    const { from, to, task } = flame.value;
    add('flame', `Flamme ${from}–${to}: ${titleOf(flame.block, task)}`, { task, from, to, name: titleOf(flame.block, task) });
  }
  const [tasks] = by('tasks');
  if (tasks) add('day', 'Reihenfolge in Zunder', { tasks: orderOf(tasks.value, flame?.value.task), placed: Object.values(tasks.value.buckets).flat() });
  if (sheet.blocks.some((b) => b.use !== 'focus' && (sheet.answers[b.id] || sheet.remarks?.[b.id]))) add('note', sheet.kind === 'review' && !sheet.free ? 'Tages-Review in der Tagesnotiz' : 'Tagesnotiz');
  return entries;
}

/** Heute-Liste; die Aufgabe der Flamme gehört dazu, auch wenn sie anderswo einsortiert wurde. */
function orderOf(value, flameTask) {
  const ids = value.buckets.today;
  return flameTask && !ids.includes(flameTask) ? [flameTask, ...ids] : ids;
}

export function createApplier({ collector, editor, settings, zunder, flameCalendar, now = () => new Date() }) {
  const tz = () => settings.get().tz;
  const z = () => {
    const client = zunder();
    if (!client) throw new Error('Zunder ist nicht eingerichtet');
    return client;
  };
  const taskOf = async (id) => {
    const t = await z().getTask(id);
    if (!t) throw new Error('Die Aufgabe gibt es in Zunder nicht mehr');
    return t;
  };

  function noteText(date, feuer) {
    const [y, m, d] = date.split('-');
    const week = weekOf(dayStart(date, tz()), tz());
    return [
      '---', 'type: daily-note', `date: ${date}`, 'tags:', '  - daily-note', '  - phönix-progression',
      ...(feuer ? [`feuer: "${linkTo(feuer.path)}"`] : []), `kw: ${weekId(week)}`, '---', '',
      `# ${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}, ${d}.${m}.${y}`, '',
      `## ${H.notes}`, '', `## ${H.review}`, '',
    ].join('\n');
  }

  /** Pfad der Tagesnotiz; legt sie an, wenn es sie noch nicht gibt. */
  function ensureNote(date, feuer = null) {
    const path = collector.notePath(date);
    if (collector.noteOf(date) === null) {
      const at = path.lastIndexOf('/');
      editor.create({ folder: path.slice(0, at), name: path.slice(at + 1), content: noteText(date, feuer) });
    }
    return path;
  }

  /** Abschnitte der Tagesnotiz, die dieser Bogen schreibt: Überschrift → (bisher → neu). */
  function sections(sheet) {
    const out = [];
    const { answers } = sheet;
    const answered = sheet.blocks.filter((b) => answers[b.id]);
    const notes = [...answered.filter((b) => b.use === 'note').map((b) => `- ${plain(b.question)} ${quote(answerText(b, answers[b.id], plain)).replace(/\n+/g, ' ')}`), ...remarkLines(sheet)];
    const append = (add) => (before) => [before ?? '', add].filter(Boolean).join('\n');
    if (sheet.kind === 'plan' && !sheet.free) {
      const tasks = answered.find((b) => b.use === 'tasks');
      const flame = answered.find((b) => b.use === 'flame' && !answers[b.id].none);
      if (tasks) {
        const known = new Map(tasks.options.map((o) => [o.id, o.text]));
        const refs = new Map(sheet.day.tasks.map((t) => [t.id, t.ref]));
        const order = orderOf(answers[tasks.id], flame && answers[flame.id].task);
        const list = (ids, ref) => ids.map((id, i) => `${i + 1}. ${plain(known.get(id))}${ref && refs.get(id) ? ` \`${refs.get(id)}\`` : ''}`).join('\n');
        out.push([H.top, () => list(order.slice(0, 3), false)]);
        out.push([H.order, () => list(order, true)]);
      }
      if (sheet.day.sources.calendar?.ok) out.push([H.events, (before) => (written(before) ? before : sheet.day.events.map((e) => `- ${e.allDay ? 'ganztägig' : `${e.from}–${e.to}`} ${plain(e.title)}`).join('\n'))]);
      if (flame) out.push([H.flames, (before) => append(`- [ ] ${answers[flame.id].from}–${answers[flame.id].to} — ${plain(flame.options.find((o) => o.id === answers[flame.id].task).text)}`)(written(before) ? before : '')]);
    }
    if (sheet.kind === 'review' && !sheet.free) out.push([H.review, (before) => keepOther(before, reviewText(sheet))]);
    if (notes.length) out.push([H.notes, append(notes.join('\n'))]);
    return out;
  }

  /** Rohe Notizen unter der Review-Überschrift bleiben stehen; ein fertiger Review wird nicht überschrieben. */
  function keepOther(before, text) {
    if (!written(before)) return text;
    const rest = before.replace(PLACEHOLDER, '').trim();
    if (/^### /m.test(rest)) throw new Error('In der Tagesnotiz steht schon ein Review');
    return `${rest}\n\n${text}`;
  }

  function reviewText(sheet) {
    const { answers } = sheet;
    const get = (use) => sheet.blocks.find((b) => b.use === use && answers[b.id]);
    const results = get('results');
    const parts = [];
    const items = results ? answers[results.id].items : {};
    const reached = Object.values(items).filter((r) => r === 'reached').length;
    const log = sheet.log ?? { done: [], minutes: 0 };
    parts.push(['### Ergebnis', ...(results ? [`- 🎯 TOP 3: ${reached}/${results.options.length} erreicht`] : []), `- 📋 Erledigt: ${log.done.length}`, `- 🕯️ Flammen: ${log.minutes} min`].join('\n'));
    if (results) parts.push(['### TOP 3', ...results.options.map((o, i) => `${i + 1}. ${plain(o.text)} — ${items[o.id] ? RESULTS.find((r) => r.id === items[o.id]).text : 'offen gelassen'}`)].join('\n'));
    for (const [use, title] of [['good', 'Was lief gut?'], ['blocked', 'Was hat gebremst?'], ['tomorrow', 'Morgen']]) {
      const b = get(use);
      if (b) parts.push(`### ${title}\n${quote(answerText(b, answers[b.id], plain))}`);
    }
    return parts.join('\n\n');
  }

  const writeSection = (path, heading, text, expect) => editor.setSection({ path, heading, text, expect, beforeAny: ORDER.slice(ORDER.indexOf(heading) + 1) });

  function flameEvent(e, sheet) {
    const at = (hhmm) => {
      const [year, month, day] = (e.date ?? sheet.date).split('-').map(Number);
      return zonedToUtc({ year, month, day, hour: Number(hhmm.slice(0, 2)), minute: Number(hhmm.slice(3)) }, tz()).toISOString();
    };
    return { title: `🕯️ Flamme: ${e.name}`, start: at(e.from), end: at(e.to) };
  }

  const KIND = {
    drop: closing('dropped'),
    done: closing('done'),
    defer: {
      async prepare(e) {
        const t = await taskOf(e.task);
        return { status: t.status, fields: { due: t.due ?? null, planned_on: t.planned_on ?? null, day_rank: t.day_rank ?? null, remind_at: t.remind_at ?? null, deferrals: t.deferrals ?? 0 } };
      },
      async run(e) {
        if (CLOSED.includes(e.before.status)) return { hint: 'War in Zunder inzwischen abgeschlossen.' };
        try {
          const t = await z().deferTask(e.task, e.until);
          return { due: t.due ?? null, planned_on: t.planned_on ?? null, remind_at: t.remind_at ?? null };
        } catch (err) {
          if (err.code === 'decision_due') throw new Error('Schon zweimal verschoben. Bitte in Zunder entscheiden: streichen, neu schneiden oder ruhen lassen.');
          throw err;
        }
      },
      async undo(e) {
        if (CLOSED.includes(e.before.status)) return;
        const t = await taskOf(e.task);
        if ((t.due ?? null) !== e.after.due || (t.planned_on ?? null) !== e.after.planned_on || (t.remind_at ?? null) !== e.after.remind_at) throw new Error('Die Aufgabe wurde seitdem geändert und bleibt, wie sie ist');
        await z().updateTask(e.task, e.before.fields);
      },
    },
    /** Ohne Datum liegen lassen, bewusst: kein Termin, kein Platz im Tag, Aufschübe auf null. */
    rest: {
      async prepare(e) {
        const t = await taskOf(e.task);
        return { due: t.due ?? null, planned_on: t.planned_on ?? null, day_rank: t.day_rank ?? null, remind_at: t.remind_at ?? null, deferrals: t.deferrals ?? 0, undated_ack: Boolean(t.undated_ack) };
      },
      async run(e) {
        await z().updateTask(e.task, { due: null, planned_on: null, day_rank: null, remind_at: null, deferrals: 0, undated_ack: true });
        return {};
      },
      async undo(e) {
        const t = await taskOf(e.task);
        if (t.due || t.planned_on || t.remind_at || t.deferrals) throw new Error('Die Aufgabe wurde seitdem geändert und bleibt, wie sie ist');
        await z().updateTask(e.task, e.before);
      },
    },
    flame: {
      // Stand der Termin schon vorher da, gehört er jemand anderem: nicht doppeln, nie löschen.
      async prepare(e, sheet) {
        const t = await taskOf(e.task);
        return { phoenix: t.phoenix ?? null, planned_on: t.planned_on ?? null, event: (await flameCalendar()?.find(flameEvent(e, sheet))) ?? null };
      },
      async run(e, sheet) {
        const calendar = flameCalendar();
        const event = calendar && !e.before.event ? await calendar.create({ ...flameEvent(e, sheet), notes: z().taskUrl(e.task) }) : null;
        // Eine vorhandene Markierung (Feuer-Schritt, Flamme einer anderen Woche) bleibt.
        const marked = !e.before.phoenix;
        const fire = weekId(weekOf(dayStart(e.date ?? sheet.date, tz()), tz()));
        // Aus der Wochenplanung: Die Aufgabe steht am Tag der Flamme von selbst auf der Liste.
        const placed = Boolean(e.date) && !e.before.planned_on;
        const fields = { ...(marked ? { phoenix: { role: 'flamme', fire } } : {}), ...(placed ? { planned_on: e.date } : {}) };
        if (Object.keys(fields).length) await z().updateTask(e.task, fields);
        return { event, marked, placed, fire, hint: calendar ? (e.before.event ? 'Stand schon im Kalender.' : null) : 'Ohne Kalendereintrag: In den Einstellungen fehlt Lichtung.' };
      },
      async undo(e) {
        if (e.after.event) await flameCalendar()?.remove(e.after.event);
        // Eine seitdem geänderte Markierung oder ein anderer Tag bleibt.
        const { phoenix, planned_on } = await taskOf(e.task);
        const fields = {
          ...(e.after.marked && phoenix?.role === 'flamme' && phoenix.fire === e.after.fire ? { phoenix: null } : {}),
          ...(e.after.placed && planned_on === e.date ? { planned_on: null } : {}),
        };
        if (Object.keys(fields).length) await z().updateTask(e.task, fields);
      },
    },
    day: {
      async prepare(e, sheet) {
        const raw = await collector.rawTasks(z(), sheet.date);
        return { planned: raw.filter((t) => t.planned_on && t.planned_on <= sheet.date && !CLOSED.includes(t.status)).map((t) => ({ id: t.id, planned_on: t.planned_on, day_rank: t.day_rank ?? null })) };
      },
      async run(e, sheet) {
        if (sheet.date < localDate(now(), tz())) throw new Error('Der Tag ist schon vorbei');
        const raw = await collector.rawTasks(z(), sheet.date);
        const open = new Set(raw.filter((t) => !CLOSED.includes(t.status)).map((t) => t.id));
        // Was seit dem Erstellen erledigt wurde, fällt weg. Was eingeplant ist, aber in keinem Fach
        // lag (neu dazugekommen), kommt hinten dran: `plan_day` nähme ihm sonst seinen Platz.
        const placed = new Set([...e.placed, ...e.tasks]);
        const added = dayTasks(raw, sheet.date).filter((t) => t.planned_on && !placed.has(t.id)).map((t) => t.id);
        const ids = [...e.tasks.filter((id) => open.has(id)), ...added];
        await z().planDay(sheet.date, ids);
        return { ids };
      },
      async undo(e, sheet) {
        const raw = await collector.rawTasks(z(), sheet.date);
        const open = raw.filter((t) => !CLOSED.includes(t.status));
        const current = dayTasks(open, sheet.date).filter((t) => t.planned_on === sheet.date).map((t) => t.id);
        const ours = e.after.ids.filter((id) => open.some((t) => t.id === id));
        if (current.join() !== ours.join()) throw new Error('Die Reihenfolge wurde in Zunder seitdem geändert und bleibt, wie sie ist');
        const still = e.before.planned.filter((p) => open.some((t) => t.id === p.id));
        const rank = (a, b) => String(a.day_rank ?? '\uffff').localeCompare(String(b.day_rank ?? '\uffff'));
        await z().planDay(sheet.date, still.filter((p) => p.planned_on === sheet.date).sort(rank).map((p) => p.id));
        for (const { id, planned_on, day_rank } of still.filter((p) => p.planned_on < sheet.date)) await z().updateTask(id, { planned_on, day_rank });
      },
    },
    note: {
      async prepare(e, sheet) {
        const path = ensureNote(sheet.date, sheet.day.feuer);
        return { path, sections: previewSections(path, sections(sheet)) };
      },
      async run(e) {
        const { path } = e.before;
        const open = e.before.sections.filter((s) => editor.sectionOf({ path, heading: s.heading }) !== s.after);
        for (const s of open) if (editor.sectionOf({ path, heading: s.heading }) !== s.before) throw new Error(`Der Abschnitt „${s.heading}“ wurde gerade geändert`);
        for (const s of open) {
          e.started = true;
          writeSection(path, s.heading, s.after, s.before);
        }
        return { path: e.before.path };
      },
      async undo(e) {
        const { path, sections: list } = e.before;
        for (const s of list) if (editor.sectionOf({ path, heading: s.heading }) !== s.after) throw new Error(`Der Abschnitt „${s.heading}“ wurde seitdem geändert und bleibt, wie er ist`);
        for (const s of [...list].reverse()) writeSection(path, s.heading, s.before, s.after);
      },
    },
    /** Neuer Fokus: ersetzt den Abschnitt „Feuer-Ziel“ der Feuer-Notiz, der Rest bleibt. */
    focus: {
      async prepare(e, sheet) {
        const { path } = sheet.day.feuer;
        return { path, sections: previewSections(path, [['Feuer-Ziel', () => e.text]]) };
      },
      run: (e) => KIND.note.run(e),
      undo: (e) => KIND.note.undo(e),
    },
    /** Schritt der Woche: neue Aufgabe mit Tag und Feuer-Markierung. */
    step: {
      prepare: async () => ({}),
      async run(e, sheet) {
        const { fire, home, storm } = sheet.week;
        const t = await z().createTask({
          title: `${e.name} (${WEEKDAYS[new Date(`${e.date}T00:00:00Z`).getUTCDay()].slice(0, 2)})`, due: e.date, location: home, phoenix: { role: 'feuer_schritt', fire },
          vaultLinks: [`${storm.feuerFolder}/Feuer W${storm.number} - ${storm.label}.md`], clientRef: `sheet:${sheet.id}:${sheet.revision}:${e.step}`,
        });
        return { task: t.id };
      },
      async undo(e) {
        if (CLOSED.includes((await taskOf(e.after.task)).status)) throw new Error('Der Schritt ist in Zunder schon abgeschlossen und bleibt, wie er ist');
        await z().setStatus(e.after.task, 'dropped');
      },
    },
    /** Neue Notiz der Woche: Feuer beim Planen, Review beim Abschluss. Vorhandenes wird nie überschrieben. */
    weekNote: {
      async prepare(e, sheet) {
        const { storm, monday, sunday } = sheet.week;
        if (sheet.kind === 'weekPlan') {
          // Die Notiz nennt die Aufgaben-IDs der Schritte; ein zweiter Versuch holt beides nach.
          if (sheet.entries.some((x) => x.kind === 'step' && x.state === 'failed')) throw new Error('Erst müssen die Schritte in Zunder stehen');
          const made = planFeuer(collector.index, { monday, sunday }, feuerInput(sheet));
          return { path: `${made.folder}/${made.name}`, content: made.content };
        }
        return { path: `${storm.reviewFolder}/Feuer-Review W${storm.number} - ${storm.label}.md`, content: weekReviewText(sheet) };
      },
      async run(e) {
        const { path, content } = e.before;
        const at = path.lastIndexOf('/');
        try {
          editor.create({ folder: path.slice(0, at), name: path.slice(at + 1), content });
        } catch (err) {
          // Nach einem Abbruch steht die eigene Notiz schon da.
          if (!editor.holds({ path, same: (text) => text === content })) throw err;
        }
        return { path };
      },
      async undo(e) {
        editor.remove({ path: e.before.path, unchanged: (text) => bare(text) === bare(e.before.content) });
      },
    },
    /** Notiz eines großen Rituals; angelegt und zurückgenommen wie die Notiz der Woche. */
    ritualNote: {
      prepare: async (e, sheet) => ritualNote(sheet),
      run: (e) => KIND.weekNote.run(e),
      undo: (e) => KIND.weekNote.undo(e),
    },
    ritualLink: {
      async prepare(e, sheet) {
        needsNote(sheet);
        const link = linkTo(sheet.entries.find((x) => x.kind === 'ritualNote').before.path);
        return { path: sheet.ritual.path, sections: previewSections(sheet.ritual.path, [[parentOf(sheet).heading, (before) => linkLine(before, link)]]) };
      },
      run: (e) => KIND.note.run(e),
      undo: (e) => KIND.note.undo(e),
    },
    ritualTable: {
      async prepare(e, sheet) {
        needsNote(sheet);
        const path = sheet.ritual.table;
        const note = baseName(sheet.entries.find((x) => x.kind === 'ritualNote').before.path);
        const headings = [...String(collector.index.getNote(path)?.content ?? '').matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
        const sections = headings.map((heading) => {
          const before = editor.sectionOf({ path, heading });
          return { heading, before, after: markRow(before, sheet, note) };
        }).filter((s) => s.after !== null);
        return { path, sections: sections.slice(0, 1) };
      },
      run: async (e) => ({ ...(await KIND.note.run(e)), hint: e.before.sections.length ? null : 'In der Tabelle war keine passende Zeile.' }),
      undo: (e) => KIND.note.undo(e),
    },
    /** Kurzfassung des Ära-Blicks unter „Jährliche Zwischenbilanz → Jahr N“ der Ära-Notiz. */
    ritualYear: {
      async prepare(e, sheet) {
        needsNote(sheet);
        const path = sheet.ritual.table;
        const note = baseName(sheet.entries.find((x) => x.kind === 'ritualNote').before.path);
        const before = editor.sectionOf({ path, heading: YEAR_HEADING });
        return { path, sections: before === null ? [] : [{ heading: YEAR_HEADING, before, after: yearBalance(before, sheet, note) }] };
      },
      run: async (e) => ({ ...(await KIND.note.run(e)), hint: e.before.sections.length ? null : `In der Ära-Notiz fehlt der Abschnitt „${YEAR_HEADING}“.` }),
      undo: (e) => KIND.note.undo(e),
    },
    /** Erster Zug der Feuersturm-Planung als Aufgabe, mit Link auf die neue Notiz. */
    ritualTask: {
      prepare: async () => ({}),
      async run(e, sheet) {
        needsNote(sheet);
        const path = sheet.entries.find((x) => x.kind === 'ritualNote').before.path;
        const today = localDate(now(), tz());
        const t = await z().createTask({
          title: e.name, due: e.due > today ? e.due : today, description: `Erster Zug aus ${linkTo(path)}.\n\n_Angelegt in Laterne_`,
          vaultLinks: [path], clientRef: `sheet:${sheet.id}:${sheet.revision}:firstTask`,
        });
        // Zurückgenommen und noch einmal übernommen: dieselbe Aufgabe wieder öffnen.
        if (t.existing && t.task?.status === 'dropped') await z().setStatus(t.id, 'open');
        return { task: t.id, ref: t.ref ?? null };
      },
      async undo(e) {
        if (CLOSED.includes((await taskOf(e.after.task)).status)) throw new Error('Die Aufgabe ist in Zunder schon abgeschlossen und bleibt, wie sie ist');
        await z().setStatus(e.after.task, 'dropped');
      },
    },
    ritualClose: {
      async prepare(e, sheet) {
        needsNote(sheet);
        const { type } = parentOf(sheet);
        return { path: sheet.ritual.path, type, status: statusOf(type, sheet.ritual.path) };
      },
      run: (e) => KIND.closeWeek.run(e),
      undo: (e) => KIND.closeWeek.undo(e),
    },
    closeWeek: {
      async prepare(e, sheet) {
        needsNote(sheet);
        return { path: sheet.day.feuer.path, status: statusOf(FEUER_TYPE, sheet.day.feuer.path) };
      },
      async run(e) {
        editor.setFrontmatter({ path: e.before.path, set: { status: 'abgeschlossen' } });
        return {};
      },
      async undo(e) {
        if (statusOf(e.before.type ?? FEUER_TYPE, e.before.path) !== 'abgeschlossen') throw new Error('Der Status wurde seitdem geändert und bleibt, wie er ist');
        editor.setFrontmatter({ path: e.before.path, set: { status: e.before.status } });
      },
    },
    tracker: {
      async prepare(e, sheet) {
        needsNote(sheet);
        const { path, number } = sheet.week.storm;
        const headings = [...String(collector.index.getNote(path)?.content ?? '').matchAll(/^## (.*(?:Wochen-Tracker|1-Wochen-Feuer).*)$/gm)].map((m) => m[1].trim());
        const sections = headings.map((heading) => {
          const before = editor.sectionOf({ path, heading });
          return { heading, before, after: fillTracker(before, number, trackerValues(sheet)) };
        });
        return { path, sections: sections.filter((s) => s.after !== null) };
      },
      run: async (e) => ({ ...(await KIND.note.run(e)), hint: e.before.sections.length ? null : 'In der Feuersturm-Notiz war nichts einzutragen.' }),
      undo: (e) => KIND.note.undo(e),
    },
    /** Fazit und Score, ans Ende des Abschnitts „Tages-Review“; beim Wochen-Review ein eigener Abschnitt. */
    evaluation: {
      async prepare(e, sheet) {
        const path = e.path ?? collector.notePath(sheet.date);
        return { path, sections: previewSections(path, [[e.path ? 'Fazit' : H.review, (before) => [before ?? '', e.text].filter(Boolean).join('\n\n')]]) };
      },
      run: (e) => KIND.note.run(e),
      undo: (e) => KIND.note.undo(e),
    },
    task: {
      prepare: async () => ({}),
      async run(e, sheet) {
        const t = await z().createTask({ title: e.name, description: e.reason, clientRef: `sheet:${sheet.id}:${sheet.revision}:${e.proposal}` });
        // Zurückgenommen und noch einmal übernommen: dieselbe Aufgabe wieder öffnen.
        if (t.existing && t.task?.status === 'dropped') await z().setStatus(t.id, 'open');
        return { task: t.id };
      },
      undo: (e) => z().setStatus(e.after.task, 'dropped'),
    },
  };

  /** Ohne die Notiz des Rückblicks gilt nichts als abgeschlossen. */
  const needsNote = (sheet) => {
    if (sheet.entries.find((e) => ['weekNote', 'ritualNote'].includes(e.kind))?.state !== 'applied') throw new Error('Erst muss die Review-Notiz stehen');
  };
  const statusOf = (type, path) => collector.index.notesOfType(type).find((n) => n.path === path)?.status ?? null;
  /** Ohne die Flammen-Tabelle, die das Cockpit selbst nachführt, und ohne Leerzeilen. */
  const bare = (text) => text.replace(/<!-- cockpit:flammen:start[\s\S]*?<!-- cockpit:flammen:ende[^>]*-->/g, '').replace(/\n\s*\n+/g, '\n').trim();

  function closing(status) {
    return {
      prepare: async (e) => ({ status: (await taskOf(e.task)).status }),
      run: async (e) => {
        if (CLOSED.includes(e.before.status) && e.before.status !== status) throw new Error('Die Aufgabe ist in Zunder schon abgeschlossen');
        await z().setStatus(e.task, status);
        return { status };
      },
      undo: async (e) => {
        if ((await taskOf(e.task)).status !== e.after.status) throw new Error('Die Aufgabe wurde seitdem geändert und bleibt, wie sie ist');
        await z().setStatus(e.task, e.before.status);
      },
    };
  }

  function previewSections(path, list) {
    return list.map(([heading, change]) => {
      const before = editor.sectionOf({ path, heading });
      return { heading, before, after: String(change(before)).trim() };
    });
  }

  return {
    /** Zeile für Erlebtes, noch nicht geschrieben. */
    jotOf: (date, time, text) => ({ date, path: collector.notePath(date), added: `- ${time} ${quote(text).replace(/\n+/g, '\n  ')}` }),
    /** Hängt sie an „Notizen“ der Tagesnotiz an; `again`: nur, wenn sie noch nicht dasteht. */
    async jot({ date, path, added }, again = false) {
      if (collector.noteOf(date) === null) ensureNote(date, await collector.feuer(date).catch(() => null));
      const before = editor.sectionOf({ path, heading: H.notes });
      if (again && `\n${before ?? ''}\n`.includes(`\n${added}\n`)) return;
      writeSection(path, H.notes, [before ?? '', added].filter(Boolean).join('\n'), before);
    },
    /** Nimmt genau diese Zeile wieder heraus; wurde sie geändert, bleibt sie. */
    unjot({ path, added }) {
      const before = editor.sectionOf({ path, heading: H.notes });
      const at = `\n${before ?? ''}\n`.indexOf(`\n${added}\n`);
      if (at === -1) throw new Error('Der Eintrag wurde seitdem geändert und bleibt, wie er ist');
      const rest = `${before.slice(0, at)}${before.slice(at + added.length)}`.replace(/^\n|\n$/g, '').replace(/\n\n/, '\n');
      writeSection(path, H.notes, rest, before);
    },

    /** Führt aus, was noch nicht gilt. `save` hält jeden Zwischenstand fest. */
    async run(sheet, save) {
      for (const e of sheet.entries) {
        if (e.state !== 'pending' && e.state !== 'failed') continue;
        try {
          if (!e.before) {
            e.before = await KIND[e.kind].prepare(e, sheet);
            save();
          }
          e.after = await KIND[e.kind].run(e, sheet);
          e.state = 'applied';
          e.error = null;
        } catch (err) {
          e.state = 'failed';
          e.error = line(err.message, 300);
          // Beim nächsten Versuch die Notiz neu lesen, außer es steht schon etwas darin.
          if (['note', 'focus', 'evaluation', 'weekNote', 'tracker', 'ritualNote', 'ritualLink', 'ritualTable', 'ritualYear'].includes(e.kind) && !e.started) delete e.before;
        }
        save();
      }
    },

    /** Nimmt einen Eintrag zurück. Was auf seiner Notiz aufbaut (Fazit, Links und Abschluss eines Rituals), geht vorher mit. */
    async undo(sheet, id, save) {
      const e = sheet.entries.find((x) => x.id === id);
      if (!e) throw new Error('Diesen Eintrag gibt es nicht');
      if (e.state !== 'applied') return e;
      const later = ['note', 'weekNote', 'ritualNote'].includes(e.kind) ? sheet.entries.filter((x) => x.state === 'applied' && (x.kind === 'evaluation' || (e.kind === 'ritualNote' && x !== e && x.kind.startsWith('ritual')))).reverse() : [];
      for (const x of [...later, e]) {
        await KIND[x.kind].undo(x, sheet);
        x.state = 'undone';
        save();
      }
      return e;
    },
  };
}
