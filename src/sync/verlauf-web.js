import { ActionError } from '../cockpit/actions.js';
import { esc, head, appHeader } from '../web/layout.js';
import { hidden, flashToast } from '../web/render.js';
import { diffHtml } from '../traum/diff-html.js';
import { SyncPathError } from './server/journal.js';

/**
 * Verlauf und Papierkorb des eigenen Syncs im Web-Cockpit (VCP-124),
 * eingebunden in src/web/http.js wie Träume und Dokumente:
 *
 * - `GET /verlauf?pfad=…`: alle Fassungen einer Datei, neueste zuerst, mit
 *   Unterschied zum Stand jetzt; „Wiederherstellen“ schreibt eine frühere
 *   Fassung zurück (der Stand davor bleibt im Verlauf).
 * - `GET /papierkorb`: gelöschte Dateien, deren letzte Fassung noch da ist;
 *   „Wiederherstellen“ legt sie wieder an, nie über eine neue Datei am selben Ort.
 * - `POST /aktion/verlauf/wiederherstellen` (`pfad`, `fassung`, `papierkorb=1`).
 *
 * Das Journal gibt es nur mit dem eigenen Sync oder im Schattenbetrieb
 * (`journal()` liefert sonst null). Vertrauliche und ausgeschlossene Pfade
 * zeigt die Seite nicht und holt sie nicht zurück, wie die Notizseite.
 * `onRestore(path)` meldet die zurückgeholte Datei an Index und Geräte.
 */

export const HISTORY_PAGE = '/verlauf';
export const TRASH_PAGE = '/papierkorb';
const RESTORE = '/aktion/verlauf/wiederherstellen';
/** Unterschied zu jetzt nur für so viele Fassungen (Myers kostet je Fassung). */
const DIFFS_SHOWN = 30;
/** Text bis zu dieser Größe wird angezeigt und verglichen. */
const MAX_TEXT = 512 * 1024;
const PREVIEW_LINES = 200;

export const historyHref = (path) => `${HISTORY_PAGE}?pfad=${encodeURIComponent(path)}`;
const noteHref = (path) => `/notiz?pfad=${encodeURIComponent(path)}`;

/** Inhalt als Text, wenn er so aussieht (kein NUL, nicht zu groß), sonst null. */
function asText(buf) {
  if (!buf || buf.length > MAX_TEXT || buf.includes(0)) return null;
  return buf.toString('utf8');
}

