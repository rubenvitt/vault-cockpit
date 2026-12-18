/** Vorher/Nachher einer Seite als Zeilenvergleich für die Träume-Seite. */
import { diffLines } from '../sync/server/merge.js';
import { esc } from '../web/layout.js';

const CONTEXT = 3;
// Myers hält O(d²) Zustand: für eine Seitenansicht reicht weniger als beim Sync-Merge.
const MAX_EDITS = 1000;
const TOO_MANY = '<p class="meta">Zu viele Änderungen für einen Vergleich.</p>';
const SAME = '<p class="meta">Keine Unterschiede.</p>';

const lines = (text) => {
  if (!text) return [];
  const out = text.split(/\r?\n/);
  if (out.at(-1) === '') out.pop();
  return out;
};
const row = (cls, text) => `<li class="${cls}">${esc(text)}</li>`;

/**
 * `<ol class="diff">` mit `del`/`add`/`ctx`-Zeilen; unveränderte Blöcke über 6 Zeilen
 * schrumpfen auf je 3 Zeilen um die Änderung und eine `gap`-Zeile.
 * `before === null`: neue Seite, `now === null`: Seite fehlt jetzt.
 */
export function diffHtml(before, now, { maxEdits = MAX_EDITS } = {}) {
  const a = lines(before);
  const b = lines(now);
  // Ganz neu oder ganz weg ohne Myers: eine lange neue Seite ist keine „zu große Änderung“.
  const hunks = !a.length || !b.length ? [{ aStart: 0, aEnd: a.length, bStart: 0, bEnd: b.length }] : diffLines(a, b, maxEdits);
  if (!hunks) return TOO_MANY;
  if (!hunks.length || (!a.length && !b.length)) return SAME;

  const out = [];
  const same = (from, to, hasPrev, hasNext) => {
    const len = to - from;
    const head = hasPrev ? CONTEXT : 0;
    const tail = hasNext ? CONTEXT : 0;
    if (len <= 2 * CONTEXT || len <= head + tail) {
      for (let i = from; i < to; i++) out.push(row('ctx', a[i]));
      return;
    }
    for (let i = from; i < from + head; i++) out.push(row('ctx', a[i]));
    out.push(row('gap', `… ${len - head - tail} unveränderte Zeilen`));
    for (let i = to - tail; i < to; i++) out.push(row('ctx', a[i]));
  };
  let ai = 0;
  hunks.forEach((h, n) => {
    same(ai, h.aStart, n > 0, true);
    for (let i = h.aStart; i < h.aEnd; i++) out.push(row('del', a[i]));
    for (let j = h.bStart; j < h.bEnd; j++) out.push(row('add', b[j]));
    ai = h.aEnd;
  });
  same(ai, a.length, true, false);
  return `<ol class="diff">${out.join('')}</ol>`;
}
