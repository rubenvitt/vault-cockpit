import { answerText, cleanBlock, line, sheetSchema, USES } from './blocks.js';

/**
 * Interview: Die größeren Bögen (Woche, Rituale) laufen Abschnitt für Abschnitt. Der Leitfaden je
 * Art legt fest, welche Zwecke (`use`) in welchem Abschnitt stehen; Claude bereitet beim Erstellen
 * wie bisher alle Bausteine vor. Ist ein Abschnitt beantwortet, überarbeitet Claude im Hintergrund
 * den nächsten mit diesen Antworten: Fragen schärfen, Optionen aus Rubens Worten, höchstens eine
 * Nachfrage. Kommt die Überarbeitung nicht oder zu spät, bleibt der vorbereitete Abschnitt.
 * Die Zwecke bleiben dieselben; was beim Absenden eingetragen wird (apply.js), ändert sich nicht.
 * Eine App ohne Interview zeigt einfach alle Bausteine auf einer Seite.
 */
export const STEPS = {
  weekReview: [['goalStatus', 'results', 'outputs'], ['deferred', 'good', 'blocked'], ['adjust', 'note']],
  weekPlan: [['goal', 'alignment'], ['firstMove', 'steps', 'flame'], ['also', 'later', 'note']],
  stormReview: [['results', 'led', 'updrafts'], ['different', 'learned'], ['course', 'next', 'note']],
  ashes: [['energy', 'moment'], ['learned', 'keep', 'letGo'], ['recovery', 'avoid', 'outlook']],
  eraReview: [['real'], ['notMore', 'reachable'], ['course', 'note']],
  stormPlan: [['start', 'direction', 'evidence'], ['updrafts', 'travel'], ['also', 'later', 'firstMove', 'note']],
  flightPlan: [['course'], ['q1', 'q2', 'q3', 'q4'], ['dates', 'outside', 'note']],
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

export const startInterview = (kind, blocks) => ({ steps: stepsOf(kind, blocks), at: 0, bridges: {}, refining: null, refined: [] });

/**
 * Was Claude für Abschnitt `n` liefert, gegen die vorbereiteten Bausteine prüfen: Jeder Zweck
 * bleibt (fehlt er, gilt der alte Baustein), bekannte Zwecke behalten ihre ID, dazu höchstens eine
 * Nachfrage (`note`), wo der Bogen sie kennt.
 */
export function cleanStep(raw, kind, ctx, old, taken) {
  const fresh = [];
  const ids = new Set(taken);
  const byUse = new Map(old.map((b) => [b.use, b]));
  const done = new Set();
  let notes = old.filter((b) => b.use === 'note').length;
  for (const r of Array.isArray(raw?.blocks) ? raw.blocks : []) {
    const use = String(r?.use ?? '');
    const prev = byUse.get(use);
    const extra = use === 'note' && !prev && USES[kind].note && notes < 1;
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
  '- Schärfe die Fragen mit seinen Worten. Bilde Optionen aus dem, was er geschrieben hat, und lass weg, was seine Antworten schon erledigt haben. Wiederhole keine Frage, die er schon beantwortet hat.',
  '- Höchstens eine zusätzliche Nachfrage mit `use` note, nur wenn eine Antwort etwas offen lässt, das für diesen Abschnitt zählt, und nur, wenn der Bogen note kennt. Sonst keine.',
  '- `later` nennt die Zwecke der Abschnitte danach; nimm ihnen nichts vorweg.',
  '- `bridge`: ein Satz, wie dieser Abschnitt an seine Antworten anknüpft, etwa „Du nennst zweimal die Abende, darum geht es jetzt.“ Kein Lob, nicht nacherzählen. Leer, wenn nichts zu sagen ist.',
];

/** Auftrag für Abschnitt `n`: der ursprüngliche Auftrag, dazu die Antworten bis hierher. */
export function refineRequest(sheet, n) {
  const { steps } = sheet.interview;
  const blockOf = new Map(sheet.blocks.map((b) => [b.id, b]));
  const answered = steps.slice(0, n).flat().map((id) => blockOf.get(id)).filter((b) => sheet.draft?.[b.id])
    .map((b) => ({ question: b.question, answer: answerText(b, sheet.draft[b.id]) }));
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
      later: steps.slice(n + 1).flat().map((id) => blockOf.get(id)?.use),
    }),
    schema: { type: 'object', additionalProperties: false, required: ['bridge', 'blocks'], properties: { bridge: { type: 'string' }, blocks: base.properties.blocks } },
  };
}

export const bridgeOf = (raw) => line(raw?.bridge, 300);
