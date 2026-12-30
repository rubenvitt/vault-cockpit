import { randomUUID } from 'node:crypto';
import { ActionError } from '../cockpit/actions.js';
import { addDays, localDate, zonedParts } from '../cockpit/week.js';
import { CAPTURE_ID } from '../capture/router.js';
import { cleanAnswers, cleanRemarks, cleanSheet, fullAnswer, LIMIT, sentences, fallbackSheet, freeGap, line, plain, sheetSchema, withFocus } from './blocks.js';
import { createApplier, H, planEntries } from './apply.js';
import { clock, sectionText } from './collect.js';
import { createRequest, evaluateRequest, evaluationSchema, ritualRequest, weekRequest } from './prompts.js';
import { createRitualCollector, PLAN_KINDS, RITUAL_KINDS } from './ritual.js';
import { sheetId } from './store.js';
import { createWeekCollector, mondayOf, WEEK_KINDS, weekTargets } from './week.js';
import { applyRefinement, INTERVIEW_KINDS, refineRequest, startInterview } from './interview.js';

/**
 * Bögen: erstellen (Server sammelt, Claude wählt Bausteine), ausfüllen (App), eintragen (Server)
 * und auswerten (Claude). Fällt Claude aus, gibt es einen festen Kurzbogen, und eingetragen wird
 * trotzdem: Die Auswertung ist nie Bedingung.
 */