const kb = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function verlaufRoutes({ journal, policy = null, onRestore = () => {}, retentionDays = () => null, logger = console }) {
  const current = typeof journal === 'function' ? journal : () => journal;

  /** Was die Seite zeigen und zurückholen darf: wie die Notizseite nichts Vertrauliches oder Ausgeschlossenes. */
  const allowed = (path) => typeof path === 'string' && Boolean(path) && !(policy && (policy.isExcluded(path) || policy.sensitivityOf(path)));

  const shell = (title, ctx, inner) => `<!doctype html>
<html lang="de">
${head(title)}
<body class="page-verlauf">
${appHeader({ current: 'papierkorb', user: ctx.user })}
${inner}
<div class="toasts" aria-live="polite">${flashToast(ctx.flash, { write: ctx.write, back: ctx.write.back })}</div>
</body>
</html>`;

  const when = (ctx, iso) => new Date(iso).toLocaleString('de-DE', { timeZone: ctx.tz || 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' });
  const who = (device) => (device ? esc(device) : 'Server');
  const keepHint = () => {
    const days = retentionDays();
    return days > 0 ? `Frühere Fassungen bleiben ${days} Tage, dann räumt das Cockpit sie weg (Einstellungen → Sync).` : 'Frühere Fassungen bleiben, bis du die Aufbewahrung unter Einstellungen → Sync begrenzt.';
  };
  const off = (ctx, title) =>
    shell(
      title,
      ctx,
      `<div class="page-head"><div><h1>${esc(title)}</h1></div></div>
<main><section><p class="empty">Verlauf und Papierkorb gibt es mit dem eigenen Sync oder im Schattenbetrieb.</p><p class="meta">Einschalten unter <a href="/einstellungen#sync">Einstellungen → Sync</a>. Bis dahin bleibt die Versionshistorie von Obsidian Sync das Netz.</p></section></main>`,
    );

  const restoreForm = (ctx, path, hash, { trash = false, label = 'Wiederherstellen' } = {}) =>
    `<form method="post" action="${RESTORE}" class="act verlauf-restore">${hidden({ csrf: ctx.write.csrf, back: ctx.write.back, pfad: path, fassung: hash, ...(trash ? { papierkorb: '1' } : {}) })}<button type="submit" class="btn${trash ? ' primary' : ''}">${label}</button></form>`;

  function historyPage(ctx) {
    const j = current();
    const path = ctx.url.searchParams.get('pfad') ?? '';
    if (!j) return { html: off(ctx, 'Verlauf') };
    let list;
    try {
      list = allowed(path) ? j.history(path) : null;
    } catch (err) {
      if (!(err instanceof SyncPathError)) throw err;
      list = null;
    }
    if (!list?.length) {
      return {
        status: 404,
        html: shell('Verlauf', ctx, `<div class="page-head"><div><h1>Verlauf</h1><p class="meta">${esc(path)}</p></div><a href="${TRASH_PAGE}" class="btn quiet">Zum Papierkorb</a></div>
<main><section><p class="empty">Zu „${esc(path)}“ gibt es keinen Verlauf, oder sie liegt in einem vertraulichen oder ausgeschlossenen Ordner.</p></section></main>`),
      };
    }
    const name = path.split('/').pop();
    const isNote = path.toLowerCase().endsWith('.md');
    const now = list[0].current && list[0].hash ? asText(j.read(path)?.data ?? null) : null;
    const nowMissing = !list[0].hash;
    const rows = list.map((v, i) => {
      const badges = [v.current ? `<span class="pill ok">${v.hash ? 'jetzt' : 'gelöscht, jetzt'}</span>` : '', !v.hash && !v.current ? '<span class="pill off">gelöscht</span>' : ''].join('');
      let body = '';
      if (v.hash && !v.current) {
        if (!v.available) body = '<p class="meta">Diese Fassung ist nicht mehr da (zu groß für den Verlauf oder aufgeräumt).</p>';
        else if (i <= DIFFS_SHOWN) {
          const text = asText(j.blob(v.hash));
          if (text !== null && (now !== null || nowMissing)) body = `<details class="verlauf-diff"><summary>Unterschied zu jetzt</summary>${diffHtml(text, nowMissing ? null : now)}</details>`;
        }
      }
      const action = v.hash && !v.current && v.available ? restoreForm(ctx, path, v.hash, { trash: nowMissing }) : '';
      return `<li class="verlauf-item"><div class="verlauf-line"><span class="verlauf-when">${esc(when(ctx, v.at))}</span><span class="meta">${who(v.device)}${v.hash ? ` · ${kb(v.size)}` : ''}</span>${badges}${action}</div>${body}</li>`;
    });
    const back = isNote && !nowMissing ? `<a href="${esc(noteHref(path))}" class="btn quiet">← Zur Notiz</a>` : `<a href="${TRASH_PAGE}" class="btn quiet">Zum Papierkorb</a>`;
    return {
      html: shell(`Verlauf: ${name}`, ctx, `<div class="page-head"><div><h1>Verlauf: ${esc(name)}</h1><p class="meta">${esc(path)}</p></div>${back}</div>
<main>
<section>
  <p class="meta">Jede Fassung, die der Server gesehen hat, neueste zuerst. Wiederherstellen schreibt die Fassung zurück; der Stand davor bleibt hier im Verlauf. ${esc(keepHint())}</p>
  <ol class="verlauf-liste">${rows.join('')}</ol>
</section>
</main>`),
    };
  }

  function trashPage(ctx) {
    const j = current();
    if (!j) return { html: off(ctx, 'Papierkorb') };
    const items = j.trash().filter((t) => allowed(t.path));
    const row = (t) => {
      const text = asText(j.blob(t.hash));
      const preview = text === null ? '' : `<details class="verlauf-diff"><summary>Inhalt ansehen</summary><pre class="verlauf-text">${esc(text.split('\n').slice(0, PREVIEW_LINES).join('\n'))}${text.split('\n').length > PREVIEW_LINES ? '\n…' : ''}</pre></details>`;
      return `<li class="verlauf-item"><div class="verlauf-line"><span class="verlauf-path"><strong>${esc(t.path.split('/').pop())}</strong> <span class="meta">${esc(t.path)}</span></span><span class="meta">gelöscht ${esc(when(ctx, t.deletedAt))} · ${who(t.device)} · ${kb(t.size)} · <a href="${esc(historyHref(t.path))}">Verlauf</a></span>${restoreForm(ctx, t.path, t.hash, { trash: true })}</div>${preview}</li>`;
    };
    return {
      html: shell('Papierkorb', ctx, `<div class="page-head"><div><h1>Papierkorb</h1><p class="meta">Gelöschte Dateien aus dem Vault, zuletzt gelöschte zuerst</p></div></div>
<main>
<section>
  <p class="meta">Wiederherstellen legt die letzte Fassung wieder an ihren Ort; liegt dort inzwischen eine andere Datei, kommt sie als „(wiederhergestellt)“ daneben. ${esc(keepHint())}</p>
  ${items.length ? `<ul class="verlauf-liste">${items.map(row).join('')}</ul>` : '<p class="empty">Der Papierkorb ist leer.</p>'}
</section>
</main>`),
    };
  }

  async function restore(form) {
    const j = current();
    if (!j) throw new ActionError('Verlauf gibt es nur mit dem eigenen Sync (Einstellungen → Sync)', 409);
    const path = String(form.get('pfad') ?? '');
    const hash = String(form.get('fassung') ?? '');
    const trash = form.get('papierkorb') === '1';
    if (!allowed(path)) throw new ActionError('Diese Datei lässt sich hier nicht zurückholen', 404);
    let r;
    try {
      r = j.restore(path, hash, { keep: trash });
    } catch (err) {
      if (err instanceof SyncPathError) throw new ActionError(err.message, 400);
      logger.error?.(`Verlauf: ${path} nicht wiederhergestellt: ${err.message}`);
      throw new ActionError(`Nicht wiederhergestellt: ${err.message}`, 500);
    }
    if (!r.ok) {
      const why = { unknown: 'Diese Fassung gehört nicht zu der Datei', gone: 'Diese Fassung ist nicht mehr da', too_large: 'Die Datei ist zu groß', conflict: 'Kein freier Name zum Ablegen gefunden' }[r.reason] ?? 'Nicht wiederhergestellt';
      throw new ActionError(why, 409);
    }
    if (!r.unchanged) onRestore(r.path);
    const name = r.path.split('/').pop();
    const message = r.unchanged ? `„${name}“ ist schon in diesem Stand` : r.renamed ? `Wiederhergestellt als „${name}“` : `„${name}“ wiederhergestellt`;
    const link = r.path.toLowerCase().endsWith('.md') && allowed(r.path) ? { href: noteHref(r.path), label: 'Öffnen' } : null;
    return { message, link };
  }

  return {
    /** Ob es gerade ein Journal gibt (eigener Sync oder Schattenbetrieb). */
    available: () => Boolean(current()),
    pages: { [HISTORY_PAGE]: historyPage, [TRASH_PAGE]: trashPage },
    actions: { [RESTORE]: restore },
  };
}

export const VERLAUF_CSS = `
/* --- Verlauf und Papierkorb (VCP-124) --- */
.verlauf-liste { margin: var(--s-3) 0 0; padding: 0; list-style: none; display: grid; grid-template-columns: minmax(0, 1fr); }
.verlauf-item { min-width: 0; padding: var(--s-3) 0; border-top: 1px solid var(--line); }
.verlauf-item:first-child { border-top: 0; }
.verlauf-line { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-3); }
.verlauf-when { font-weight: 600; }
.verlauf-path { flex: 1 1 240px; min-width: 0; overflow-wrap: anywhere; }
.verlauf-restore { margin: 0 0 0 auto; }
.verlauf-diff { margin-top: var(--s-2); }
.verlauf-diff summary { cursor: pointer; color: var(--text-2); }
.verlauf-text { margin: var(--s-2) 0 0; padding: var(--s-3); font: var(--t-sm)/1.5 var(--mono); background: var(--bg-sunk); border-radius: var(--r-md); overflow-x: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
`;
