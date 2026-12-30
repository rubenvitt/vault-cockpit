import { ActionError } from '../cockpit/actions.js';
import { localDate } from '../cockpit/week.js';
import { parseNote } from '../vault/markdown.js';
import { worklogHtml } from '../lesen/worklog.js';
import { esc, head, appHeader } from '../web/layout.js';
import { hidden, flashToast } from '../web/render.js';
import { noteHref, renderMarkdown } from '../web/markdown-render.js';
import { listReports, markSeen, parseReport, readReport } from './report.js';
import { diffHtml } from './diff-html.js';
import { createLinkResolver } from '../cockpit/note-links.js';

/**
 * Seite „Träume“ (VCP-156), eingebunden in src/web/http.js wie die Dokumente:
 * `pages['/traeume']` (Sperre, Stand, Karte des neuesten Traums, frühere Träume), `detail` für
 * `/traeume/<JJJJ-MM-TT[-N]>` (dieselbe Karte) und `actions`. Eine Karte setzt `gesehen`.
 * Worklog und Dateinamen kommen nur maskiert aus `traum` (Deny-Begriffe bleiben draußen);
 * Links und Vorher/Nachher nur für Seiten, die `visible` zulässt.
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
// Arten aus dem Agenten-Schema, lesbar; Unbekanntes bleibt wörtlich.
const ART = { bestaetigt: 'bestätigt', ergaenzt: 'ergänzt', neu: 'neu', befoerdert: 'befördert', zusammengelegt: 'zusammengelegt', verblasst: 'verblasst', widerspruch_geloest: 'Widerspruch gelöst', prozedur: 'Prozedur' };

/** Neueste zuerst: Tag absteigend, dann Nummer (`-N`, ohne = 1) absteigend. */
const order = (a, b) => (a.day === b.day ? b.n - a.n : a.day < b.day ? 1 : -1);

