import { findFeuer } from './feuer.js';
import { describeWeek, weekOf } from './week.js';

/**
 * Fokus der Woche nach Zunder (VCP-166).
 *
 * Der Fokus der laufenden Woche ist der erste Absatz unter „## Feuer-Ziel“ in
 * der Feuer-Notiz der Woche (`findFeuer`). Zunder zeigt ihn am Mac in „Heute“
 * an, bearbeitet wird er nur hier bzw. in Obsidian. Dieses Modul schiebt ihn
 * mit dem Zunder-Werkzeug `set_week_focus` hinüber: beim Start, nach
 * Änderungen am Index (auch aus Obsidian), zeitgesteuert und beim
 * Wochenwechsel. Gesendet wird nur, wenn sich der Stand (Woche, Text, Link)
 * gegenüber dem zuletzt erfolgreich geschobenen ändert oder ein neuer
 * Zunder-Zugang gilt. Ohne Fokus geht `text: null` (Zunder blendet die Zeile
 * aus).
 *
 * Ohne Zunder-Zugang passiert nichts. Kennt ein älterer Zunder das Werkzeug
 * nicht oder ist er nicht erreichbar, gibt es eine Warnung je Fehlerserie und
 * einen neuen Versuch in der nächsten Runde; Fehler verlassen das Modul nie.
 */

/** Zunder nimmt höchstens 500 Zeichen. */
export const MAX_FOCUS_CHARS = 500;

/** Markdown eines Absatzes als schlichter Text, eine Zeile, höchstens 500 Zeichen. */
export function plainFocus(markdown) {
  const text = String(markdown ?? '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|==|~~)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  return text.length > MAX_FOCUS_CHARS ? `${text.slice(0, MAX_FOCUS_CHARS - 1)}…` : text;
}

/**
 * @param {object} o
 * @param o.index      Vault-Index (`notesOfType`, `getNote`, optional `onChange`)
 * @param o.settings   Cockpit-Einstellungen (`get().tz`)
 * @param o.zunder     () => Zunder-Client oder null
 * @param o.publicUrl  öffentliche Adresse der Laterne (für den Link zur Woche)
 * @param o.policy     optional: Notizen in ausgeschlossenen oder vertraulichen Ordnern gehen nicht hinaus
 */
export function createWeekFocusPush({ index, settings, zunder, publicUrl = null, policy = null, now = () => new Date(), logger = console, debounceMs = 2000 }) {
  const base = publicUrl ? String(publicUrl).replace(/\/+$/, '') : null;
  let last = null; // { client, key } des zuletzt erfolgreich geschobenen Stands
  let warned = false;
  let running = null;
  let again = false;
  let weekTimer = null;
  let weekTimerAt = null;
  let changeTimer = null;
  let interval = null;
  let unsubscribe = null;

  /** Was jetzt in Zunder stehen soll. */
  function wanted() {
    const { tz } = settings.get();
    const week = describeWeek(weekOf(now(), tz), tz);
    const feuer = findFeuer(index, week, { current: true });
    const hidden = feuer && policy && (policy.isExcluded(feuer.path) || policy.sensitivityOf(feuer.path));
    const text = feuer && !hidden ? plainFocus(feuer.goal) : null;
    const url = text && base ? `${base}/?woche=${week.id}` : null;
    return { week, args: { week: week.id, text, ...(url ? { url } : {}) } };
  }

  /** Weckt die Runde pünktlich zum Wochenwechsel (Montag 0:00 Ortszeit). */
  function armWeekTimer(week) {
    if (!interval) return; // nur nach start()
    const at = week.end.getTime();
    if (weekTimerAt === at) return;
    clearTimeout(weekTimer);
    weekTimerAt = at;
    // setTimeout hält höchstens ~24,8 Tage; eine Woche passt immer.
    weekTimer = setTimeout(() => void round(), Math.max(0, at - now().getTime()) + 1000);
    weekTimer.unref?.();
  }

  async function once() {
    const client = zunder();
    if (!client) return { status: 'unconfigured' };
    let target;
    try {
      target = wanted();
    } catch (err) {
      logger.warn(`Fokus der Woche: Feuer-Notiz nicht lesbar: ${err.message}`);
      return { status: 'error', error: err.message };
    }
    armWeekTimer(target.week);
    const key = JSON.stringify(target.args);
    if (last && last.client === client && last.key === key) return { status: 'unchanged', ...target.args };
    try {
      await client.setWeekFocus(target.args);
    } catch (err) {
      if (!warned) logger.warn(`Fokus der Woche: Zunder nimmt ihn nicht an (${err.message}), nächster Versuch später`);
      warned = true;
      return { status: 'error', error: err.message };
    }
    if (warned) logger.log?.('Fokus der Woche: Zunder nimmt ihn wieder an');
    warned = false;
    last = { client, key };
    return { status: 'sent', ...target.args };
  }

  /** Eine Runde; läuft schon eine, folgt genau eine weitere danach. */
  function round() {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let result;
      do {
        again = false;
        result = await once().catch((err) => ({ status: 'error', error: err.message }));
      } while (again);
      return result;
    })().finally(() => (running = null));
    return running;
  }

  return {
    round,

    /** Start: gleich eine Runde, dann alle `intervalMs`, nach Index-Änderungen und zum Wochenwechsel. */
    start({ intervalMs = 10 * 60_000 } = {}) {
      if (interval) return;
      interval = setInterval(() => void round(), intervalMs);
      interval.unref?.();
      unsubscribe = index.onChange?.(() => {
        clearTimeout(changeTimer);
        changeTimer = setTimeout(() => void round(), debounceMs);
        changeTimer.unref?.();
      });
      void round();
    },

    stop() {
      clearInterval(interval);
      clearTimeout(weekTimer);
      clearTimeout(changeTimer);
      interval = weekTimer = weekTimerAt = changeTimer = null;
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
