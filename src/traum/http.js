import { ActionError } from '../cockpit/actions.js';
import { localDate } from '../cockpit/week.js';
import { parseNote } from '../vault/markdown.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { worklogHtml } from '../lesen/worklog.js';
import { esc, head, appHeader } from '../web/layout.js';
import { hidden, flashToast } from '../web/render.js';
import { renderMarkdown } from '../web/markdown-render.js';
import { listReports, markSeen } from './report.js';

/**
 * Seite „Träume“ (VCP-156), eingebunden in src/web/http.js wie die Dokumente:
 * `pages['/traeume']` (Verlauf, Stand, Worklog, Sperre), `detail` für
 * `/traeume/<JJJJ-MM-TT[-N]>` (Bericht, setzt `gesehen`) und `actions`.
 * Worklog und Dateinamen kommen nur maskiert aus `traum` (Deny-Begriffe bleiben draußen).
 */

export const PAGE = '/traeume';
const PREFIX = `${PAGE}/`;
const DIR = '_System/traeume';
const START = '/aktion/traeume/starten';
const UNDO = '/aktion/traeume/rueckgaengig';
const UNBLOCK = '/aktion/traeume/sperre-loesen';
// Wie REPORT in src/traum/report.js: nur so ein Name wird je zu einem Pfad.
const NAME = /^\d{4}-\d{2}-\d{2}(?:-\d+)?$/;
const RUN_ID = /^\d{4}-\d{2}-\d{2}-\d{4}$/;
const SEEN_SHOWN = 60;
const MAX_SKIPPED = 5;

/** Neueste zuerst: Tag absteigend, dann Nummer (`-N`, ohne = 1) absteigend. */
const order = (a, b) => (a.day === b.day ? b.n - a.n : a.day < b.day ? 1 : -1);