export function traumRoutes({ traum, index, editor, vaultPath, policy = null, logger = console, now = () => new Date() }) {
  const asAction = async (run) => {
    try {
      return await run();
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
${appHeader({ current: 'traeume', user: ctx.user })}
${inner}
<div class="toasts" aria-live="polite">${flashToast(ctx.flash, { write: ctx.write, back: ctx.write.back })}</div>
</body>
</html>`;

  const isRunId = (v) => RUN_ID.test(String(v ?? ''));
  const germanDate = (iso) => iso.split('-').reverse().join('.');

  /** Nur ein echtes Lesen (GET) setzt `gesehen`; HEAD bleibt folgenlos. Fehler: Bericht bleibt ungesehen und sichtbar. */
  function see(ctx, r) {
    if (!r.unseen || ctx.method === 'HEAD') return;
    try {
      markSeen(editor, r.path, localDate(now(), ctx.tz || 'Europe/Berlin'), { vaultPath });
    } catch (err) {
      logger.warn?.(`Traum: ${r.path} nicht als gesehen markiert: ${err.message}`);
    }
  }

  /** Notiz, die die Karte verlinken und vergleichen darf: im Index, nicht vertraulich, kein Deny-Treffer. Ohne Policy nie. */
  function visible(path) {
    if (!path || !policy) return null;
    // Dieselben Regeln wie für Notizen im Cockpit, dazu kein Deny-Treffer.
    if (policy.isExcluded(path) || policy.sensitivityOf(path) || policy.classify(path) !== 'core' || traum.maskName(path) !== path) return null;
    const row = index.getNote(path);
    if (!row) return null;
    return row;
  }

  const parsed = (r) => {
    const text = readReport(vaultPath, r.path);
    return text == null ? null : parseReport(parseNote(text).body);
  };

  const runState = (run) => (run.restoredAt ? 'rückgängig gemacht' : run.sealedAt ? 'abgeschlossen' : 'nicht abgeschlossen');
  const undoForm = (fields, run) => `<form method="post" action="${UNDO}" class="traum-undo">${fields()}<input type="hidden" name="runId" value="${esc(run.runId)}"><button type="submit" class="btn quiet">Lauf rückgängig machen</button></form>`;

  /** Eine Zeile unter „Was sich geändert hat“: Art, Seite (verlinkt, wenn erlaubt), Grund, Vorher/Nachher. */
  function changeItem(c, run, runPaths) {
    // Der Bericht nennt nur den Dateinamen: erst unter den Dateien des Laufs suchen, gleichnamige Seiten sind sonst mehrdeutig.
    const own = runPaths.filter((p) => p.split('/').pop().replace(/\.md$/, '').replace(/[[\]|#]/g, '') === c.slug);
    const path = own.length === 1 ? own[0] : index.resolveLink(c.slug);
    const row = visible(path);
    const name = row ? `<a href="${esc(noteHref(row.path))}">${esc(row.title ?? c.slug)}</a>` : `<span>${esc(c.slug)}</span>`;
    let extra = '';
    if (run?.restoredAt) extra = '<span class="meta">rückgängig gemacht</span>';
    else if (row && run) {
      const ch = traum.changeOf(run.runId, row.path);
      if (ch?.restored) extra = '<span class="meta">rückgängig gemacht</span>';
      else if (ch) {
        extra = `<details class="traum-diff"><summary>Änderung ansehen</summary>${ch.changedSince ? '<p class="meta">Die Seite wurde seit dem Traum geändert; der Vergleich zeigt den Stand jetzt.</p>' : ''}${diffHtml(ch.before, ch.now)}</details>`;
        if (ch.changedSince) extra = `<span class="meta">seit dem Traum geändert</span>${extra}`;
      }
    }
    return `<li class="traum-aenderung"><span class="pill">${esc(ART[c.art] ?? c.art)}</span> ${name} <span class="meta">${esc(c.reason)}</span>${extra}</li>`;
  }

  /** Die Karte eines Berichts; `run` ist der Lauf aus `status().runs` oder null (ruhige Nacht, Vorher-Stände gelöscht). */
  function renderCard(ctx, r, run, { titleLink = false, fields }) {
    const p = parsed(r);
    if (!p) return '<p class="empty">Bericht nicht lesbar.</p>';
    const tz = ctx.tz || 'Europe/Berlin';
    const links = createLinkResolver({ index, visible }, r.path);
    const runPaths = run ? traum.runPaths?.(run.runId) ?? [] : [];
    // Listenzeilen bleiben eine Liste, alles andere wird ein eigener Absatz.
    const md = (lines) => (lines?.length ? `<div class="md">${renderMarkdown(lines.map((l, i) => (i === 0 ? l : l.startsWith('- ') && lines[i - 1].startsWith('- ') ? `\n${l}` : `\n\n${l}`)).join(''), { links })}</div>` : '');
    const title = `Traum vom ${germanDate(r.day)}${r.n > 1 ? ` (${r.n})` : ''}`;
    const known = new Set(['Was sich geändert hat', 'Verworfen']);
    const rejected = p.sections.Verworfen ?? [];
    const nRejected = Number(/^(\d+) Erkenntnisse verworfen/.exec(rejected[0] ?? '')?.[1] ?? rejected.length);
    const log = run ? traum.maskedWorklog(run.runId) : null;
    const technical = [
      log?.length ? worklogHtml(log, { tz }) : '',
      run
        ? `<p class="meta">Lauf ${esc(run.runId)} · ${run.files} ${run.files === 1 ? 'Datei' : 'Dateien'} · ${runState(run)}</p>`
          + (run.sealedAt || run.restoredAt ? '' : '<p class="meta">Lauf nicht abgeschlossen – Rückgängig nur für Dateien mit bekanntem Stand</p>')
        : `<p class="meta">${isRunId(r.lauf) ? `Lauf ${esc(r.lauf)} · ` : ''}keine Vorher-Stände (mehr), Rückgängig nicht möglich</p>`,
    ].join('');
    return `<section class="traum-karte">
  <h2>${titleLink ? `<a href="${PREFIX}${esc(r.name)}">${esc(title)}</a>` : esc(title)}${r.unseen ? ' <span class="pill">ungesehen</span>' : ''}</h2>
  ${p.warnings.map((w) => `<p class="traum-warnung">${esc(w)}</p>`).join('')}
  ${p.summary ? `<p class="traum-summary">${esc(p.summary)}</p>` : ''}
  ${p.counts.length ? `<p class="traum-zahlen">${p.counts.map((c) => `<span class="pill">${esc(c)}</span>`).join('')}</p>` : ''}
  ${p.meta.length ? `<div class="meta">${md(p.meta)}</div>` : ''}
  ${Object.entries(p.sections).filter(([h]) => !known.has(h)).map(([h, lines]) => `<h3>${esc(h)}</h3>${md(lines)}`).join('')}
  ${p.changes.length ? `<h3>Was sich geändert hat</h3><ul class="traum-aenderungen">${p.changes.map((c) => changeItem(c, run, runPaths)).join('')}</ul>` : ''}
  ${rejected.length ? `<details><summary>Verworfen (${nRejected})</summary>${md(rejected)}</details>` : ''}
  <details><summary>Technisches</summary>${technical}</details>
  ${run && !run.restoredAt ? undoForm(fields, run) : ''}
</section>`;
  }

  function render(ctx) {
    const tz = ctx.tz || 'Europe/Berlin';
    const when = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }) : '–');
    const fields = () => hidden({ csrf: ctx.write.csrf, back: ctx.write.back });
    const st = traum.status();
    const runsById = new Map(st.runs.map((run) => [run.runId, run]));

    const blocked = st.blocked
      ? `<section class="traum-sperre" role="alert">
  <h2>Der Traum ist gesperrt</h2>
  <p>${esc(st.blocked.reason)}${st.blocked.since ? ` · seit ${esc(when(st.blocked.since))}` : ''}</p>
  <form method="post" action="${UNBLOCK}">${fields()}<button type="submit" class="btn danger">Sperre lösen</button></form>
  <p class="meta">Löscht nur die Sperr-Markierung. Die Vorher-Stände bleiben, Rückgängig geht weiter über die Karte des Laufs.</p>
</section>`
      : '';

    // Der Worklog eines laufenden Traums steht im Stand; fertige Läufe zeigen ihn auf ihrer Karte.
    const live = st.running && st.current ? traum.maskedWorklog(st.current) : null;
    const status = `<section id="stand">
  <h2>Stand</h2>
  <p>${st.running ? '<span class="pill">läuft gerade</span> Der Traum arbeitet, lade die Seite neu für den Worklog.' : `Letzter Lauf: ${esc(when(st.lastRun))}`}</p>
  <form method="post" action="${START}">${fields()}<button type="submit" class="btn primary"${st.running || st.blocked ? ' disabled' : ''}>Traum jetzt starten</button></form>
  ${live?.length ? worklogHtml(live, { tz, live: true }) : ''}
</section>`;

    const all = reports();
    const [newest, ...earlier] = all;
    const card = newest ? renderCard(ctx, newest, runsById.get(String(newest.lauf)) ?? null, { titleLink: true, fields }) : '<p class="empty">Noch kein Traum.</p>';
    if (newest) see(ctx, newest);

    // Gekürzt werden nur gesehene Berichte ohne Lauf: Ungesehenes und alles noch Rückgängig-Bare bleibt erreichbar.
    let rest = 0;
    const shown = earlier.filter((r) => r.unseen || runsById.has(String(r.lauf)) || rest++ < SEEN_SHOWN);
    const hiddenCount = earlier.length - shown.length;
    const item = (r) => {
      const run = runsById.get(String(r.lauf));
      const counts = parsed(r)?.counts ?? [];
      return `<li class="traum-item"><a href="${PREFIX}${esc(r.name)}">${esc(germanDate(r.day))}${r.n > 1 ? ` (${r.n})` : ''}</a>`
        + `${counts.length ? `<span class="meta">${esc(counts.join(' · '))}</span>` : ''}`
        + `${run?.restoredAt ? '<span class="meta">rückgängig gemacht</span>' : ''}${r.unseen ? '<span class="pill">ungesehen</span>' : ''}</li>`;
    };
    const reported = new Set(all.map((r) => String(r.lauf)));
    const orphanRuns = st.runs
      .filter((run) => !reported.has(run.runId))
      .sort((a, b) => (a.runId < b.runId ? 1 : -1))
      .map((run) => `<li class="traum-item"><span>Lauf ${esc(run.runId)}, ohne Bericht</span><span class="meta">${run.files} ${run.files === 1 ? 'Datei' : 'Dateien'} · ${runState(run)}</span>${run.restoredAt ? '' : undoForm(fields, run)}</li>`)
      .join('');
    const history = shown.length || orphanRuns
      ? `<section id="verlauf">
  <h2>Frühere Träume</h2>
  ${shown.length ? `<ul class="traum-liste">${shown.map(item).join('')}</ul>` : ''}
  ${orphanRuns ? `<h3>Läufe ohne Bericht</h3><ul class="traum-liste">${orphanRuns}</ul>` : ''}
  ${hiddenCount > 0 ? `<p class="meta">${hiddenCount} ältere, schon gesehene Berichte liegen im Vault unter ${esc(DIR)}/.</p>` : ''}
</section>`
      : '';

    return shell('Träume', ctx, `<div class="page-head"><div><h1>Träume</h1><p class="meta">Der nächtliche Traum konsolidiert das Mycel aus dem Journal. Oben steht der neueste Traum, darunter die früheren.</p></div></div>
<main class="traeume">
${blocked}
${status}
${card}
${history}
</main>`);
  }

  function detail(ctx, name) {
    const gone = () => ({ status: 404, html: shell('Nicht gefunden', ctx, '<main class="traeume"><h1>Bericht nicht gefunden</h1><p><a href="/traeume">Zurück zu den Träumen</a></p></main>') });
    if (!NAME.test(name)) return gone();
    const r = reports().find((x) => x.name === name);
    if (!r) return gone();
    const fields = () => hidden({ csrf: ctx.write.csrf, back: ctx.write.back });
    const run = traum.status().runs.find((x) => x.runId === String(r.lauf)) ?? null;
    const card = renderCard(ctx, r, run, { fields });
    see(ctx, r);
    return { html: shell(`Traum ${name}`, ctx, `<div class="page-head"><div><h1>Traum ${esc(name)}</h1><p class="meta"><a href="/traeume">← alle Träume</a></p></div></div>
<main class="traeume">${card}</main>`) };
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
        const r = await asAction(() => traum.undo(runId));
        logger.info?.(`Traum: Lauf ${runId} rückgängig gemacht (${session.sub})`);
        const skipped = r.skipped.slice(0, MAX_SKIPPED).map((s) => `${traum.maskName(s.path)} (${traum.maskText(s.reason)})`);
        const more = r.skipped.length - skipped.length;
        const t = r.tasks;
        const tasks = t && (t.dropped || t.kept.length)
          ? `; Zunder: ${t.dropped} Aufgaben verworfen${t.kept.length ? `, ${t.kept.length} behalten (${t.kept.slice(0, MAX_SKIPPED).map((k) => `${k.ref ?? 'ohne Kennung'}: ${traum.maskText(k.reason)}`).join('; ')})` : ''}`
          : '';
        return {
          message: `${r.restored.length} wiederhergestellt, ${r.removed.length} entfernt, ${r.skipped.length} übersprungen${skipped.length ? `: ${skipped.join('; ')}${more > 0 ? ` … und ${more} weitere (vollständig im Protokoll des Laufs)` : ''}` : ''}${r.reopened ? `; ${r.reopened} Einträge wieder offen` : ''}${tasks}`,
        };
      },
      async [UNBLOCK](form, session) {
        const r = await asAction(() => traum.clearBlock());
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
.traum-karte { margin-bottom: var(--s-5); }
.traum-karte h2 a { color: inherit; text-decoration: none; }
.traum-karte h3 { margin-top: var(--s-5); }
.traum-karte details { margin-top: var(--s-3); }
.traum-karte summary { cursor: pointer; color: var(--text-2); }
.traum-karte .md p:last-child, .traum-karte .md ul:last-child { margin-bottom: 0; }
.traum-warnung { padding: var(--s-2) var(--s-3); border-radius: var(--r-md); background: var(--warn-soft); color: var(--warn); }
.traum-summary { font-size: 1.05em; }
.traum-zahlen { display: flex; flex-wrap: wrap; gap: 6px; }
.traum-aenderungen { display: grid; grid-template-columns: minmax(0, 1fr); padding: 0; list-style: none; }
.traum-aenderung { min-width: 0; padding: var(--s-2) 0; border-top: 1px solid var(--line); }
.traum-aenderung:first-child { border-top: 0; }
.traum-aenderung > .meta { margin-left: var(--s-2); }
.traum-diff { margin-top: var(--s-2); }
.diff { margin: var(--s-2) 0 0; padding: var(--s-2) 0; list-style: none; font: var(--t-sm)/1.5 var(--mono); background: var(--bg-sunk); border-radius: var(--r-md); overflow-x: auto; }
.diff li { padding: 0 var(--s-3) 0 calc(var(--s-3) + 1.2em); white-space: pre; position: relative; min-height: 1.5em; }
.diff li::before { position: absolute; left: var(--s-3); color: var(--text-3); }
.diff .del { background: var(--danger-soft); color: var(--danger); }
.diff .del::before { content: "−"; color: inherit; }
.diff .add { background: var(--ok-soft); color: var(--ok); }
.diff .add::before { content: "+"; color: inherit; }
.diff .gap { color: var(--text-3); font-style: italic; }
@media (max-width: 700px) { .traum-karte { padding-inline: var(--s-4); } }
`;