const KINDS = ['plan', 'review'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMEOUT_MS = 3 * 60_000;
const HISTORY = 6;

export function createSheets({ store, collector, claude, editor, settings, zunder, state, flameCalendar = () => null, now = () => new Date(), logger = console }) {
  const weeks = createWeekCollector({ index: collector.index, collector, settings, zunder, now });
  const isWeek = (kind) => WEEK_KINDS.includes(kind);
  const rituals = createRitualCollector({ index: collector.index });
  const isRitual = (kind) => RITUAL_KINDS.includes(kind);
  const applier = createApplier({ collector, editor, settings, zunder, flameCalendar, now });
  // Je Bogen läuft immer nur eins; ein zweiter Auftrag wartet auf den ersten.
  const queues = new Map();
  // Überarbeitungen im Interview laufen neben der Warteschlange, damit Absenden nicht auf Claude wartet.
  const refining = new Set();
  const today = () => localDate(now(), settings.get().tz);
  const stamp = () => now().toISOString();

  function enqueue(id, job) {
    const run = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(job);
    queues.set(id, run);
    run.catch((err) => logger.warn?.(`Bogen ${id}: ${err.message}`)).finally(() => queues.get(id) === run && queues.delete(id));
    return run;
  }
  const checkOn = () => {
    if (!settings.get().sheet.enabled) throw new ActionError('Der Tagesbogen ist ausgeschaltet (Einstellungen → Tagesbogen)', 503);
  };
  const checkDate = (date) => {
    if (!DATE.test(String(date)) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new ActionError('Ungültiges Datum');
    if (date < addDays(today(), -7) || date > addDays(today(), 7)) throw new ActionError('Bögen gibt es für eine Woche vor und zurück');
    return date;
  };
  const sheetOrFail = (id) => {
    const sheet = store.get(id);
    if (!sheet) throw new ActionError('Diesen Bogen gibt es nicht', 404);
    return sheet;
  };

  /** Bogen, wie ihn die App sieht: ohne Vorher-Stände und interne Aufträge. */
  function view(sheet) {
    if (!sheet) return null;
    const { id, date, kind, revision, free, state, createdAt, source, situation, blocks, answers, submittedAt, evaluation } = sheet;
    return {
      id, date, kind, revision, free, state, createdAt, source, situation, blocks, answers, submittedAt,
      // Interview: Abschnitte, wie weit Ruben ist, Claudes Überleitungen und die Antworten bis hierher.
      interview: sheet.interview ? { steps: sheet.interview.steps, at: sheet.interview.at, bridges: sheet.interview.bridges, refining: sheet.interview.refining } : null,
      draft: sheet.interview ? sheet.draft ?? {} : null,
      remarks: sheet.remarks ?? {},
      sources: sheet.day?.sources ?? {},
      events: sheet.day?.events ?? [],
      entries: sheet.entries.map((e) => ({ id: e.id, kind: e.kind, title: e.title, state: e.state, message: e.error ?? e.after?.hint ?? null, path: e.before?.path ?? null })),
      evaluation: evaluation ?? null,
      evaluationError: sheet.evaluationError ?? null,
    };
  }

  function isFree(date) {
    const sheet = store.get(sheetId(date, 'plan')) ?? store.get(sheetId(date, 'review'));
    return sheet ? sheet.free : collector.isRest(date);
  }

  /** Steht für den Tag schon eine Flamme, etwa aus der Wochenplanung? */
  const hasFlame = (day) => day.events.some((e) => e.title.startsWith('🕯️')) || day.tasks.some((t) => t.flame && t.plannedOn === day.date);

  /** Lücke für die Flamme; ohne gelesenen Kalender keine, montags erst am Nachmittag. */
  function gapOf(day) {
    if (!day.sources.calendar?.ok || hasFlame(day)) return null;
    const monday = new Date(`${day.date}T00:00:00Z`).getUTCDay() === 1;
    const after = [monday ? '12:00' : '09:00', ...(day.date === today() ? [clock(now(), settings.get().tz)] : [])].sort().at(-1);
    return freeGap(day.events, after);
  }

  async function build({ id, date, kind, free, revision }) {
    const mode = free ? 'free' : kind;
    const day = await collector.day(date, { free });
    const log = mode === 'review' ? await collector.log(date, day.sources) : null;
    const plan = mode === 'review' ? store.get(sheetId(date, 'plan')) : null;
    const top = mode === 'review' ? topOf(plan, day) : [];
    const sheet = { id, date, kind, revision, free, state: 'open', createdAt: stamp(), day, log, top, answers: {}, entries: [], submittedAt: null, evaluation: null };
    const ctx = { tasks: day.tasks, leftover: day.tasks.filter((t) => !top.some((x) => x.id === t.id && x.done)), top, gap: gapOf(day), hasFlame: hasFlame(day) };
    let made = null;
    if (claude.available()) {
      const recent = free ? [] : store.recent(date, HISTORY);
      const previous = collector.noteOf(addDays(date, -1));
      const notes = {
        previous: { review: sectionText(previous, H.review).slice(0, 4000) },
        today: sectionText(collector.noteOf(date), H.notes).slice(0, 6000),
        // Mehr Basis: Was die letzten Tage geschehen ist, damit nicht jeder Bogen gleich beginnt.
        lastDays: collector.lastDays(date, free ? 5 : 3),
        ...(free ? { rest: collector.restText(date).slice(0, 4000), earlier: earlierFree(date) } : {}),
      };
      try {
        made = cleanSheet(await claude.write({ ...createRequest(mode, { sheet, recent, notes, now: sheet.date === today() ? clock(now(), settings.get().tz) : null }), schema: sheetSchema(mode), timeoutMs: TIMEOUT_MS }), mode, ctx);
      } catch (err) {
        logger.warn?.(`Bogen ${id}: Claude hat keinen Bogen geliefert, Kurzbogen: ${err.message}`);
      }
    }
    const blocks = made ?? fallbackSheet(mode, ctx);
    return { ...sheet, source: made ? 'claude' : 'short', ...(mode === 'plan' && askFocus(day) ? withFocus(blocks, day.goal) : blocks) };
  }

  /** Fragen und Antworten der letzten freien Tage: Daran knüpft der nächste an, statt sich zu wiederholen. */
  const earlierFree = (date) => store.recent(date, 12).filter((s) => s.free).slice(0, 4).map((s) => ({
    date: s.date,
    kind: s.kind,
    asked: s.blocks.map((b) => ({ question: b.question, answer: fullAnswer(b, s.answers[b.id], s.remarks?.[b.id]) || null })),
  }));

  /** Mittwochs fragt der Morgenbogen, ob der Fokus noch stimmt; nur, wenn die Woche einen hat. Das Datum ist schon in `tz`. */
  const askFocus = (day) => new Date(`${day.date}T00:00:00Z`).getUTCDay() === 3 && Boolean(day.goal && day.feuer);

  async function buildWeek({ id, date, kind, revision }) {
    const { day, week, top = [], material } = await weeks.collect(kind, date);
    const sheet = { id, date, kind, revision, free: false, state: 'open', createdAt: stamp(), day, week, log: null, top, answers: {}, entries: [], submittedAt: null, evaluation: null };
    const ctx = { tasks: day.tasks, deferred: day.tasks, top, goal: day.goal, later: week.later ?? [], goals: week.goals ?? [], upwinds: Boolean(week.upwinds), days: week.days ?? [], today: today(), now: clock(now(), settings.get().tz) };
    const req = weekRequest(kind, { sheet, material, recent: store.recent(date, HISTORY, { week: true }), today: today(), now: ctx.now });
    let made = null;
    if (claude.available()) {
      try {
        made = cleanSheet(await claude.write({ ...req, schema: sheetSchema(kind), timeoutMs: TIMEOUT_MS }), kind, ctx);
      } catch (err) {
        logger.warn?.(`Bogen ${id}: Claude hat keinen Bogen geliefert, Kurzbogen: ${err.message}`);
      }
    }
    return withInterview({ ...sheet, source: made ? 'claude' : 'short', ...(made ?? fallbackSheet(kind, ctx)) }, req, ctx);
  }

  /**
   * Termine für eine Planung: was einmal oder zweimal vorkommt, ohne Wochenroutine. Höchstens so
   * viele, dass Claude sie noch überblickt.
   */
  async function planEvents(kind, ritual, sources) {
    const [from, days] = kind === 'stormPlan' ? [ritual.starts[0].id, 14 * 7 + 14] : [`${ritual.year}-01-01`, 366];
    const all = await collector.read(sources, 'calendar', () => collector.events(from, days), []);
    const count = new Map();
    for (const e of all) count.set(e.title, (count.get(e.title) ?? 0) + 1);
    return all.filter((e) => count.get(e.title) <= 2).slice(0, 200).map(({ title, date, allDay, from: start, location }) => ({ title, date, allDay, from: start, location }));
  }

  async function buildRitual({ id, target, revision }) {
    const { kind, date } = target;
    const { ritual, top, material } = rituals.collect(target, today());
    const sources = {};
    if (PLAN_KINDS.includes(kind)) material.events = await planEvents(kind, ritual, sources);
    // Die Tage seit dem Ende dessen, worum es geht (höchstens zwei Wochen), sonst die letzte Woche.
    material.lastDays = collector.lastDays(today(), ritual.end && ritual.end < today() ? 14 : 7, { after: ritual.end && ritual.end < today() ? addDays(ritual.end, -1) : null });
    // `free`: Aschezeit und Planungen werden nicht ausgewertet.
    const sheet = { id, date, kind, revision, free: kind === 'ashes' || PLAN_KINDS.includes(kind), state: 'open', createdAt: stamp(), day: { date, goal: null, events: [], tasks: [], sources }, ritual, log: null, top, answers: {}, entries: [], submittedAt: null, evaluation: null };
    // Der Beginn eines Feuersturms steht fest, deshalb keine Auswahl (`starts` leer).
    const ctx = { top, updrafts: ritual.updrafts ?? [], starts: [], zunder: kind === 'stormPlan' && Boolean(zunder()) };
    const req = ritualRequest(kind, { sheet, material, today: today() });
    let made = null;
    if (claude.available()) {
      try {
        made = cleanSheet(await claude.write({ ...req, schema: sheetSchema(kind), timeoutMs: TIMEOUT_MS }), kind, ctx);
      } catch (err) {
        logger.warn?.(`Bogen ${id}: Claude hat keinen Bogen geliefert, Kurzbogen: ${err.message}`);
      }
    }
    return withInterview({ ...sheet, source: made ? 'claude' : 'short', ...(made ?? fallbackSheet(kind, ctx)) }, req, ctx);
  }

  /**
   * Größere Bögen laufen als Interview. `prep` behält den Auftrag und den Rahmen fürs Prüfen, damit
   * Claude spätere Abschnitte mit denselben Daten überarbeiten kann; die App sieht ihn nie.
   */
  /** Freitexte: Was die App für diese Bausteine schickt, ersetzt den Stand auf dem Server. */
  function remarksOf(sheet, raw, blocks) {
    const sent = new Set(blocks.filter((b) => raw && Object.hasOwn(raw, b.id)).map((b) => b.id));
    const kept = Object.fromEntries(Object.entries(sheet.remarks ?? {}).filter(([b]) => !sent.has(b)));
    return { ...kept, ...cleanRemarks(raw, blocks) };
  }

  function withInterview(sheet, req, ctx) {
    if (!INTERVIEW_KINDS.includes(sheet.kind)) return sheet;
    return { ...sheet, interview: startInterview(sheet.kind, sheet.blocks), draft: {}, prep: { system: req.system, input: req.input, ctx } };
  }

  /**
   * Überarbeitet Abschnitt `n` im Hintergrund. Eingesetzt wird nur, solange der Bogen offen ist und
   * Ruben in diesem Abschnitt noch nichts beantwortet hat; sonst bleibt der vorbereitete.
   */
  async function refine(id, n, revision) {
    let raw = null;
    try {
      const sheet = store.get(id);
      raw = await claude.write({ ...refineRequest(sheet, n), timeoutMs: TIMEOUT_MS });
    } catch (err) {
      logger.warn?.(`Bogen ${id}: Abschnitt ${n + 1} nicht überarbeitet: ${err.message}`);
    }
    await enqueue(id, async () => {
      const sheet = store.get(id);
      if (!sheet?.interview || sheet.revision !== revision || sheet.interview.refining !== n) return;
      sheet.interview.refining = null;
      if (raw && !sheet.submittedAt) applyRefinement(sheet, n, raw);
      store.save(sheet);
    });
  }

  /** Zwischen Vorbereiten und Abschicken vergehen Tage: Datum und Kennzahlen gelten vom Abschicken. */
  function refreshRitual(sheet) {
    sheet.ritual.today = today();
    try {
      const target = rituals.due(today()).find((r) => sheetId(r.date, r.kind) === sheet.id);
      if (target) sheet.ritual = rituals.collect(target, today()).ritual;
    } catch (err) {
      logger.warn?.(`Bogen ${sheet.id}: Kennzahlen vom Vorbereiten, ${err.message}`);
    }
  }

  /**
   * Große Rituale, die heute anstehen, und abgeschickte noch zwei Tage zum Nachlesen. Ist das
   * Ritual woanders erledigt worden, verschwindet der vorbereitete Bogen.
   */
  /** Rituale, die auch eine App von vor 2027 zeichnen kann. */
  const LEGACY_RITUALS = ['stormReview', 'ashes', 'cycleRetro'];

  function currentRituals() {
    return rituals.due(today()).map(({ kind, date, title, ok }) => {
      const id = sheetId(date, kind);
      return { kind, date, title, ok, busy: queues.has(id), sheet: view(store.get(id)) };
    }).filter(({ ok, sheet }) => ok || (sheet?.submittedAt && (sheet.state !== 'done' || sheet.entries.some((e) => e.state === 'failed') || localDate(new Date(sheet.submittedAt), settings.get().tz) >= addDays(today(), -2))));
  }

  /** Wochenbögen, die an diesem Tag dran sind; der Sonntag schaut schon auf die nächste Woche. */
  function weekly(date) {
    const targets = weekTargets(date);
    const state = Object.fromEntries(WEEK_KINDS.map((kind) => {
      const sheet = store.get(sheetId(targets[kind], kind));
      return [kind, { date: targets[kind], sheet: view(sheet), busy: queues.has(sheetId(targets[kind], kind)), ...(sheet ? { ok: true, hint: null } : weeks.possible(kind, targets[kind])) }];
    }));
    return { plan: state.weekPlan, review: state.weekReview };
  }

  /**
   * Am Wochenende vor der Woche (ab `AHEAD_FROM`, sonst am ersten Arbeitstag) den Rückblick
   * vorbereiten; die Planung erst, wenn seine Notiz steht. Freie Tage bleiben außen vor.
   */
  async function prepareWeek() {
    const at = today();
    if (collector.isRest(at)) return;
    const { plan, review } = weekly(at);
    if (review.ok && !review.sheet) return void (await create({ date: at, kind: 'weekReview' }));
    const note = review.sheet?.entries.find((e) => e.kind === 'weekNote');
    const reviewed = !review.sheet || (review.sheet.state === 'done' && note?.state !== 'failed');
    if (plan.ok && !plan.sheet && reviewed) await create({ date: at, kind: 'weekPlan' });
  }

  /** Die ersten drei des Tages: aus dem abgeschickten Plan, sonst aus der Reihenfolge in Zunder. */
  function topOf(plan, day) {
    const now = new Map([...day.done, ...day.tasks].map((t) => [t.id, t]));
    const block = plan?.submittedAt ? plan.blocks.find((b) => b.use === 'tasks') : null;
    const ids = plan?.entries.find((e) => e.kind === 'day')?.tasks;
    const list = block && ids ? ids.map((id) => now.get(id) ?? { id, title: block.options.find((o) => o.id === id)?.text, done: false }) : [...day.done, ...day.tasks];
    return list.filter((t) => t.title).slice(0, 3).map((t) => ({ id: t.id, title: t.title, done: Boolean(t.done) }));
  }

  /** Erstellt einen Bogen, wenn es noch keinen gibt oder `renew` ihn ersetzen soll. */
  function create({ date, kind, free = null, renew = false }) {
    checkOn();
    checkDate(date);
    if (!KINDS.includes(kind) && !isWeek(kind) && !isRitual(kind)) throw new ActionError('Diesen Bogen gibt es nicht');
    const target = isRitual(kind) ? rituals.due(today()).find((r) => r.kind === kind) : null;
    if (isRitual(kind) && !target) throw new ActionError('Dieses Ritual steht gerade nicht an', 409);
    const at = target?.date ?? (isWeek(kind) ? weekTargets(date)[kind] : date);
    const id = sheetId(at, kind);
    return enqueue(id, async () => {
      const old = store.get(id);
      if (old && !renew) return old;
      if (old?.submittedAt) throw new ActionError('Der Bogen ist schon abgeschickt', 409);
      const revision = (old?.revision ?? 0) + 1;
      if (isWeek(kind)) {
        const { ok, hint } = weeks.possible(kind, at);
        if (!ok) throw new ActionError(hint ?? (kind === 'weekPlan' ? 'Für diese Woche gibt es schon eine Feuer-Notiz' : 'Für diese Woche gibt es nichts abzuschließen'), 409);
      }
      if (target && !target.ok) throw new ActionError('Dazu gibt es schon eine Notiz', 409);
      const sheet = target ? await buildRitual({ id, target, revision }) : isWeek(kind) ? await buildWeek({ id, date: at, kind, revision }) : await build({ id, date, kind, free: free ?? isFree(date), revision });
      // Den alten Bogen erst weglegen, wenn der neue steht.
      if (old) store.archive(id);
      return store.save(sheet);
    });
  }

  async function evaluate(sheet) {
    if (sheet.free || !Object.keys(sheet.answers).length) return;
    if (!claude.available()) {
      sheet.evaluationError = 'Ohne Claude-Zugang keine Auswertung';
      return;
    }
    const answers = sheet.blocks.filter((b) => sheet.answers[b.id] || sheet.remarks?.[b.id]).map((b) => ({ question: b.question, answer: fullAnswer(b, sheet.answers[b.id], sheet.remarks?.[b.id]) }));
    let raw;
    try {
      raw = await claude.write({ ...evaluateRequest(sheet, { recent: store.recent(sheet.date, HISTORY, { week: !KINDS.includes(sheet.kind) }), answers }), schema: evaluationSchema, timeoutMs: TIMEOUT_MS });
    } catch (err) {
      sheet.evaluationError = line(err.message, 300);
      return;
    }
    if (!line(raw?.conclusion)) {
      sheet.evaluationError = 'Claude hat keine Auswertung geliefert';
      return;
    }
    const asked = sheet.evaluation?.question ?? null;
    const options = (raw.question?.options ?? []).map((o) => sentences(o, LIMIT.option)).filter(Boolean).slice(0, 4);
    const text = sentences(raw.question?.text, LIMIT.question);
    const score = sheet.kind === 'review' && Number.isInteger(raw.score) ? Math.min(10, Math.max(0, raw.score)) : null;
    sheet.evaluation = {
      conclusion: sentences(raw.conclusion, LIMIT.situation),
      patterns: (raw.patterns ?? []).map((p) => sentences(p, LIMIT.reason)).filter(Boolean).slice(0, 2),
      // Schon übernommene Vorschläge bleiben, damit ihre Einträge ihren Bezug behalten.
      tasks: [
        ...(sheet.evaluation?.tasks ?? []).filter((t) => t.entry),
        ...(raw.tasks ?? []).map((t) => ({ id: randomUUID().slice(0, 8), title: sentences(t?.title, LIMIT.option), reason: sentences(t?.reason, LIMIT.reason), entry: null })).filter((t) => t.title).slice(0, 3),
      ],
      score,
      scoreReason: score === null ? null : sentences(raw.scoreReason, LIMIT.reason),
      question: asked ?? (text && options.length >= 2 ? { text, options, answer: null } : null),
    };
    sheet.evaluationError = null;
    if (!['review', 'weekReview', ...RITUAL_KINDS].includes(sheet.kind)) return;
    const note = sheet.entries.find((e) => ['note', 'weekNote', 'ritualNote'].includes(e.kind));
    if (note?.state !== 'applied') return;
    // Ein früheres Fazit weicht dem neuen, sofern es noch unverändert dasteht.
    const old = sheet.entries.find((e) => e.kind === 'evaluation' && e.state === 'applied');
    if (old) {
      try {
        await applier.undo(sheet, old.id, () => store.save(sheet));
      } catch {
        return;
      }
    }
    if (sheet.kind !== 'review') {
      sheet.entries.push({ id: `evaluation-${sheet.entries.length + 1}`, kind: 'evaluation', title: 'Fazit in der Review-Notiz', state: 'pending', error: null, path: note.after.path, text: plain(sheet.evaluation.conclusion) });
      return;
    }
    const parts = [`### Fazit\n${plain(sheet.evaluation.conclusion)}`, ...(score === null ? [] : [`### Tages-Score\n**${score}/10** — ${plain(sheet.evaluation.scoreReason)}`])];
    sheet.entries.push({ id: `evaluation-${sheet.entries.length + 1}`, kind: 'evaluation', title: 'Fazit in der Tagesnotiz', state: 'pending', error: null, text: parts.join('\n\n') });
  }

  /** Antworten eintragen, dann auswerten. Setzt nach einem Abbruch dort fort, wo es stand. */
  async function process(id) {
    const sheet = store.get(id);
    if (!sheet?.submittedAt) return;
    const save = () => store.save(sheet);
    await applier.run(sheet, save);
    if (!sheet.evaluation || sheet.reevaluate) {
      await evaluate(sheet);
      sheet.reevaluate = false;
    }
    await applier.run({ ...sheet, entries: sheet.entries.filter((e) => e.kind === 'evaluation') }, save);
    sheet.state = 'done';
    save();
    if (sheet.kind === 'weekReview') void prepareWeek().catch((err) => logger.warn?.(`Wochenplanung: ${err.message}`));
  }

  const change = (id, fn) => enqueue(id, async () => {
    const sheet = sheetOrFail(id);
    if (!sheet.submittedAt) throw new ActionError('Der Bogen ist noch nicht abgeschickt', 409);
    await fn(sheet, () => store.save(sheet));
    return store.save(sheet);
  });
  /** Weiterarbeiten, ohne dass die App darauf wartet; Fehler stehen im Bogen oder im Log. */
  const inBackground = (id) => void enqueue(id, () => process(id)).catch(() => {});

  return {
    create: async (input) => view(await create(input)),

    get: (id) => view(sheetOrFail(id)),

    /** Phönix-Übersicht (Ära, Flug, Sturm mit Wochen, vergangene Stürme); auch ohne Tagesbogen. */
    phoenix: (date = null) => ({ ...collector.phoenix(checkDate(date ?? today())), today: today() }),

    /** Tagesansicht: was heute zählt, dazu die Bögen des Tages. */
    /** `kinds` = "2": Die App kennt die Rituale ab 2027; ältere Apps scheitern an unbekannten Arten. */
    async today(date = null, kinds = null) {
      checkOn();
      const at = checkDate(date ?? today());
      const free = isFree(at);
      const day = await collector.day(at, { free });
      const z = zunder();
      const url = (t) => ({ ...t, url: z?.taskUrl(t.id) ?? null });
      return {
        ...day, tasks: day.tasks.map(url), done: day.done.map(url),
        free, asOf: stamp(), today: today(), notePath: collector.noteOf(at) === null ? null : collector.notePath(at),
        zunderUrl: settings.get().zunder?.url ?? null,
        plan: view(store.get(sheetId(at, 'plan'))),
        review: view(store.get(sheetId(at, 'review'))),
        busy: KINDS.filter((k) => queues.has(sheetId(at, k))),
        // Am freien Tag bleibt auch die Woche außen vor.
        weekly: free ? null : weekly(at),
        rituals: at === today() ? currentRituals().filter((r) => kinds === '2' || LEGACY_RITUALS.includes(r.kind)) : [],
        reviewHour: settings.get().sheet.reviewHour,
      };
    },

    /**
     * Nimmt die Antworten an. Erst speichern, dann eintragen: Ab der Antwort an die App geht
     * nichts mehr verloren. Dieselbe `sendId` noch einmal ändert nichts.
     */
    async submit({ id, revision, answers, sendId }) {
      if (!/^[A-Za-z0-9-]{8,64}$/.test(String(sendId ?? ''))) throw new ActionError('Ungültige Sendungs-ID');
      const saved = await enqueue(id, async () => {
        const sheet = sheetOrFail(id);
        if (sheet.submittedAt) {
          if (sheet.sendId === sendId) return sheet;
          throw new ActionError('Der Bogen ist schon abgeschickt', 409);
        }
        // Etwa eine Zyklus-Retro von vor 2027: lesbar, aber nichts mehr einzutragen.
        if (!KINDS.includes(sheet.kind) && !isWeek(sheet.kind) && !isRitual(sheet.kind)) throw new ActionError('Diesen Bogen gibt es nicht mehr', 410);
        if (sheet.revision !== Number(revision)) throw new ActionError('Es gibt einen neueren Bogen. Deine Antworten sind noch auf dem Gerät.', 409);
        // Im Interview liegen frühere Abschnitte schon auf dem Server; was die App mitschickt, gilt.
        const clean = { ...(sheet.draft ?? {}), ...cleanAnswers(answers, sheet.blocks) };
        if (sheet.kind === 'weekPlan' && !sheet.blocks.some((b) => b.use === 'goal' && clean[b.id])) throw new ActionError('Es fehlt noch der Fokus: worum es diese Woche geht');
        if (sheet.kind === 'stormPlan' && !sheet.blocks.some((b) => b.use === 'direction' && clean[b.id])) throw new ActionError('Es fehlt noch die Richtung des Feuersturms');
        if (sheet.kind === 'flightPlan' && !sheet.blocks.some((b) => b.use === 'course' && clean[b.id])) throw new ActionError('Es fehlt noch der Kurs des Flugs');
        sheet.answers = clean;
        sheet.remarks = remarksOf(sheet, answers, sheet.blocks);
        sheet.sendId = sendId;
        sheet.submittedAt = stamp();
        sheet.state = 'working';
        if (isRitual(sheet.kind)) refreshRitual(sheet);
        sheet.entries = sheet.free && !isRitual(sheet.kind) && !Object.keys(sheet.answers).length && !Object.keys(sheet.remarks).length ? [] : planEntries(sheet);
        return store.save(sheet);
      });
      if (saved.state !== 'done') inBackground(id);
      return view(saved);
    },

    /**
     * Interview: Antworten eines Abschnitts sichern und den nächsten überarbeiten lassen. Ein
     * Abschnitt lässt sich noch einmal schicken (zurückblättern); spätere bleiben dabei, wie sie sind.
     */
    async step({ id, revision, step, answers }) {
      let next = null;
      const saved = await enqueue(id, async () => {
        const sheet = sheetOrFail(id);
        if (!sheet.interview) throw new ActionError('Dieser Bogen ist kein Interview', 409);
        if (sheet.submittedAt) throw new ActionError('Der Bogen ist schon abgeschickt', 409);
        if (sheet.revision !== Number(revision)) throw new ActionError('Es gibt einen neueren Bogen. Deine Antworten sind noch auf dem Gerät.', 409);
        const n = Number(step);
        const ids = sheet.interview.steps[n];
        if (!Number.isInteger(n) || !ids) throw new ActionError('Diesen Abschnitt gibt es nicht');
        const mine = sheet.blocks.filter((b) => ids.includes(b.id));
        const draft = Object.fromEntries(Object.entries(sheet.draft ?? {}).filter(([b]) => !ids.includes(b)));
        sheet.draft = { ...draft, ...cleanAnswers(answers, mine) };
        sheet.remarks = remarksOf(sheet, answers, mine);
        const first = sheet.interview.at <= n;
        sheet.interview.at = Math.max(sheet.interview.at, Math.min(n + 1, sheet.interview.steps.length));
        const following = sheet.interview.steps[n + 1];
        if (first && following && claude.available() && !sheet.interview.refined.includes(n + 1) && !following.some((b) => sheet.draft[b])) {
          sheet.interview.refining = n + 1;
          next = n + 1;
        }
        return store.save(sheet);
      });
      if (next !== null) {
        const run = refine(id, next, saved.revision).catch((err) => logger.warn?.(`Bogen ${id}: ${err.message}`));
        refining.add(run);
        void run.finally(() => refining.delete(run));
      }
      return view(saved);
    },

    /** Fehlgeschlagenes und eine ausgefallene Auswertung noch einmal versuchen. */
    async retry(id) {
      const sheet = await change(id, (s) => void (s.state = 'working'));
      inBackground(id);
      return view(sheet);
    },

    async answer(id, text) {
      const sheet = await change(id, (s) => {
        const q = s.evaluation?.question;
        const answer = line(text, 1000);
        if (!q || q.answer) throw new ActionError('Hier ist keine Rückfrage offen', 409);
        if (!answer) throw new ActionError('Die Antwort ist leer');
        q.answer = answer;
        s.reevaluate = true;
        s.state = 'working';
      });
      inBackground(id);
      return view(sheet);
    },

    async undo(id, entry) {
      return view(await change(id, async (s, save) => {
        try {
          const e = await applier.undo(s, entry, save);
          const task = s.evaluation?.tasks.find((t) => t.entry === e.id);
          if (task) task.entry = null;
        } catch (err) {
          throw err instanceof ActionError ? err : new ActionError(err.message, 409);
        }
      }));
    },

    /**
     * Erlebtes in die Tagesnotiz des Tages, an dem es erfasst wurde. `state` merkt sich die
     * Erfassungs-ID: Nachsenden legt nichts doppelt an, auch nach dem Zurücknehmen nicht.
     */
    async jot({ text, cid, at }) {
      checkOn();
      const body = String(text ?? '').trim().slice(0, 10_000);
      if (!body) throw new ActionError('Der Text ist leer');
      if (!CAPTURE_ID.test(String(cid ?? ''))) throw new ActionError('Ungültige Capture-ID');
      const key = `erlebtes:${cid}`;
      const known = state.get(key);
      if (known && !known.pending) return { ...known, duplicate: true };
      const time = new Date(at ?? NaN);
      const when = Number.isNaN(time.getTime()) || time > now() ? now() : time;
      const { tz } = settings.get();
      // Erst merken, dann schreiben: Nach einem Abbruch dazwischen steht die Zeile trotzdem nur einmal da.
      const jot = known ?? { ...applier.jotOf(localDate(when, tz), clock(when, tz), body), pending: true };
      state.set(key, jot);
      try {
        await applier.jot(jot, Boolean(known));
      } catch (err) {
        throw new ActionError(err.message, 409);
      }
      const { pending, ...done } = jot;
      state.set(key, done);
      return done;
    },

    /** Freitextfragen der offenen Bögen; Gesprochenes kann eine davon beantworten. */
    openQuestions() {
      const at = today();
      const targets = weekTargets(at);
      return [[at, 'plan'], [at, 'review'], ...WEEK_KINDS.map((kind) => [targets[kind], kind]), ...rituals.due(at).map((r) => [r.date, r.kind])]
        .map(([date, kind]) => store.get(sheetId(date, kind)))
        .filter((s) => s?.state === 'open')
        .flatMap((s) => s.blocks.filter((b) => b.kind === 'text').map((b) => ({ id: `${s.id}/${b.id}`, sheet: s.id, block: b.id, question: b.question })));
    },

    unjot(cid) {
      const known = state.get(`erlebtes:${cid}`);
      if (!known || known.pending || known.undone) throw new ActionError('Diesen Eintrag gibt es nicht mehr', 404);
      try {
        applier.unjot(known);
      } catch (err) {
        throw new ActionError(err.message, 409);
      }
      state.set(`erlebtes:${cid}`, { ...known, undone: true });
    },

    /** Übernimmt eine vorgeschlagene Aufgabe nach Zunder. */
    async accept(id, proposal) {
      return view(await change(id, async (s, save) => {
        const t = s.evaluation?.tasks.find((x) => x.id === proposal);
        if (!t) throw new ActionError('Diesen Vorschlag gibt es nicht', 404);
        if (t.entry && s.entries.find((e) => e.id === t.entry)?.state === 'applied') return;
        const entry = { id: `task-${s.entries.length + 1}`, kind: 'task', title: `Neue Aufgabe: ${t.title}`, state: 'pending', error: null, name: t.title, reason: t.reason, proposal };
        s.entries.push(entry);
        t.entry = entry.id;
        await applier.run({ ...s, entries: [entry] }, save);
      }));
    },

    /** Vorbereiten, was heute noch fehlt; alle zehn Minuten aus main.js. */
    async tick() {
      const { sheet, tz } = settings.get();
      if (!sheet.enabled) return;
      const { hour } = zonedParts(now(), tz);
      if (hour >= sheet.planHour) await prepareWeek();
      for (const [kind, from] of [['plan', sheet.planHour], ['review', sheet.reviewHour]]) {
        if (hour >= from && !store.get(sheetId(today(), kind))) await create({ date: today(), kind });
      }
      // Zuletzt und abgeschirmt: Eine unlesbare Notiz darf den Tag nicht aufhalten.
      if (hour < sheet.planHour) return;
      try {
        for (const target of rituals.due(today())) {
          const { kind, date, ok } = target;
          const old = ok ? store.get(sheetId(date, kind)) : null;
          if (ok && !old) await create({ date: today(), kind });
          // Eine Sturmplanung, die vor dem Flug entstand, kennt Kurs und Quartalsthema nicht: neu vorbereiten.
          else if (ok && kind === 'stormPlan' && !old.submittedAt && !old.ritual?.flight && rituals.collect(target, today()).ritual.flight) await create({ date: today(), kind, renew: true });
        }
      } catch (err) {
        logger.warn?.(`Großes Ritual: ${err.message}`);
      }
    },

    /** Nach einem Neustart: angefangene Bögen der letzten Tage zu Ende bringen. */
    resume() {
      for (let n = 0; n <= 3; n += 1) {
        for (const kind of KINDS) {
          const id = sheetId(addDays(today(), 1 - n), kind);
          if (store.get(id)?.state === 'working') inBackground(id);
        }
      }
      // Auch nach der Frist: Ein angefangenes Ritual soll nicht hängen bleiben.
      for (const s of store.ofKinds(RITUAL_KINDS)) if (s.state === 'working') inBackground(s.id);
      // Eine Überarbeitung, die der Neustart abgebrochen hat, kommt nicht mehr; der vorbereitete Abschnitt gilt.
      for (const s of store.ofKinds(INTERVIEW_KINDS)) if (s?.interview?.refining != null) store.save({ ...s, interview: { ...s.interview, refining: null } });
      for (const n of [-14, -7, 0, 7]) {
        for (const kind of WEEK_KINDS) {
          const id = sheetId(addDays(mondayOf(today()), n), kind);
          if (store.get(id)?.state === 'working') inBackground(id);
        }
      }
    },

    /** Wartet auf laufende Arbeit; für Tests und das Herunterfahren. */
    idle: async () => {
      await Promise.allSettled([...refining]);
      return Promise.allSettled([...queues.values()]);
    },
  };
}