export function traumRoutes({ traum, index, editor, vaultPath, logger = console, now = () => new Date() }) {
  const asAction = (run) => {
    try {
      return run();
    } catch (err) {
      throw new ActionError(err.message, 409);
    }
  };

  function reports() {
    return listReports(index, { vaultPath })
      .filter((r) => r.frontmatter.type === 'traum')
      .map((r) => ({ ...r, lauf: r.frontmatter.lauf, unseen: r.frontmatter.gesehen == null || String(r.frontmatter.gesehen).trim() === '' }))
      .sort(order);
  }

  const shell = (title, ctx, inner) => `<!doctype html>
<html lang="de">
${head(title)}
<body class="page-traeume">
${appHeader({ current: null, user: ctx.user })}
${inner}
<div class="toasts" aria-live="polite">${flashToast(ctx.flash, { write: ctx.write, back: ctx.write.back })}</div>
</body>
</html>`;

  function render(ctx) {
    const tz = ctx.tz || 'Europe/Berlin';
    const when = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }) : '–');
    const fields = () => hidden({ csrf: ctx.write.csrf, back: ctx.write.back });
    const st = traum.status();
    
    const blocked = st.blocked
      ? `<section class="traum-sperre" role="alert">
  <h2>Der Traum ist gesperrt</h2>
  <p>${esc(st.blocked.reason)}${st.blocked.since ? ` · seit ${esc(when(st.blocked.since))}` : ''}</p>
  <form method="post" action="${UNBLOCK}">${fields()}<button type="submit" class="btn danger">Sperre lösen</button></form>
  <p class="meta">Löscht nur die Sperr-Markierung. Die Vorher-Stände bleiben, Rückgängig geht weiter über die Laufliste unten.</p>
</section>`
      : '';

    const shownRun = st.current ?? st.runs[0]?.runId;
    const log = shownRun ? traum.maskedWorklog(shownRun) : null;
    const status = `<section id="stand">
  <h2>Stand</h2>
  <p>${st.running ? '<span class="pill">läuft gerade</span> Der Traum arbeitet, lade die Seite neu für den Worklog.' : `Letzter Lauf: ${esc(when(st.lastRun))}`}</p>
  <form method="post" action="${START}">${fields()}<button type="submit" class="btn primary"${st.running || st.blocked ? ' disabled' : ''}>Traum jetzt starten</button></form>
  ${log?.length ? worklogHtml(log, { tz, live: st.running }) : ''}
</section>`;

    const all = reports();
    const byRun = new Map(all.filter((r) => r.lauf).map((r) => [String(r.lauf), r]));
    const reportLink = (r, pill = true) => `<a href="${PREFIX}${esc(r.name)}">${esc(r.name)}</a>${pill && r.unseen ? ' <span class="pill">ungesehen</span>' : ''}`;

    // Ungesehene Berichte vollständig oben, auch wenn ihr Lauf nicht mehr rückgängig zu machen ist.
    const unseen = all.filter((r) => r.unseen);
    const unseenList = unseen.length ? `<ul class="traum-liste">${unseen.map((r) => `<li class="traum-item">${reportLink(r)}</li>`).join('')}</ul>` : '';

    const runItems = st.runs
      .slice()
      .sort((a, b) => (a.runId < b.runId ? 1 : -1))
      .map((run) => {
        const r = byRun.get(run.runId);
        const state = run.restoredAt ? 'rückgängig gemacht' : run.sealedAt ? 'abgeschlossen' : 'nicht abgeschlossen';
        const logged = run.restoredAt ? traum.maskedWorklog(run.runId) : null;
        return `<li class="traum-item">${r ? reportLink(r, false) : `<span>Lauf ${esc(run.runId)}</span>`}`
          + `<span class="meta">Lauf ${esc(run.runId)} · ${run.files} ${run.files === 1 ? 'Datei' : 'Dateien'} · ${state}</span>`
          + (run.sealedAt || run.restoredAt ? '' : '<span class="meta">Lauf nicht abgeschlossen – Rückgängig nur für Dateien mit bekanntem Stand</span>')
          + (run.restoredAt ? '' : `<form method="post" action="${UNDO}" class="traum-undo">${fields()}<input type="hidden" name="runId" value="${esc(run.runId)}"><button type="submit" class="btn quiet">Lauf rückgängig machen</button></form>`)
          + (logged?.length ? worklogHtml(logged, { tz }) : '')
          + '</li>';
      })
      .join('');

    // Gesehene Berichte ohne Lauf: nur gekürzt, jeder Lauf steht oben vollständig.
    const seenAlone = all.filter((r) => !r.unseen && !st.runs.some((run) => run.runId === r.lauf));
    const seenShown = seenAlone.slice(0, SEEN_SHOWN);
    const hiddenCount = seenAlone.length - seenShown.length;
    const history = `<section id="verlauf">
  <h2>Berichte ${all.length ? `<span class="pill">${all.length}</span>` : ''}</h2>
  ${unseenList}
  ${runItems ? `<h3>Läufe</h3><ul class="traum-liste">${runItems}</ul>` : ''}
  ${seenShown.length ? `<h3>Ältere Berichte</h3><ul class="traum-liste">${seenShown.map((r) => `<li class="traum-item">${reportLink(r)}</li>`).join('')}</ul>` : ''}
  ${all.length || runItems ? '' : '<p class="empty">Noch kein Bericht.</p>'}
  ${hiddenCount > 0 ? `<p class="meta">${hiddenCount} ältere, schon gesehene Berichte liegen im Vault unter ${esc(DIR)}/.</p>` : ''}
</section>`;

    return shell('Träume', ctx, `<div class="page-head"><div><h1>Träume</h1><p class="meta">Der nächtliche Traum konsolidiert das Mycel aus dem Journal. Jeder Bericht bleibt ungesehen markiert, bis du ihn öffnest.</p></div></div>
<main class="traeume">
${blocked}
${status}
${history}
</main>`);
  }

  function detail(ctx, name) {
    const gone = () => ({ status: 404, html: shell('Nicht gefunden', ctx, '<main class="traeume"><h1>Bericht nicht gefunden</h1><p><a href="/traeume">Zurück zu den Träumen</a></p></main>') });
    if (!NAME.test(name)) return gone();
    const path = `${DIR}/${name}.md`;
    let text;
    try {
      text = readFileSync(join(vaultPath, path), 'utf8');
    } catch {
      return gone();
    }
    const { frontmatter, body } = parseNote(text);
    if (frontmatter?.type !== 'traum') return gone();
    const unseen = frontmatter.gesehen == null || String(frontmatter.gesehen).trim() === '';
    // Nur ein echtes Lesen (GET) setzt `gesehen`; HEAD bleibt folgenlos.
    if (unseen && ctx.method !== 'HEAD') {
      try {
        markSeen(editor, path, localDate(now(), ctx.tz || 'Europe/Berlin'), { vaultPath });
      } catch (err) {
        // Der Bericht bleibt ungesehen und damit sichtbar; gelesen wird er trotzdem.
        logger.warn?.(`Traum: ${path} nicht als gesehen markiert: ${err.message}`);
      }
    }
    return { html: shell(`Traum ${name}`, ctx, `<div class="page-head"><div><h1>Traum ${esc(name)}</h1><p class="meta"><a href="/traeume">← alle Träume</a></p></div></div>
<main class="traeume traum-bericht">${renderMarkdown(body)}</main>`) };
  }

  return {
    prefix: PREFIX,
    pages: { [PAGE]: async (ctx) => ({ html: render(ctx) }) },
    detail: async (ctx, name) => detail(ctx, name),
    actions: {
      async [START](form, session) {
        const st = traum.status();
        if (st.running) throw new ActionError('Der Traum läuft schon', 409);
        if (st.blocked) throw new ActionError(st.blocked.reason, 409);
        // Der Lauf dauert Minuten: nicht abwarten, die Seite zeigt den Stand.
        traum.runNow().catch((err) => logger.error?.(`Traum: ${err.message}`));
        logger.info?.(`Traum: von Hand gestartet (${session.sub})`);
        return { message: 'Traum gestartet. Lade die Seite neu, um den Stand zu sehen.' };
      },
      async [UNDO](form, session) {
        const runId = form.get('runId') ?? '';
        if (!RUN_ID.test(runId)) throw new ActionError('Ungültige Lauf-ID');
        const r = asAction(() => traum.undo(runId));
        logger.info?.(`Traum: Lauf ${runId} rückgängig gemacht (${session.sub})`);
        const skipped = r.skipped.slice(0, MAX_SKIPPED).map((s) => `${traum.maskName(s.path)} (${traum.maskText(s.reason)})`);
        const more = r.skipped.length - skipped.length;
        return {
          message: `${r.restored.length} wiederhergestellt, ${r.removed.length} entfernt, ${r.skipped.length} übersprungen${skipped.length ? `: ${skipped.join('; ')}${more > 0 ? ` … und ${more} weitere (vollständig im Protokoll des Laufs)` : ''}` : ''}`,
        };
      },
      async [UNBLOCK](form, session) {
        const r = asAction(() => traum.clearBlock());
        logger.info?.(`Traum: Sperre gelöst (${session.sub})`);
        return { message: r.cleared ? 'Sperre gelöst. Die Vorher-Stände bleiben, Rückgängig geht weiter über die Laufliste.' : 'Es gab keine Sperre.' };
      },
    },
  };
}

export const TRAUM_CSS = `
/* --- Träume --- */
main.traeume { max-width: 880px; }
.traeume h2 { display: flex; align-items: center; gap: var(--s-2); }
.traum-sperre { padding: var(--s-4); border: 1px solid var(--danger); background: var(--danger-soft); border-radius: var(--r-md); margin-bottom: var(--s-5); }
.traum-sperre h2 { margin-top: 0; }
.traum-liste { display: grid; }
.traum-item { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--s-3); padding: var(--s-2) 0; border-top: 1px solid var(--line); }
.traum-item:first-child { border-top: 0; }
.traum-item .meta { flex-basis: 100%; }
.traum-undo { margin: 0; }
`;
