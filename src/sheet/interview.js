import { cleanBlock, fullAnswer, LIMIT, sentences, sheetSchema, USES } from './blocks.js';

/**
 * Interview: Die größeren Bögen (Woche, Rituale) laufen Abschnitt für Abschnitt. Der Leitfaden je
 * Art legt fest, welche Zwecke (`use`) drankommen und in welcher Reihenfolge; Claude bereitet beim
 * Erstellen wie bisher alle Bausteine vor. Ist ein Abschnitt beantwortet, überarbeitet Claude im
 * Hintergrund den nächsten mit diesen Antworten und entscheidet dabei, wie viele Abschnitte es
 * noch braucht: Lässt eine Antwort Wichtiges offen, kommt vorher ein Abschnitt mit Nachfragen
 * (`more`, höchstens zwei solche je Bogen); ist der übernächste kurz oder schon halb beantwortet,
 * fallen beide zusammen (`join`). Wie viel gleichzeitig dasteht, entscheidet Claude auch
 * (`groups`): Kann eine Antwort die nächste Frage verändern, kommen sie in getrennte Abschnitte,
 * und der spätere wird nach der Antwort noch einmal angepasst (Ruben, 2026-12-28). Kein Zweck
 * des Leitfadens fällt dabei weg.
 * Kommt die Überarbeitung nicht oder zu spät, bleibt der vorbereitete Abschnitt.
 * Die Zwecke bleiben dieselben; was beim Absenden eingetragen wird (apply.js), ändert sich nicht.
 * Eine App ohne Interview zeigt einfach alle Bausteine auf einer Seite.
 */
export const STEPS = {
  // Erst der Beleg, dann die Entscheidung, die auf ihm aufbaut.
  weekReview: [['results', 'outputs', 'different'], ['decision', 'area'], ['later', 'deferred', 'note']],
  weekPlan: [['goal', 'alignment'], ['firstMove', 'steps', 'flame'], ['also', 'later', 'note']],
  stormReview: [['results', 'led', 'updrafts'], ['different', 'learned'], ['course', 'next', 'note']],
  ashes: [['energy', 'moment'], ['learned', 'keep', 'letGo'], ['recovery', 'avoid', 'outlook']],
  eraReview: [['real'], ['notMore', 'reachable'], ['course', 'note']],
  // Woran man den Sturm erkennt, hängt an der Richtung: erst die Richtung allein.
  // Ob es zu viel ist, lässt sich erst sagen, wenn der Rahmen steht (VCP-170).
  stormPlan: [['start', 'direction'], ['evidence', 'updrafts', 'travel'], ['also', 'later'], ['load', 'firstMove', 'firstTask', 'note']],
  flightPlan: [['course'], ['q1', 'q2', 'q3', 'q4'], ['dates', 'outside'], ['load', 'note']],
};
export const INTERVIEW_KINDS = Object.keys(STEPS);

