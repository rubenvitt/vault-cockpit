/**
 * Bausteine eines Bogens. Claude wählt aus diesem festen Satz und liefert nur Daten; die App
 * zeichnet sie. `use` sagt dem Server, was eine Antwort bewirkt (src/sheet/apply.js).
 */
import { dayLabel } from '../cockpit/feuer.js';

export const KINDS = ['timeslot', 'sort', 'choice', 'checks', 'compare', 'scale', 'text'];

/** Zweck → erlaubte Arten, je Bogen. Alles außer `note` gibt es höchstens einmal, Flammen der Woche eine je Tag. */
export const USES = {
  plan: { flame: ['timeslot'], tasks: ['sort'], note: ['choice', 'checks', 'scale', 'text'] },
  review: {
    results: ['compare'],
    leftover: ['sort'],
    good: ['text', 'choice', 'checks'],
    blocked: ['text', 'choice', 'checks'],
    tomorrow: ['text', 'choice', 'checks'],
    note: ['choice', 'checks', 'scale', 'text'],
  },
  free: { note: ['choice', 'scale', 'text'] },
  weekPlan: {
    goal: ['choice', 'text'],
    firstMove: ['choice', 'text'],
    alignment: ['choice'],
    steps: ['checks'],
    flame: ['timeslot'],
    also: ['text', 'checks'],
    later: ['text', 'checks'],
    note: ['choice', 'checks', 'scale', 'text'],
  },
  // Ab 2027 ohne Score und ohne Zielerreichung: Beleg und Entscheidung (Entwurf Phönix-Progression 2027).
  weekReview: {
    outputs: ['checks'],
    results: ['compare'],
    different: ['text', 'choice', 'checks'],
    decision: ['choice'],
    area: ['text', 'choice', 'checks'],
    later: ['checks'],
    deferred: ['sort'],
    note: ['choice', 'checks', 'scale', 'text'],
  },
  stormReview: {
    led: ['text', 'choice', 'checks'],
    updrafts: ['checks'],
    different: ['text', 'choice', 'checks'],
    learned: ['text', 'choice', 'checks'],
    course: ['text', 'choice'],
    next: ['text', 'choice', 'checks'],
    note: ['choice', 'checks', 'scale', 'text'],
  },
  ashes: {
    energy: ['scale'],
    moment: ['text', 'choice'],
    learned: ['text', 'choice'],
    keep: ['text', 'choice', 'checks'],
    letGo: ['text', 'choice', 'checks'],
    recovery: ['text', 'choice', 'checks'],
    avoid: ['text', 'choice', 'checks'],
    outlook: ['text', 'choice'],
  },
  eraReview: {
    real: ['text', 'choice', 'checks'],
    notMore: ['text', 'choice', 'checks'],
    reachable: ['text', 'choice', 'checks'],
    course: ['choice', 'text'],
    note: ['choice', 'checks', 'scale', 'text'],
  },
  stormPlan: {
    start: ['choice'],
    direction: ['choice', 'text'],
    evidence: ['text'],
    updrafts: ['text'],
    travel: ['checks', 'text'],
    also: ['text', 'checks'],
    later: ['text', 'checks'],
    load: ['choice'],
    firstMove: ['choice', 'text'],
    firstTask: ['checks'],
    note: ['choice', 'checks', 'scale', 'text'],
  },
  flightPlan: {
    course: ['choice', 'text'],
    q1: ['choice', 'text'],
    q2: ['choice', 'text'],
    q3: ['choice', 'text'],
    q4: ['choice', 'text'],
    dates: ['checks', 'text'],
    outside: ['choice', 'text'],
    load: ['choice'],
    note: ['choice', 'checks', 'scale', 'text'],
  },
};

