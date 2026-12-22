import { ActionError } from '../cockpit/actions.js';
import { addDays, localDate } from '../cockpit/week.js';
import { CAPTURE_ID } from '../capture/router.js';
import { line } from './blocks.js';
import { sortRequest, sortSchema } from './prompts.js';

/**
 * Eingang: Gesprochenes und Getipptes. Erst sichern, dann einordnen. Jeder Eintrag zeigt, wo er
 * liegt, und lässt sich umlenken. Was Claude nicht sicher zuordnet, bleibt offen stehen.
 *
 * Zustände: `sorting` (wird eingeordnet), `filed` (liegt am Ziel), `open` (wartet auf eine
 * Entscheidung), `answer` (gehört in einen offenen Bogen, die App übernimmt es), `removed`.
 */

export const TARGETS = ['task', 'note', 'moment'];
const PREFIX = 'eingang:';
const KEEP_DAYS = 30;
const TIMEOUT_MS = 60_000;
const MAX_TEXT = 10_000;

export function createInbox({ state, sheets, claude, capture, editor, zunder, settings, now = () => new Date(), logger = console }) {
  const queues = new Map();
  const today = () => localDate(now(), settings.get().tz);
  const get = (id) => state.get(PREFIX + id);
  const save = (item) => (state.set(PREFIX + item.id, item), item);

  /** Je Eintrag läuft immer nur eins. */
  function enqueue(id, job) {
    const run = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(job);
    queues.set(id, run);
    run.catch((err) => logger.warn?.(`Eingang: ${err.message}`)).finally(() => queues.get(id) === run && queues.delete(id));
    return run;
  }

  const view = ({ id, text, at, state: s, target, where, url, path, answer, error }) => ({ id, text, at, state: s, target: target ?? null, where: where ?? null, url: url ?? null, path: path ?? null, answer: answer ?? null, error: error ?? null });

  /** Legt den Eintrag am Ziel ab. Jede Ablage hat eine eigene ID, damit eine Wiederholung nichts verdoppelt. */
  async function file(item, target, hint = {}) {
    const ref = item.moves ? `${item.id}.${item.moves}` : item.id;
    const text = item.text.replace(/^\s*!\s*/, '');
    if (target === 'moment') {
      const { path } = await sheets.jot({ text, cid: ref, at: item.at });
      return { target, ref, path, where: 'Tagesnotiz' };
    }
    if (target === 'note') {
      // Ein unsichtbares Zeichen hält `>` am Anfang davon ab, als Artikel zu gelten.
      const r = await capture({ text: /^\s*>/.test(text) ? `\u200b${text}` : text, captureId: ref });
      let content = null;
      editor.holds({ path: r.path, same: (t) => ((content = t), true) });
      return { target, ref, path: r.path, content, where: 'Notiz im Vault' };
    }
    const due = /^\d{4}-\d{2}-\d{2}$/.test(hint.due ?? '') && hint.due >= today() ? ` ${hint.due.split('-').reverse().join('.')}` : '';
    const title = line(hint.title, 200);
    const r = await capture({ text: `! ${text}`, title: title ? `${title}${due}` : null, captureId: ref });
    return { target, ref, task: r.id, url: r.url ?? r.link ?? null, where: ['Aufgabe', r.dueLabel, r.location?.name].filter(Boolean).join(' · ') };
  }

  /** Nimmt die Ablage zurück; was seitdem geändert wurde, bleibt stehen. */
  async function unfile(item) {
    // Eine Antwort steht nur im Entwurf auf dem Gerät und lässt sich dort ändern.
    if (item.state !== 'filed' || item.target === 'answer') return;
    if (item.target === 'moment') return void sheets.unjot(item.ref);
    if (item.target === 'note') {
      if (!editor.holds({ path: item.path, same: (t) => t === item.content })) throw new ActionError('Die Notiz wurde seitdem geändert oder verschoben und bleibt, wo sie ist', 409);
      editor.remove({ path: item.path, unchanged: (t) => t === item.content });
      return;
    }
    const task = await zunder()?.getTask(item.task);
    if (['done', 'dropped'].includes(task?.status)) throw new ActionError('Die Aufgabe ist in Zunder schon abgeschlossen', 409);
    if (!task) throw new ActionError('Die Aufgabe ist in Zunder nicht zu finden', 409);
    await zunder().setStatus(item.task, 'dropped');
  }

  const bare = ({ id, text, at, moves = 0 }) => ({ id, text, at, moves });

  async function place(item, target, hint) {
    try {
      return save({ ...bare(item), state: 'filed', ...(await file(item, target, hint)) });
    } catch (err) {
      return save({ ...bare(item), state: 'open', wanted: target, error: line(err.message, 300) });
    }
  }

  async function sort(item) {
    if (item.wanted) return place(item, item.wanted);
    // Ohne eingeschaltete Bögen oder Claude bleibt es beim bisherigen Weg: eine Notiz.
    if (!settings.get().sheet.enabled || !claude.available()) return place(item, 'note');
    const questions = sheets.openQuestions();
    let r;
    try {
      r = await claude.write({ ...sortRequest({ text: item.text, at: item.at, today: today(), questions }), schema: sortSchema, timeoutMs: TIMEOUT_MS });
    } catch (err) {
      logger.warn?.(`Eingang: nicht eingeordnet: ${err.message}`);
      return save({ ...bare(item), state: 'open', error: 'Claude war nicht erreichbar' });
    }
    const question = r?.target === 'answer' ? questions.find((q) => q.id === r.question) : null;
    if (r?.sure && question) return save({ ...bare(item), state: 'answer', where: line(question.question, 200), answer: { sheet: question.sheet, block: question.block } });
    if (r?.sure && TARGETS.includes(r.target)) return place(item, r.target, r);
    return save({ ...bare(item), state: 'open' });
  }

  const start = (id) => enqueue(id, async () => {
    const item = get(id);
    if (item?.state === 'sorting') await sort(item);
  });

  function prune() {
    const old = addDays(today(), -KEEP_DAYS);
    for (const key of state.keys(PREFIX)) {
      const item = state.get(key);
      if (['filed', 'removed'].includes(item.state) && item.at.slice(0, 10) < old) state.delete(key);
    }
  }

  const change = (id, job) => enqueue(id, async () => {
    const item = get(id);
    if (!item || item.state === 'removed') throw new ActionError('Diesen Eintrag gibt es nicht mehr', 404);
    return view(await job(item));
  });

  return {
    /** Nimmt einen Eintrag an. Dieselbe `cid` noch einmal ändert nichts. Eingeordnet wird danach. */
    add({ text, cid, at, target = null }) {
      const body = String(text ?? '').trim();
      if (!body) throw new ActionError('Der Text ist leer');
      if (body.length > MAX_TEXT) throw new ActionError(`Der Text ist zu lang (höchstens ${MAX_TEXT} Zeichen)`);
      if (!CAPTURE_ID.test(String(cid ?? '')) || String(cid).length > 100) throw new ActionError('Ungültige Capture-ID');
      const known = get(cid);
      if (known) return view(known);
      const time = new Date(at ?? NaN);
      const when = Number.isNaN(time.getTime()) || time > now() ? now() : time;
      const wanted = TARGETS.includes(target) ? target : /^\s*!/.test(body) ? 'task' : null;
      prune();
      const item = save({ id: cid, text: body, at: when.toISOString(), moves: 0, state: 'sorting', ...(wanted ? { wanted } : {}) });
      start(cid);
      return view(item);
    },

    /** Was offen ist, dazu die Ablagen des gezeigten Tages; neueste zuerst. */
    list(date) {
      const { tz } = settings.get();
      return state.keys(PREFIX).map((k) => state.get(k))
        .filter((i) => i.state !== 'removed' && (i.state === 'filed' ? localDate(new Date(i.at), tz) === date : date === today()))
        .sort((a, b) => b.at.localeCompare(a.at)).map(view);
    },

    /** Ein anderes Ziel: erst dort zurücknehmen, dann neu ablegen. Misslingt das Neue, bleibt der Text offen stehen. */
    move(id, target) {
      if (!TARGETS.includes(target)) throw new ActionError('Dieses Ziel gibt es nicht');
      return change(id, async (item) => {
        if (item.state === 'filed' && item.target === target) return item;
        await unfile(item);
        // Vor der neuen Ablage merken: Nach einem Abbruch darf die alte nicht als bestehend gelten.
        const next = save({ ...bare(item), moves: item.moves + 1, state: 'sorting', wanted: target });
        return place(next, target);
      });
    },

    /** Nimmt den Eintrag ganz zurück. */
    remove: (id) => change(id, async (item) => {
      await unfile(item);
      return save({ ...bare(item), state: 'removed' });
    }),

    /** Die App hat den Text in den offenen Bogen übernommen. */
    taken: (id) => change(id, (item) => (item.state === 'answer' ? save({ ...bare(item), state: 'filed', target: 'answer', where: item.where }) : item)),

    /** Nach einem Neustart: angenommene, noch nicht eingeordnete Einträge. */
    resume() {
      for (const key of state.keys(PREFIX)) if (state.get(key).state === 'sorting') start(key.slice(PREFIX.length));
    },

    idle: () => Promise.allSettled([...queues.values()]),
  };
}