/** Bausteine auf Abschnitte verteilt (IDs), in der Reihenfolge des Bogens; leere Abschnitte fallen weg. */
export function stepsOf(kind, blocks) {
  const plan = STEPS[kind];
  const out = plan.map(() => []);
  for (const b of blocks) {
    const at = plan.findIndex((uses) => uses.includes(b.use));
    out[at === -1 ? plan.length - 1 : at].push(b.id);
  }
  // Im Abschnitt in der Reihenfolge des Leitfadens; Nachfragen und Unbekanntes zuletzt.
  const rank = (id, uses) => {
    const i = uses.indexOf(blocks.find((b) => b.id === id).use);
    return i === -1 ? uses.length : i;
  };
  return out.map((ids, n) => ids.map((id, i) => [id, rank(id, plan[n]), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([id]) => id)).filter((ids) => ids.length);
}

export const startInterview = (kind, blocks) => ({ steps: stepsOf(kind, blocks), at: 0, bridges: {}, refining: null, refined: [], added: 0 });

/** Abschnitte mit Nachfragen, die Claude je Bogen einschieben darf, und Nachfragen je Abschnitt. */
export const MAX_ADDED = 2;
export const MAX_MORE = 2;
/** Mehr Bausteine fasst ein zusammengelegter Abschnitt nicht. */
export const MAX_JOINED = 6;
/** In so viele Abschnitte teilt Claude die gelieferten Bausteine höchstens. */
export const MAX_GROUPS = 4;

/**
 * Claudes Aufteilung (`groups`, Listen von IDs) über `fresh`: Jeder Baustein steht genau einmal,
 * nicht Eingeteiltes kommt zum letzten Abschnitt; ohne brauchbare Aufteilung ein Abschnitt.
 */
export function groupsOf(raw, fresh) {
  const known = new Set(fresh.map((b) => b.id));
  const seen = new Set();
  const groups = (Array.isArray(raw) ? raw : []).slice(0, MAX_GROUPS)
    .map((g) => (Array.isArray(g) ? g : []).map(String).filter((id) => known.has(id) && !seen.has(id) && seen.add(id)))
    .filter((g) => g.length);
  const rest = fresh.map((b) => b.id).filter((id) => !seen.has(id));
  if (!groups.length) return [fresh.map((b) => b.id)];
  if (rest.length) groups[groups.length - 1].push(...rest);
  return groups;
}

/**
 * Was Claude für Abschnitt `n` liefert, gegen die vorbereiteten Bausteine prüfen: Jeder Zweck
 * bleibt (fehlt er, gilt der alte Baustein), bekannte Zwecke behalten ihre ID, dazu höchstens eine
 * Nachfrage (`note`), wo der Bogen sie kennt (`room`: wie viele).
 */
export function cleanStep(raw, kind, ctx, old, taken, room = 1) {
  const fresh = [];
  const ids = new Set(taken);
  const byUse = new Map(old.map((b) => [b.use, b]));
  const done = new Set();
  let notes = old.filter((b) => b.use === 'note').length;
  for (const r of Array.isArray(raw?.blocks) ? raw.blocks : []) {
    const use = String(r?.use ?? '');
    const prev = byUse.get(use);
    const extra = use === 'note' && !prev && USES[kind].note && notes < room;
    if ((!prev && !extra) || done.has(use)) continue;
    const b = cleanBlock({ ...r, ...(prev ? { id: prev.id } : {}), ...(prev?.date ? { date: prev.date } : {}) }, kind, ctx);
    if (!b) continue;
    if (prev) {
      done.add(use);
      fresh.push({ ...b, id: prev.id });
    } else {
      let id = b.id;
      for (let k = 2; ids.has(id); k += 1) id = `${b.id}-${k}`;
      ids.add(id);
      notes += 1;
      fresh.push({ ...b, id });
    }
  }
  // Was Claude nicht wieder liefert, bleibt wie vorbereitet, an seiner Stelle.
  const kept = old.map((b) => fresh.find((f) => f.id === b.id) ?? b);
  return [...kept, ...fresh.filter((f) => !old.some((b) => b.id === f.id))];
}

const REFINE = [
  'Der Bogen läuft als Interview, Abschnitt für Abschnitt. Ruben hat die bisherigen Abschnitte beantwortet (`answered`, nur was er beantwortet hat). Überarbeite jetzt den nächsten Abschnitt (`next`), damit er an seine Antworten anknüpft. Die Regeln oben gelten weiter, auch: eigener Satz zuerst, nichts vorformulieren, wo Ruben selbst schreibt.',
  '- Liefere für jeden Baustein aus `next` einen mit demselben `id` und `use`. Die Art darf wechseln, wenn der Zweck sie erlaubt, etwa checks mit Punkten aus seinen Antworten statt text.',
  '- Knüpf an, aber verenge nicht: Nur was wirklich von seinen Antworten abhängt, richtet sich nach ihnen. Fragen nach dem Rahmen (was außerdem läuft, was später kommt, Termine) gelten weiter dem ganzen Leben, nicht nur dem Thema, das er zuletzt genannt hat.',
  '- Schärfe die Fragen mit seinen Worten. Bilde Optionen aus dem, was er geschrieben hat, und lass weg, was seine Antworten schon erledigt haben. Wiederhole keine Frage, die er schon beantwortet hat.',
  '- Du entscheidest, wie viele Abschnitte es noch braucht. Der Leitfaden bleibt: Jeder Zweck aus `next`, `after` und `later` kommt dran, in dieser Reihenfolge.',
  '- `more`: Lässt eine Antwort etwas offen, das für den Rest des Bogens wirklich zählt, stell bis zu zwei Nachfragen mit `use` note; sie kommen als eigener Abschnitt vor `next`. Frag nach, statt zu raten, aber nicht aus Gewohnheit: Meist bleibt `more` leer. Leer auch, wenn `canAsk` false ist.',
  '- `join`: true, wenn `after` so kurz ist oder durch seine Antworten schon so weit geklärt, dass es mit `next` in einen Abschnitt passt (zusammen höchstens sechs Bausteine). Dann liefere auch für jeden Baustein aus `after` einen mit demselben `id` und `use`. Sonst false.',
  '- `groups`: Entscheide, wie viel gleichzeitig dasteht. Teile die Bausteine, die du lieferst (aus `next`, mit `join` auch aus `after`), als Listen ihrer `id` in Abschnitte, in der Reihenfolge des Leitfadens. Kann die Antwort auf eine Frage eine spätere verändern (etwa die Richtung, bevor es darum geht, woran man sie erkennt), trenne sie: Der spätere Abschnitt wird nach der Antwort noch einmal angepasst. Fragen, die nichts voneinander wissen müssen, stehen zusammen. Höchstens vier Abschnitte; meist reicht einer.',
  '- `later` nennt die Zwecke der Abschnitte danach; nimm ihnen nichts vorweg.',
  '- Jede Frage hat in der App ein Feld für eigene Worte (`remark` in `answered` als „Dazu: …“). Was Ruben dort schreibt, wiegt so viel wie seine Wahl.',
  '- `bridge`: ein Satz, wie dieser Abschnitt an seine Antworten anknüpft, etwa „Du nennst zweimal die Abende, darum geht es jetzt.“ Kein Lob, nicht nacherzählen. Leer, wenn nichts zu sagen ist.',
];

/** Auftrag für Abschnitt `n`: der ursprüngliche Auftrag, dazu die Antworten bis hierher. */
export function refineRequest(sheet, n) {
  const { steps, added = 0 } = sheet.interview;
  const blockOf = new Map(sheet.blocks.map((b) => [b.id, b]));
  const answered = steps.slice(0, n).flat().map((id) => blockOf.get(id)).filter((b) => sheet.draft?.[b.id] || sheet.remarks?.[b.id])
    .map((b) => ({ question: b.question, answer: fullAnswer(b, sheet.draft?.[b.id], sheet.remarks?.[b.id]) }));
  const strip = ({ id, kind, use, question, reason, options, suggestion, date, from, to, min, max }) => ({ id, kind, use, question, reason, options, suggestion, date, from, to, min, max });
  const base = sheetSchema(sheet.kind);
  return {
    system: [sheet.prep.system, '', ...REFINE].join('\n'),
    prompt: 'Überarbeite aus den Daten auf stdin den nächsten Abschnitt im verlangten Format.',
    input: JSON.stringify({
      ...JSON.parse(sheet.prep.input),
      situation: sheet.situation,
      answered,
      next: steps[n].map((id) => strip(blockOf.get(id))),
      after: (steps[n + 1] ?? []).map((id) => strip(blockOf.get(id))),
      later: steps.slice(n + 2).flat().map((id) => blockOf.get(id)?.use),
      canAsk: Boolean(USES[sheet.kind].note) && added < MAX_ADDED,
    }),
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['bridge', 'blocks', 'more', 'join', 'groups'],
      properties: { bridge: { type: 'string' }, blocks: base.properties.blocks, more: base.properties.blocks, join: { type: 'boolean' }, groups: { type: 'array', items: { type: 'array', items: { type: 'string' } } } },
    },
  };
}