/** Die Fächer legt der Server fest: Jedes löst eine bestimmte Änderung in Zunder aus. */
export const BUCKETS = {
  tasks: [{ id: 'today', text: 'Heute' }, { id: 'tomorrow', text: 'Morgen' }, { id: 'rest', text: 'Ruhen lassen' }, { id: 'drop', text: 'Streichen' }],
  leftover: [{ id: 'tomorrow', text: 'Morgen' }, { id: 'later', text: 'Nächste Woche' }, { id: 'done', text: 'Erledigt' }, { id: 'rest', text: 'Ruhen lassen' }, { id: 'drop', text: 'Streichen' }],
  deferred: [{ id: 'keep', text: 'Behalten' }, { id: 'done', text: 'Erledigt' }, { id: 'rest', text: 'Ruhen lassen' }, { id: 'drop', text: 'Streichen' }],
};
export const RESULTS = [{ id: 'reached', text: 'Erreicht' }, { id: 'partly', text: 'Teilweise' }, { id: 'missed', text: 'Nicht' }];

/** Fragen der großen Rituale, wenn Claude sie nicht selbst stellt; bis auf `results` alle freiwillig. */
const RITUAL_QUESTIONS = {
  stormReview: { led: 'Wohin hat die Richtung geführt?', updrafts: 'Welche Aufwinde haben getragen?', different: 'Was ist anders?', learned: 'Was hast du gelernt?', course: 'Stimmt der Kurs noch?', next: 'Was kommt als Nächstes?' },
  ashes: { energy: 'Wie viel Energie hast du gerade?', moment: 'Was war der wichtigste Moment?', learned: 'Was hast du über dich gelernt?', keep: 'Was nimmst du mit?', letGo: 'Was lässt du los?', recovery: 'Was tut dir diese Woche gut?', avoid: 'Was lässt du diese Woche bewusst?', outlook: 'Was klingt schon leise an?' },
  eraReview: { real: 'Was ist wahr geworden oder näher gerückt?', notMore: 'Was willst du nicht mehr, oder nicht mehr so?', reachable: 'Was ist unter heutigen Umständen erreichbar?', course: 'Welchen Kurs nimmt der nächste Flug?' },
};
/** Entscheidung am Ende der Woche: Was wird aus dem Fokus? */
export const DECISIONS = [{ id: 'keep', text: 'Weiter' }, { id: 'change', text: 'Ändern' }, { id: 'drop', text: 'Lassen' }];
/**
 * Planungen fragen einmal kurz, ob es zu viel ist (VCP-170). Die Antwort steht in den Notizen; was
 * wegfällt, schreibt Ruben als eigenen Satz.
 */
export const LOAD = [{ id: 'fits', text: 'Passt so' }, { id: 'less', text: 'Zu viel, ich nehme etwas heraus' }];
export const LOAD_QUESTION = { stormPlan: 'Ist das zu viel für zwölf Wochen?', flightPlan: 'Ist das zu viel für ein Jahr?' };
/** Den ersten Zug auch als Aufgabe in Zunder; nur wer es anhakt, bekommt sie. */
export const FIRST_TASK = [{ id: 'task', text: 'Als Aufgabe in Zunder anlegen' }];
export const FIRST_TASK_QUESTION = 'Soll der erste Zug in Zunder stehen?';
const FIXED = { goalStatus: RESULTS, decision: DECISIONS, load: LOAD, firstTask: FIRST_TASK };
const LATER_QUESTION = 'Was von „Bewusst später“ ist jetzt dran?';

/**
 * Eigener Satz zuerst: Bei diesen Zwecken zeigt die App ein leeres Feld und Claudes Vorschläge erst
 * auf Knopfdruck (`ownFirst`). Nichts ist vorgewählt, denn selbst geschriebene Ziele werden eher
 * angegangen als vorformulierte.
 */
export const OWN_FIRST = {
  weekPlan: ['goal', 'firstMove'],
  eraReview: ['course'],
  stormPlan: ['direction', 'firstMove'],
  flightPlan: ['course', 'q1', 'q2', 'q3', 'q4', 'outside'],
};
const ownFirst = (mode, use) => Boolean(OWN_FIRST[mode]?.includes(use));

const UPWIND_QUESTION = 'Auf welchen Aufwind zahlt das ein?';

const MAX_BLOCKS = { plan: 6, review: 6, free: 2, weekPlan: 11, weekReview: 9, stormReview: 8, ashes: 8, eraReview: 6, stormPlan: 12, flightPlan: 10 };
const MAX_FLAMES = 3;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const str = { type: 'string' };
const int = { type: 'integer' };
const list = (items) => ({ type: 'array', items });
const obj = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties });

/** JSON Schema für Claude: ein flaches Objekt je Baustein, die Feinprüfung macht `cleanSheet`. */
export const sheetSchema = (mode) =>
  obj(['situation', 'blocks'], {
    situation: str,
    blocks: list(
      obj(['id', 'kind', 'use', 'question', 'reason'], {
        id: str,
        kind: { type: 'string', enum: KINDS },
        use: { type: 'string', enum: Object.keys(USES[mode]) },
        question: str,
        reason: str,
        options: list(obj(['id', 'text'], { id: str, text: str, hint: str, ...(mode === 'weekPlan' ? { date: str } : {}) })),
        suggestion: list(str),
        ...(mode === 'weekPlan' ? { date: str } : {}),
        from: str,
        to: str,
        min: int,
        max: int,
      }),
    ),
  });

export const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
export const line = (v, max = 300) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trim()}…` : s;
};

/**
 * Obergrenzen für Texte, die Ruben im Bogen liest (Ruben, 2026-12-28: „Die Texte dürfen nicht
 * gekürzt sein“). Sie schützen nur vor Ausreißern; was Claude normal schreibt, passt ganz hinein.
 */
export const LIMIT = { question: 600, reason: 1500, option: 500, hint: 500, situation: 3000, bridge: 1000 };

/** Wie `line`, kürzt aber am Ende eines Satzes statt mitten im Wort. */
export const sentences = (v, max) => {
  const s = line(v, Number.MAX_SAFE_INTEGER);
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > max / 3 ? cut.slice(0, end + 1) : line(s, max);
};

const taskOption = (t, hint = '') => ({ id: t.id, text: t.title, hint: sentences(hint || taskHint(t), LIMIT.hint) });
export function taskHint(t) {
  return [t.deferrals >= 2 ? `${t.deferrals}-mal verschoben` : '', t.forWhom === 'andere' ? 'jemand wartet' : '', t.goal ?? ''].filter(Boolean).join(', ');
}

/** Fächer, die für diese Aufgabe nicht gehen: Wiederkehrendes endet nicht, und der dritte Aufschub ist eine Entscheidung. */
const barred = (t) => [...(t.recurring ? ['drop', 'rest'] : []), ...(t.deferrals >= 2 ? ['tomorrow', 'later'] : [])];

/**
 * Vorschlag `aufgabe:fach` auf bekannte Aufgaben und erlaubte Fächer begrenzt, jede Aufgabe
 * höchstens einmal. Ohne Vorschlag gilt das erste Fach; geht das nicht, bleibt sie offen.
 */
function sortSuggestion(raw, tasks, buckets) {
  const out = Object.fromEntries(buckets.map((b) => [b.id, []]));
  const open = new Map(tasks.map((t) => [t.id, barred(t)]));
  for (const s of Array.isArray(raw) ? raw : []) {
    const [id, bucket] = String(s).split(':');
    if (!out[bucket] || !open.has(id) || open.get(id).includes(bucket)) continue;
    out[bucket].push(id);
    open.delete(id);
  }
  for (const [id, no] of open) if (!no.includes(buckets[0].id)) out[buckets[0].id].push(id);
  return out;
}

function sortBlock(use, tasks, { id = use, question, reason, suggestion = [], options = [] }) {
  const hints = new Map((options ?? []).map((o) => [String(o?.id), sentences(o?.hint, LIMIT.hint)]));
  return {
    id, kind: 'sort', use, question, reason,
    options: tasks.map((t) => ({ ...taskOption(t, hints.get(t.id)), barred: barred(t) })),
    buckets: BUCKETS[use],
    suggestion: sortSuggestion(suggestion, tasks, BUCKETS[use]),
  };
}

const compareBlock = (top, { id = 'results', question, reason, suggestion = [], options = [] }, ritual = false) => {
  // Bei den großen Ritualen sagt der Hinweis, woran sich das Ergebnis messen lässt.
  const hints = new Map(ritual ? (options ?? []).map((o) => [String(o?.id), sentences(o?.hint, LIMIT.hint)]) : []);
  const items = Object.fromEntries((suggestion ?? []).map((s) => String(s).split(':')).filter(([t, r]) => top.some((x) => x.id === t) && RESULTS.some((x) => x.id === r)));
  return { id, kind: 'compare', use: 'results', question, reason, options: top.map((t) => ({ id: t.id, text: t.title, hint: hints.get(t.id) ?? (t.done ? 'in Zunder erledigt' : '') })), buckets: RESULTS, suggestion: items };
};

/** Ein Baustein von Claude → sicherer Baustein oder null. Titel von Aufgaben kommen immer aus Zunder. */
export function cleanBlock(raw, mode, ctx) {
  const use = String(raw?.use ?? '');
  const kind = String(raw?.kind ?? '');
  if (!USES[mode][use]?.includes(kind)) return null;
  const base = { id: ID.test(raw.id) ? raw.id : use, question: sentences(raw.question, LIMIT.question), reason: sentences(raw.reason, LIMIT.reason) };
  if (!base.question) return null;
  if (kind === 'sort') {
    const tasks = ctx[use];
    return tasks.length ? sortBlock(use, tasks, { ...raw, ...base }) : null;
  }
  if (kind === 'compare') return ctx.top.length ? compareBlock(ctx.top, { ...raw, ...base }, Boolean(RITUAL_QUESTIONS[mode])) : null;
  // Zuordnung und Ziel-Ergebnis: Die Auswahl legt der Server fest, Claude schlägt nur vor.
  const fixed = use === 'alignment' ? ctx.goals : mode === 'weekReview' && use === 'later' ? ctx.later ?? [] : use === 'updrafts' && kind === 'checks' ? ctx.updrafts ?? [] : use === 'start' ? ctx.starts ?? [] : FIXED[use] ?? null;
  // Aufwinde (ab 2027) fragen immer gleich, damit die Frage zum Feuersturm passt.
  if (use === 'alignment' && ctx.upwinds) base.question = UPWIND_QUESTION;
  // „Bewusst später“ ist eine Liste aus der Feuer-Notiz; abgehakt heißt: jetzt dran.
  if (mode === 'weekReview' && use === 'later') base.question = LATER_QUESTION;
  // Ohne Zunder keine Aufgabe; angelegt wird sie nur, wenn Ruben es selbst anhakt.
  if (use === 'firstTask') {
    if (!ctx.zunder) return null;
    return { ...base, question: FIRST_TASK_QUESTION, kind, use, options: FIRST_TASK, suggestion: [] };
  }
  if (fixed) return fixed.length && (use !== 'goalStatus' || ctx.goal) ? { ...base, kind, use, options: fixed, suggestion: use === 'load' ? [] : (raw.suggestion ?? []).map(String).filter((id) => fixed.some((o) => o.id === id)).slice(0, kind === 'choice' ? 1 : 6) } : null;
  if (kind === 'timeslot') {
    if (mode === 'plan' && ctx.hasFlame) return null;
    if (mode === 'weekPlan' && (!ctx.days.includes(raw.date) || (raw.date === ctx.today && raw.from < ctx.now))) return null;
    if (!TIME.test(raw.from ?? '') || !TIME.test(raw.to ?? '') || minutesOf(raw.to) - minutesOf(raw.from) < 15) return null;
    const known = new Map(ctx.tasks.map((t) => [t.id, t]));
    const options = [...new Set([...(raw.suggestion ?? []), ...(raw.options ?? []).map((o) => o?.id)])].filter((id) => known.has(id)).slice(0, 5).map((id) => taskOption(known.get(id)));
    if (!options.length) return null;
    const day = mode === 'weekPlan' ? { date: raw.date, question: `${dayLabel(raw.date)}: ${base.question}` } : {};
    return { ...base, ...day, kind, use, options, suggestion: { from: raw.from, to: raw.to, task: options[0].id } };
  }
  if (use === 'energy') return { ...base, kind, use, min: 1, max: 10 };
  if (kind === 'scale') {
    const min = Number.isInteger(raw.min) ? raw.min : 1;
    const max = Number.isInteger(raw.max) ? raw.max : 5;
    return max > min && max - min <= 10 ? { ...base, kind, use, min, max } : null;
  }
  if (kind === 'text') return { ...base, kind, use };
  const seen = new Set();
  const steps = use === 'steps';
  const options = (raw.options ?? [])
    .map((o) => ({ id: String(o?.id ?? ''), text: sentences(o?.text, LIMIT.option), hint: sentences(o?.hint, LIMIT.hint), ...(steps ? { date: o?.date } : {}) }))
    .filter((o) => ID.test(o.id) && o.text && (!steps || ctx.days.includes(o.date)) && !seen.has(o.id) && seen.add(o.id))
    .slice(0, steps ? 10 : 6)
    .sort((a, b) => (steps ? a.date.localeCompare(b.date) : 0))
    .map((o) => (steps ? { ...o, step: o.text, text: `${dayLabel(o.date)}: ${o.text}` } : o));
  if (options.length < (kind === 'checks' ? 1 : 2)) return null;
  if (ownFirst(mode, use)) return { ...base, kind, use, options, suggestion: [], ownFirst: true };
  const suggestion = (raw.suggestion ?? []).map(String).filter((id) => seen.has(id) && options.some((o) => o.id === id)).slice(0, kind === 'choice' ? 1 : 10);
  return { ...base, kind, use, options, suggestion };
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Erste Lücke zwischen 9 und 18 Uhr mit 15 Minuten Abstand zu Terminen: am liebsten 90 Minuten,
 * sonst mindestens 60. `after` (HH:MM) lässt weg, was heute schon vorbei ist.
 */
export function freeGap(events, after = '09:00') {
  const busy = events.filter((e) => !e.allDay && e.from && e.to).map((e) => [minutesOf(e.from) - 15, minutesOf(e.to) + 15]).sort((a, b) => a[0] - b[0]);
  const gaps = [];
  let at = Math.max(9 * 60, Math.ceil(minutesOf(after) / 15) * 15);
  for (const [from, to] of [...busy, [18 * 60, 18 * 60]]) {
    const end = Math.min(from, 18 * 60);
    if (end - at >= 60) gaps.push([at, end]);
    at = Math.max(at, to);
  }
  const gap = gaps.find(([a, b]) => b - a >= 90) ?? gaps[0];
  return gap ? { from: hhmm(gap[0]), to: hhmm(Math.min(gap[1], gap[0] + 90)) } : null;
}

/** Bausteine, ohne die ein Bogen seinen Zweck verfehlt; zugleich der ganze Kurzbogen ohne Claude. */
function required(mode, ctx) {
  const text = (use, question) => ({ id: use, kind: 'text', use, question, reason: '' });
  if (mode === 'plan') {
    if (!ctx.tasks.length) return [];
    const options = ctx.tasks.slice(0, 5).map((t) => taskOption(t));
    return [
      sortBlock('tasks', ctx.tasks, { question: 'Was kommt an dem Tag dran?', reason: 'Die Reihenfolge gilt danach in Zunder.' }),
      ...(ctx.gap ? [{ id: 'flame', kind: 'timeslot', use: 'flame', question: 'Wann brennt die Flamme, und wofür?', reason: 'Die erste Lücke, die lang genug ist.', options, suggestion: { ...ctx.gap, task: options[0].id } }] : []),
    ];
  }
  if (mode === 'weekPlan') {
    return [
      text('goal', 'Fokus: Was ist am Ende der Woche anders?'),
      text('firstMove', 'Was ist der erste Zug?'),
      ...(ctx.goals.length ? [{ id: 'alignment', kind: 'choice', use: 'alignment', question: ctx.upwinds ? UPWIND_QUESTION : 'Auf welches Ziel zahlt das ein?', reason: '', options: ctx.goals, suggestion: [] }] : []),
      text('also', 'Was steht außerdem an?'),
      text('later', 'Was bleibt diese Woche bewusst liegen?'),
    ];
  }
  if (mode === 'weekReview') {
    return [
      ...(ctx.top.length ? [compareBlock(ctx.top, { question: 'Was ist aus den Schritten geworden?', reason: '', suggestion: ctx.top.filter((t) => t.done).map((t) => `${t.id}:reached`) })] : []),
      { id: 'different', kind: 'text', use: 'different', question: 'Was ist jetzt anders?', reason: ctx.goal ? `Fokus: ${ctx.goal}` : '' },
      { id: 'decision', kind: 'choice', use: 'decision', question: 'Weiter, ändern oder lassen?', reason: '', options: DECISIONS, suggestion: [] },
      text('area', 'Welcher Lebensbereich kommt zu kurz?'),
      ...(ctx.later?.length ? [{ id: 'later', kind: 'checks', use: 'later', question: LATER_QUESTION, reason: '', options: ctx.later, suggestion: [] }] : []),
      ...(ctx.deferred.length ? [sortBlock('deferred', ctx.deferred, { question: 'Schon mehrmals verschoben. Was soll damit geschehen?', reason: '' })] : []),
    ];
  }
  if (mode === 'stormPlan') {
    return [
      ...(ctx.starts?.length ? [{ id: 'start', kind: 'choice', use: 'start', question: 'Wann beginnt der Feuersturm?', reason: 'Zwölf Wochen ab diesem Montag.', options: ctx.starts, suggestion: [ctx.starts[0].id] }] : []),
      text('direction', 'Wohin geht der Feuersturm? „Bis Ende … will ich …, weil …“'),
      text('evidence', 'Woran sieht man es am Ende?'),
      text('updrafts', 'Welche drei bis fünf Aufwinde geben den Wochen ihren Ausgangspunkt? Einer je Zeile.'),
      text('travel', 'Welche Wochen bist du unterwegs oder im Dienst?'),
      text('also', 'Was läuft außerdem, ohne Ziel?'),
      text('later', 'Was kommt bewusst später?'),
      { id: 'load', kind: 'choice', use: 'load', question: LOAD_QUESTION.stormPlan, reason: '', options: LOAD, suggestion: [] },
      text('firstMove', 'Was ist der erste Zug?'),
      ...(ctx.zunder ? [{ id: 'firstTask', kind: 'checks', use: 'firstTask', question: FIRST_TASK_QUESTION, reason: '', options: FIRST_TASK, suggestion: [] }] : []),
    ];
  }
  if (mode === 'flightPlan') {
    return [
      text('course', 'Welchen Kurs nimmt der Flug? „In diesem Jahr geht es um …, weil …“'),
      text('q1', 'Worum geht es im ersten Feuersturm? (festgelegt)'),
      text('q2', 'Und im zweiten? (Vermutung)'),
      text('q3', 'Im dritten? (Vermutung)'),
      text('q4', 'Im vierten? (Vermutung)'),
      text('dates', 'Welche festen Termine hat das Jahr? Einer je Zeile.'),
      text('outside', 'Was bleibt in diesem Jahr bewusst draußen?'),
      { id: 'load', kind: 'choice', use: 'load', question: LOAD_QUESTION.flightPlan, reason: '', options: LOAD, suggestion: [] },
    ];
  }
  if (RITUAL_QUESTIONS[mode]) {
    return [
      ...(ctx.top.length ? [compareBlock(ctx.top, { question: 'Was ist aus den Zielen geworden?', reason: '' })] : []),
      ...Object.entries(RITUAL_QUESTIONS[mode]).flatMap(([use, question]) =>
        use === 'energy' ? [{ id: use, kind: 'scale', use, question, reason: '', min: 1, max: 10 }]
          : use === 'updrafts' ? (ctx.updrafts?.length ? [{ id: use, kind: 'checks', use, question, reason: '', options: ctx.updrafts, suggestion: [] }] : [])
            : [text(use, question)]),
    ];
  }
  if (mode === 'free') return [text('note', 'Möchtest du etwas festhalten?')];
  return [
    ...(ctx.top.length ? [compareBlock(ctx.top, { question: 'Was ist aus den ersten drei geworden?', reason: '', suggestion: ctx.top.filter((t) => t.done).map((t) => `${t.id}:reached`) })] : []),
    ...(ctx.leftover.length ? [sortBlock('leftover', ctx.leftover, { question: 'Wohin mit dem, was offen ist?', reason: '' })] : []),
    text('good', 'Was lief gut?'),
    text('blocked', 'Was hat gebremst?'),
    text('tomorrow', 'Was steht morgen an?'),
  ];
}

/** Prüft, was Claude liefert, und ergänzt fehlende Pflichtbausteine. */
export function cleanSheet(raw, mode, ctx) {
  const uses = new Set();
  const ids = new Set();
  const blocks = [];
  const add = (b) => {
    if (!b) return;
    const sameDay = b.use === 'flame' && mode === 'weekPlan' ? blocks.filter((x) => x.use === 'flame') : null;
    if (sameDay ? sameDay.length >= MAX_FLAMES || sameDay.some((x) => x.date === b.date) : b.use !== 'note' && uses.has(b.use)) return;
    let id = b.id;
    for (let n = 2; ids.has(id); n += 1) id = `${b.id}-${n}`;
    ids.add(id);
    uses.add(b.use);
    blocks.push({ ...b, id });
  };
  for (const b of Array.isArray(raw?.blocks) ? raw.blocks : []) add(cleanBlock(b, mode, ctx));
  const must = mode === 'free' ? [] : required(mode, ctx).filter((b) => !uses.has(b.use));
  // Freie Fragen weichen den Pflichtbausteinen, nie umgekehrt.
  while (blocks.length + must.length > MAX_BLOCKS[mode]) {
    const i = blocks.findLastIndex((b) => b.use === 'note');
    if (i === -1) break;
    blocks.splice(i, 1);
  }
  must.forEach(add);
  return { situation: sentences(raw?.situation, LIMIT.situation), blocks: blocks.length ? blocks : required(mode, ctx) };
}

export const fallbackSheet = (mode, ctx) => ({ situation: '', blocks: required(mode, ctx) });

/**
 * Mittwochs im Morgenbogen: Stimmt der Fokus der Woche noch? Der Server setzt den Baustein, nicht
 * Claude. „Ja, weiter“ ändert nichts, ein eigener Satz wird der neue Fokus (`focus` in apply.js).
 */
export const FOCUS_KEEP = [{ id: 'keep', text: 'Ja, weiter' }];
export function withFocus({ situation, blocks }, goal) {
  const focus = { id: 'focus', kind: 'choice', use: 'focus', question: 'Stimmt der Fokus noch?', reason: sentences(goal, LIMIT.reason), options: FOCUS_KEEP, suggestion: [], placeholder: 'Neuer Fokus' };
  return { situation, blocks: [focus, ...blocks.map((b) => (b.id === focus.id ? { ...b, id: `${b.id}-2` } : b))] };
}

/**
 * Antworten der App gegen die Bausteine prüfen. Nur bestätigte Felder zählen (`confirmed`):
 * Ein Vorschlag, den niemand angetippt hat, ist keine Antwort. Unbekanntes fällt weg.
 */
export function cleanAnswers(raw, blocks) {
  const out = {};
  for (const b of blocks) {
    const a = raw?.[b.id];
    if (!a || a.confirmed !== true) continue;
    const v = a.value ?? {};
    const known = new Set((b.options ?? []).map((o) => o.id));
    if (b.kind === 'text') {
      const text = String(v.text ?? '').trim().slice(0, 5000);
      if (text) out[b.id] = { text };
    } else if (b.kind === 'scale') {
      if (Number.isInteger(v.number) && v.number >= b.min && v.number <= b.max) out[b.id] = { number: v.number };
    } else if (b.kind === 'choice') {
      const own = String(v.text ?? '').trim().slice(0, 1000);
      if (own) out[b.id] = { text: own };
      else if (known.has(v.option)) out[b.id] = { option: v.option };
    } else if (b.kind === 'checks') {
      out[b.id] = { options: [...new Set(v.options ?? [])].filter((id) => known.has(id)) };
    } else if (b.kind === 'timeslot') {
      if (v.none === true) out[b.id] = { none: true };
      else if (TIME.test(v.from ?? '') && TIME.test(v.to ?? '') && minutesOf(v.to) > minutesOf(v.from) && known.has(v.task)) out[b.id] = { from: v.from, to: v.to, task: v.task };
    } else {
      // sort: Fach → IDs in Reihenfolge; compare: ID → Ergebnis.
      const buckets = new Set(b.buckets.map((x) => x.id));
      if (b.kind === 'compare') {
        const items = Object.fromEntries(Object.entries(v.items ?? {}).filter(([id, r]) => known.has(id) && buckets.has(r)));
        if (Object.keys(items).length) out[b.id] = { items };
      } else {
        const left = new Set(known);
        const sorted = Object.fromEntries([...buckets].map((k) => [k, (Array.isArray(v.buckets?.[k]) ? v.buckets[k] : []).filter((id) => left.delete(id))]));
        out[b.id] = { buckets: sorted };
      }
    }
  }
  return out;
}

/**
 * Freitext zu jeder Frage (Ruben, 2026-12-27): Neben Optionen, Skala oder Zeitfenster darf immer ein
 * eigener Satz stehen. Er gilt auch, wenn der Baustein selbst nicht bestätigt ist, und ändert nichts
 * an dem, was die Antwort bewirkt; er landet in den Notizen und bei Claude. Textbausteine sind schon
 * Freitext, eine Auswahl hat ihren eigenen Satz.
 */
export const hasRemark = (b) => b.kind !== 'text' && b.kind !== 'choice';

export function cleanRemarks(raw, blocks) {
  const out = {};
  for (const b of blocks) {
    const text = hasRemark(b) ? String(raw?.[b.id]?.value?.remark ?? '').trim().slice(0, 2000) : '';
    if (text) out[b.id] = text;
  }
  return out;
}

/**
 * Zwecke, deren Antwort in der Notiz eine Liste wird. Als checks ist der Freitext dort ein Feld für
 * weitere Punkte (VCP-168): je Zeile ein Punkt, hinter den angehakten, statt einer Zeile in den Notizen.
 */
export const LIST_USES = ['also', 'later', 'travel'];
export const takesItems = (b) => b.kind === 'checks' && LIST_USES.includes(b.use);
/** Weitere Punkte aus dem Freitext eines Listen-Bausteins; eigene Aufzählungszeichen fallen weg. */
export const extraItems = (remark) => String(remark ?? '').split('\n').map((l) => line(l.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, ''))).filter(Boolean);

/** Antwort samt Freitext, für Claude. */
export function fullAnswer(b, v, remark) {
  const text = answerText(b, v);
  return remark ? [text, `Dazu: ${remark}`].filter(Boolean).join(' – ') : text;
}

/** Freitexte als Notizzeilen; `skip` nennt Zwecke, deren Antwort schon samt Freitext dasteht. */
export const remarkLines = (sheet, skip = []) => sheet.blocks.filter((b) => sheet.remarks?.[b.id] && !skip.includes(b.use))
  .map((b) => `- ${plain(b.question)} ${plain(sheet.remarks[b.id]).replace(/\s*\n\s*/g, ' ')}`);

/**
 * Fremder oder von Claude geschriebener Text für eine Notiz: Termintitel kommen auch aus
 * Einladungen. Ohne Links, Einbettungen, HTML und Code, damit die Notiz beim Öffnen nichts lädt.
 * Die Zeichen werden ersetzt statt maskiert, weil nicht jeder Leser Backslashes beachtet.
 */
const INERT = { '[': '(', ']': ')', '<': '‹', '>': '›', '`': '’', '\\': '/' };
export const plain = (text) => line(text, 2000).replace(/[\\[\]<>`]/g, (c) => INERT[c]);

/** Antwort als lesbarer Text; `clean` für die Texte der Optionen, Selbstgeschriebenes bleibt. */
export function answerText(b, v, clean = (t) => t) {
  const name = (id) => clean(b.options?.find((o) => o.id === id)?.text ?? id);
  if (!v) return '';
  if (v.none) return 'keine';
  if (v.text) return v.text;
  if (v.number !== undefined) return `${v.number} von ${b.max}`;
  if (v.option) return name(v.option);
  if (v.options) return v.options.map(name).join(', ') || 'nichts davon';
  if (v.from) return `${v.from}–${v.to} ${name(v.task)}`;
  if (v.items) return Object.entries(v.items).map(([id, r]) => `${name(id)}: ${RESULTS.find((x) => x.id === r).text}`).join('; ');
  if (v.buckets) return b.buckets.filter((k) => v.buckets[k.id]?.length).map((k) => `${k.text}: ${v.buckets[k.id].map(name).join(', ')}`).join('; ');
  return '';
}