export const bridgeOf = (raw) => sentences(raw?.bridge, LIMIT.bridge);

/**
 * Claudes Überarbeitung von Abschnitt `n` einsetzen: Bausteine und Abschnitte neu, Überleitung
 * dazu. Zusammengelegt wird nur, was Ruben noch nicht beantwortet hat. Ändert `sheet` selbst.
 */
export function applyRefinement(sheet, n, raw) {
  const iv = sheet.interview;
  const answered = (ids) => ids.some((b) => sheet.draft?.[b] || sheet.remarks?.[b]);
  const ids = iv.steps[n] ?? [];
  if (!ids.length || answered(ids)) return false;
  const after = iv.steps[n + 1] ?? [];
  const join = raw?.join === true && after.length > 0 && !answered(after) && ids.length + after.length <= MAX_JOINED;
  const group = join ? [...ids, ...after] : ids;
  const blockOf = (id) => sheet.blocks.find((x) => x.id === id);
  const old = group.map(blockOf).filter(Boolean);
  const fresh = cleanStep(raw, sheet.kind, sheet.prep.ctx, old, sheet.blocks.map((b) => b.id), 0);
  const canAsk = USES[sheet.kind].note && (iv.added ?? 0) < MAX_ADDED;
  const more = canAsk && Array.isArray(raw?.more)
    ? cleanStep({ blocks: raw.more.filter((b) => b?.use === 'note').slice(0, MAX_MORE) }, sheet.kind, sheet.prep.ctx, [], [...sheet.blocks.map((b) => b.id), ...fresh.map((b) => b.id)], MAX_MORE)
    : [];
  const groups = groupsOf(raw?.groups, fresh);
  const ordered = groups.flat().map((id) => fresh.find((b) => b.id === id));
  const at = sheet.blocks.findIndex((b) => group.includes(b.id));
  const rest = sheet.blocks.filter((b) => !group.includes(b.id));
  const before = sheet.blocks.slice(0, Math.max(at, 0)).filter((b) => !group.includes(b.id)).length;
  sheet.blocks = [...rest.slice(0, before), ...more, ...ordered, ...rest.slice(before)];
  // Nur der erste neue Abschnitt gilt als angepasst; die abgetrennten passt Claude nach der Antwort an.
  iv.steps.splice(n, join ? 2 : 1, ...(more.length ? [more.map((b) => b.id)] : []), ...groups);
  const bridge = bridgeOf(raw);
  if (bridge) iv.bridges[n] = bridge;
  iv.refined.push(n);
  if (more.length) {
    iv.added = (iv.added ?? 0) + 1;
    // Der Abschnitt nach den Nachfragen ist schon überarbeitet.
    iv.refined.push(n + 1);
  }
  return true;
}
