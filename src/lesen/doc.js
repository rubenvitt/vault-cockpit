import { ActionError } from '../cockpit/actions.js';
import { esc, head, appHeader, assets } from '../web/layout.js';
import { hidden, flashToast } from '../web/render.js';
import { readingNav, readingPage } from './pages.js';
import { markHighlights, placeHighlights, weiterAt } from './anchor.js';
import { textBlocks } from './blocks.js';
import { docJson, highlightJson, jsonReply } from './json.js';
import { ingestBadge } from './ingest-page.js';
import { NO_INGEST_MESSAGE } from './store.js';
import { toRead } from './stack.js';

/**
 * Leseansicht `/lesen/doc?id=…` (VCP-71): Lesetext in Leseschrift mit den
 * Markierungen, Fortschritt und Restzeit, dazu die Entscheidung nach dem Lesen
 * (VCP-96): „Fertig, weg“ oder „In den Vault“ (Notiz mit Volltext und, mit
 * dem Ingest-Dienst, ein Entwurf fürs Wiki), über dem Text und noch einmal an
 * seinem Ende.
 * Der Text ist die Hauptsache: Auf breiten Bildschirmen steht links der Stapel
 * als schmale, leise Spalte, rechts eine Seitenleiste (Querverbindungen,
 * Markierungen, Tastenkürzel zugeklappt). Die Schrift stellt man im Menü „Aa“
 * neben der Quelle ein, „Fokus“ blendet Unternavigation und Seitenspalten aus.
 * Markieren und Speichern des Fortschritts macht `/static/lesen-doc.js`; ohne
 * JavaScript bleibt der Text lesbar und jede Entscheidung ein Formular.
 *
 * Link-Vertrag für die anderen Seiten: `/lesen/doc?id=<id>`, mit `#weiter`
 * an die zuletzt gelesene Stelle (`scroll_anchor`, Zeichen im Lesetext).
 *
 * `/api/lesen/doc?id=…` liefert dasselbe für die native Leseansicht: den
 * Lesetext als Blöcke (src/lesen/blocks.js) und die Markierungen als Bereiche
 * darin, gerechnet wie die `<mark>` der Seite.
 */

const STATUS_MESSAGE = { eingang: 'In den Eingang gelegt', stapel: 'Auf den Stapel gelegt', archiv: 'Archiviert', abgelegt: 'Im Vault abgelegt', weg: 'Verworfen' };
const STATUS = '/aktion/lesen/doc/status';
const name = (d) => d.title ?? d.url;
const href = (u) => (/^https?:\/\//i.test(u ?? '') ? u : '#');
export const docLink = (id) => `/lesen/doc?id=${encodeURIComponent(id)}`;
const remaining = (d) => Math.max(1, Math.ceil(d.reading_minutes * (1 - d.progress)));
const restLabel = (d) => (d.progress >= 1 ? 'gelesen' : d.reading_minutes ? `noch ${remaining(d)} min` : '');
const NO_TEXT = 'Für diesen Artikel gibt es keinen Lesetext.';
const NOT_FOUND = 'Diesen Artikel gibt es nicht (mehr).';
/** Welche Entscheidungen nach dem Lesen gehen (Knöpfe der Seite). */
const decisions = (doc, vault) => ({ fertig: doc.status !== 'weg', vault, zurueck: ['archiv', 'abgelegt', 'weg'].includes(doc.status) });
const short = (s, n = 160) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const KEYS = [
  ['H', 'Absatz markieren'],
  ['N', 'Notiz'],
  ['L', 'verbinden'],
  ['E', 'fertig, weg'],
  ['V', 'Ingest entwerfen (Notiz in den Vault, Entwurf fürs Wiki)'],
  ['J / K', 'Absatz weiter / zurück'],
  ['↓ / ↑', 'ebenso, ein langer Absatz scrollt erst zu Ende'],
  ['F', 'Fokus: nur der Text'],
];

/** Die Dokumente auf dem Stapel als schmale Spalte, das offene hervorgehoben; die Überschrift führt zum Stapel. */
function stack(docs, current) {
  const body = docs.length
    ? `<ol>${docs
        .map((d) => `<li><a href="${esc(docLink(d.id))}${d.progress > 0 && d.progress < 1 ? '#weiter' : ''}"${d.id === current ? ' aria-current="page"' : ''}><span class="lesen-stack-title">${esc(d.title || d.url)}</span><span class="meta">${esc([restLabel(d), d.site].filter(Boolean).join(' · '))}</span></a></li>`)
        .join('')}</ol>`
    : '<p class="empty">Leer.</p>';
  return `<nav class="lesen-col lesen-stack" aria-label="Stapel"><h2><a href="/lesen/stapel">Stapel</a></h2>${body}</nav>`;
}

/** Markierungen des Dokuments in Lesereihenfolge; verlorene Stellen bleiben mit Hinweis stehen. */
function highlightList(highlights, orphans, ctx) {
  if (!highlights.length) return '<p class="empty">Text auswählen, um zu markieren.</p>';
  const lost = new Set(orphans.map((h) => h.id));
  return `<ul class="lesen-notes">${highlights
    .map(
      (h) => `<li data-hl="${esc(h.id)}">
    ${lost.has(h.id) ? `<blockquote class="lesen-quote">${esc(short(h.quote))}</blockquote><span class="meta">Stelle nicht mehr im Text</span>` : `<a href="#h-${esc(h.id)}" class="lesen-quote">${esc(short(h.quote))}</a>`}
    ${h.note ? `<p class="lesen-note">${esc(h.note)}</p>` : ''}
    <form method="post" action="/aktion/lesen/markierung/loeschen" data-hl-form>${hidden({ csrf: ctx.write.csrf, back: ctx.write.back, id: h.id })}<button type="submit" class="btn quiet">Entfernen</button></form>
  </li>`,
    )
    .join('')}</ul>`;
}

/**
 * Nach dem Lesen: „Fertig, weg“ (E), „Ingest entwerfen“ (V, nur mit Lesestapel-Notizen:
 * Notiz mit Volltext, dazu ein Ingest-Entwurf, `wiki=1`; ohne Ingest-Dienst heißt der Knopf
 * „In den Vault“), und nach einer
 * Entscheidung „Zurück auf den Stapel“.
 * Mit dem Ingest-Dienst davor das Abzeichen mit dem Stand des Entwurfs (`ingest`: `{ status, available }`);
 * „Ingest entwerfen“ gibt es hier nicht, das macht V nach dem Lesen.
 * `keys: false` (am Ende des Textes): ohne Tasten-Hinweis, die Kürzel lösen die Formulare oben aus.
 */
function decide(doc, ctx, vault, ingest = null, { keys = true } = {}) {
  const form = (action, key, fields, body) => `<form method="post" action="${action}" class="act" data-decide="${key}">${hidden({ csrf: ctx.write.csrf, back: ctx.write.back, id: doc.id, ...fields })}${body}</form>`;
  const kbd = (k) => (keys ? ` <kbd>${k}</kbd>` : '');
  // Ohne „In den Vault“ (etwa aus einem Feed „nur lesen“) ist „Fertig, weg“ der Hauptknopf.
  // Das Abzeichen steht als Erstes und rückt per CSS nach links, die Entscheidung nach rechts.
  return `<div class="lesen-decide">
      ${ingest ? ingestBadge(doc.id, ingest.status, { ctx, available: false, ready: 'Ingest prüfen' }) : ''}
      ${decisions(doc, vault).fertig ? form('/aktion/lesen/doc/fertig', 'fertig', {}, `<button type="submit" class="btn${vault ? '' : ' primary'}">Fertig, weg${kbd('E')}</button>`) : ''}
      ${vault ? form('/aktion/lesen/doc/vault', 'vault', { volltext: '1', wiki: '1' }, ingest ? `<button type="submit" class="btn primary" title="Notiz mit Volltext in den Vault, dazu entwirft Claude den Ingest fürs Wiki">Ingest entwerfen${kbd('V')}</button>` : `<button type="submit" class="btn primary" title="Notiz mit Volltext">In den Vault${kbd('V')}</button>`) : ''}
      ${decisions(doc, vault).zurueck ? form(STATUS, 'zurueck', { status: 'stapel' }, '<button type="submit" class="btn quiet">Zurück auf den Stapel</button>') : ''}
    </div>`;
}

function renderDoc(doc, { highlights, stackDocs, vault, ingest }, ctx) {
  const { html, orphans } = markHighlights(doc.content_html ?? '', highlights, { weiter: Number(doc.scroll_anchor) || 0 });
  const meta = [doc.site, doc.author, doc.reading_minutes ? `${doc.reading_minutes} min` : null].filter(Boolean).map(esc).join(' · ');
  const text = doc.content_html
    ? html
    : `<span id="weiter"></span><p>${esc(doc.excerpt || NO_TEXT)}</p>`;
  const nav = ['eingang', 'stapel'].includes(doc.status) ? doc.status : null;
  return `<!doctype html>
<html lang="de">
${head(doc.title || doc.url, { script: true, scripts: [assets.lesenDoc, assets.lesenLinks, ...(ingest ? [assets.lesenIngest] : [])] })}
<body class="page-lesen page-lesen-doc">
${appHeader({ current: 'lesen', user: ctx.user })}
${readingNav(nav, ctx.nav)}
<main class="lesen-doc">
${stack(stackDocs, doc.id)}
<article class="lesen-reader" data-doc="${esc(doc.id)}" data-minutes="${doc.reading_minutes}">
  <header class="lesen-doc-head">
    <h1>${esc(doc.title || doc.url)}</h1>
    <div class="lesen-doc-meta">
      <p class="meta">${meta}${meta ? ' · ' : ''}<a href="${esc(href(doc.url))}" rel="noopener noreferrer" target="_blank">Original</a>${doc.comments_url ? ` · <a href="${esc(href(doc.comments_url))}" rel="noopener noreferrer" target="_blank">Kommentare</a>` : ''}</p>
      <div class="lesen-view">
        <button type="button" class="btn quiet lesen-nur-text" data-nur-text aria-pressed="false" aria-keyshortcuts="f" title="Nur der Text, ohne Seitenspalten (F)">Fokus</button>
        <details class="menu lesen-ansicht">
          <summary class="menu-button" aria-label="Darstellung" title="Schrift einstellen"><span aria-hidden="true">Aa</span></summary>
          <div class="menu-panel">
            <p class="menu-label">Schrift</p>
            <div class="lesen-schrift">
              <button type="button" class="btn" data-size="-1" aria-label="Schrift kleiner">A−</button>
              <button type="button" class="btn" data-size="1" aria-label="Schrift größer">A+</button>
              <button type="button" class="btn" data-font aria-pressed="false">Ohne Serifen</button>
            </div>
          </div>
        </details>
      </div>
    </div>
  </header>
  <div class="lesen-progress">
    <progress max="1" value="${doc.progress}" aria-label="Gelesen"></progress>
    <span class="meta" data-rest>${esc(restLabel(doc))}</span>
    ${doc.progress > 0 && doc.progress < 1 ? '<a href="#weiter" class="meta">Weiterlesen</a>' : ''}
  </div>
  <div class="lesen-tools">
    ${decide(doc, ctx, vault, ingest)}
  </div>
  <div class="lesen-text">${text}</div>
  ${nav ? `<footer class="lesen-ende">
    <p class="meta">Zu Ende gelesen?</p>
    ${decide(doc, ctx, vault, null, { keys: false })}
  </footer>` : ''}
</article>
<aside class="lesen-side">
  <section class="lesen-links" data-verbindungen><h2>Querverbindungen</h2><p class="empty">Markierung antippen oder Text auswählen, dann „Verbinden“: passende Stellen aus anderen Texten, Synthesen und Konzepten.</p></section>
  <section><h2>Markierungen</h2>${highlightList(highlights, orphans, ctx)}</section>
  <details class="more lesen-keys"><summary>Tastenkürzel</summary><dl>${KEYS.map(([k, label]) => `<div><dt><kbd>${k}</kbd></dt><dd>${label}</dd></div>`).join('')}</dl></details>
</aside>
</main>
<div class="lesen-selbar" role="toolbar" aria-label="Auswahl" hidden>
  <button type="button" class="btn" data-cmd="mark">Markieren <kbd>H</kbd></button>
  <button type="button" class="btn" data-cmd="note">Notiz <kbd>N</kbd></button>
  <button type="button" class="btn" data-cmd="link">Verbinden <kbd>L</kbd></button>
  <button type="button" class="btn" data-cmd="inbox">In Inbox</button>
  <button type="button" class="btn danger" data-cmd="delete" hidden>Entfernen</button>
</div>
<div class="toasts" aria-live="polite">${flashToast(ctx.flash, { write: ctx.write, back: ctx.write.back })}</div>
</body>
</html>`;
}

/**
 * Leseansicht als JSON: Dokument, Lesetext als Blöcke, Markierungen mit ihrer
 * Stelle (`start`/`end`, `lost` = „Stelle nicht mehr im Text“) und als
 * überlappungsfreie Bereiche `ranges` wie die `<mark>` der Seite, Lesestelle
 * (`anchor` wie gespeichert, `weiter` = erstes sichtbares Zeichen dort),
 * Bereiche mit Zählern, Stapel (30) und die möglichen Entscheidungen.
 */
function docJsonModel(doc, { highlights, stackDocs, counts, vault, ingest }) {
  const { text, blocks } = textBlocks(doc.content_html ?? '');
  const { ranges, found } = placeHighlights(text, highlights);
  const anchor = Number(doc.scroll_anchor) || 0;
  return {
    ok: true,
    doc: { ...docJson(doc), rest: restLabel(doc), remaining: doc.reading_minutes ? remaining(doc) : null },
    hasText: Boolean(doc.content_html),
    length: text.length,
    anchor,
    weiter: weiterAt(text, anchor),
    // Ohne Lesetext zeigt die Seite den Anriss oder einen Hinweis; Markierungen haben dann keine Stelle.
    blocks: doc.content_html ? blocks : textBlocks(`<p>${esc(doc.excerpt || NO_TEXT)}</p>`).blocks,
    highlights: highlights.map((h) => {
      const at = found.get(h.id);
      return { ...highlightJson(h), start: at?.start ?? null, end: at?.end ?? null, lost: !at };
    }),
    ranges: ranges.map((r) => ({ id: r.h.id, start: r.start, end: r.end, note: r.h.note ?? null })),
    counts,
    stack: stackDocs.map((d) => ({ id: d.id, title: d.title ?? null, url: d.url, site: d.site ?? null, progress: d.progress, readingMinutes: d.reading_minutes, rest: restLabel(d), started: d.progress > 0 && d.progress < 1, current: d.id === doc.id })),
    nav: ['eingang', 'stapel'].includes(doc.status) ? doc.status : null,
    vault,
    decisions: decisions(doc, vault),
    // Ingest (src/lesen/ingest-page.js): Status des Entwurfs und ob Claude entwerfen kann; ohne Dienst null.
    ingest: ingest ?? null,
  };
}

/** Antwort einer Entscheidung: Meldung, neuer Status, Rückgängig (alter Status), wenn sich etwas geändert hat. */
const decided = (message, { doc, previous, changed }) => ({
  message: `${message}: ${name(doc)}`,
  doc: { id: doc.id, status: doc.status },
  ...(changed ? { undo: { action: STATUS, fields: { id: doc.id, status: previous } } } : {}),
});

/** Kam die Aktion aus der Leseansicht (Formular mit `back` auf `/lesen/doc`)? Die App und „Weiter“ schicken keins. */
const fromReader = (form) => (form.get('back') ?? '').startsWith('/lesen/doc?');
/**
 * Liste nach dem Schließen: der Eingang, wenn der Artikel dort lag oder von dort
 * per „Jetzt lesen“ kam (`von=eingang` in der Adresse der Leseansicht), sonst der Stapel.
 */
const listOf = (form, previous) => {
  const von = new URLSearchParams((form.get('back') ?? '').split('?')[1]?.split('#')[0] ?? '').get('von');
  return previous === 'eingang' || von === 'eingang' ? '/lesen/eingang' : '/lesen/stapel';
};

/**
 * Seite und Aktionen der Leseansicht; `asAction` macht Fehler des Speichers zur
 * Meldung, `onChange(docId)` hört Statuswechsel, `exporter` schreibt die
 * Lesestapel-Notiz (src/lesen/vault-export.js; ohne gibt es „In den Vault“ und
 * „Im Vault ablegen“ nicht).
 */
export function docRoutes({ store, asAction, onChange = () => {}, exporter = null, ingest = null }) {
  const must = (id) => {
    const doc = store.get(id);
    if (!doc) throw new ActionError('Dieses Dokument gibt es nicht', 404);
    return doc;
  };
  /** Darf die Notiz geschrieben werden? Sonst Meldung, und der Status bleibt (VCP-98). */
  const mustWrite = (doc) => {
    if (!exporter) throw new ActionError('Die Lesestapel-Notizen sind hier nicht angebunden', 503);
    if (doc.no_ingest) throw new ActionError(`${NO_INGEST_MESSAGE}, auch nicht in den Vault`, 409);
    const reason = exporter.locked?.(doc.id);
    if (reason) throw new ActionError(`Nicht in den Vault geschrieben: ${reason}`, 409);
  };
  /**
   * Notiz sofort schreiben; erst danach wechselt der Status, sonst stünde ein
   * Text ohne Notiz im Archiv. Eine gesperrte Notiz oder ein gesperrter
   * Zielordner ist ein Fehler: Still archivieren hieße, der Text fehlt im Vault.
   */
  const toVault = (doc, opts) => {
    mustWrite(doc);
    let r;
    try {
      r = exporter.save(doc.id, opts);
    } catch (err) {
      throw new ActionError(`Nicht in den Vault geschrieben: ${err.message}`, 409);
    }
    // Mit Pfad ist die Notiz da und nur ein Bereich blieb stehen (von Hand bearbeitet).
    if (r.state === 'übersprungen' && !r.path) throw new ActionError(r.reason, 409);
    return r;
  };

  /** Stand des Ingests für dieses Dokument (nur mit Dienst). */
  const ingestOf = (doc) => {
    if (!ingest || doc.no_ingest) return null;
    const m = ingest.statusFor([doc.id]);
    const status = (m instanceof Map ? m.get(doc.id) : m?.[doc.id]) ?? null;
    return { status, available: Boolean(ingest.available()?.ok) && ['eingang', 'stapel'].includes(doc.status) };
  };
  /** Kann das Cockpit gerade entwerfen? `{ ok }` oder `{ ok: false, reason }`. */
  const draftable = () => {
    if (!ingest) return { ok: false, reason: 'kein Ingest-Dienst' };
    const av = ingest.available();
    return av?.ok ? { ok: true } : { ok: false, reason: av?.reason ?? 'Claude ist nicht erreichbar' };
  };
  /**
   * Ingest-Entwurf nach V; die Notiz steht da schon, also scheitert V hier nicht mehr.
   * Ein bereiter Entwurf bleibt, außer es gibt seitdem neue oder geänderte
   * Markierungen (der Nachtlauf entwirft meist vor dem Lesen). „Seitdem“ heißt
   * seit dem Auftrag (`requested_at`): Was während des Entwerfens dazukam, sah
   * Claude nicht. Gibt den Teil der Meldung zurück.
   */
  const requestDraft = (doc) => {
    const cur = ingest.get?.(doc.id) ?? null;
    if (cur?.status === 'uebernommen') return 'schon im Wiki';
    const since = cur?.requested_at ?? cur?.drafted_at ?? null;
    const newer = cur?.status === 'bereit' && store.listHighlights({ docId: doc.id }).some((h) => !since || h.updated_at > since);
    if (cur?.status === 'bereit' && !newer) return 'Entwurf fürs Wiki liegt bereit';
    try {
      ingest.request([doc.id], { force: newer });
    } catch (err) {
      // Etwa angefangenes Übernehmen: Das gehört fortgesetzt, nicht dem Skill übergeben (kein `ingest: offen`).
      return `ohne neuen Entwurf fürs Wiki (${err.message})`;
    }
    const now = ingest.get?.(doc.id)?.status ?? null;
    if (now === 'bereit') return 'Entwurf fürs Wiki liegt bereit';
    if (now === 'uebernommen') return 'schon im Wiki';
    return newer ? 'Entwurf fürs Wiki kommt neu, mit den Markierungen' : 'Entwurf fürs Wiki kommt';
  };
  const model = (doc) => ({ highlights: store.listHighlights({ docId: doc.id }), stackDocs: toRead(store.list({ status: 'stapel', limit: -1 })).slice(0, 30), counts: store.counts(), vault: Boolean(exporter) && !doc.no_ingest, ingest: ingestOf(doc) });

  return {
    pages: {
      async '/lesen/doc'(ctx) {
        const doc = store.get(ctx.url.searchParams.get('id'));
        if (!doc) return { status: 404, html: readingPage(ctx, { key: null, title: 'Nicht gefunden', body: `<section><p class="empty">${NOT_FOUND}</p></section>` }) };
        return { html: renderDoc(doc, model(doc), ctx) };
      },
      async '/api/lesen/doc'(ctx) {
        const doc = store.get(ctx.url.searchParams.get('id'));
        if (!doc) return jsonReply(404, { error: 'not_found', message: NOT_FOUND });
        return jsonReply(200, docJsonModel(doc, model(doc)));
      },
    },
    actions: {
      /** Status wechseln (`id`, `status`), z. B. zurück auf den Stapel; auch das Rückgängig der Entscheidungen. */
      async [STATUS](form) {
        const status = form.get('status');
        const r = await asAction(() => store.setStatus(form.get('id'), status));
        if (r.changed) onChange(r.doc.id);
        const kept = r.changed && ['archiv', 'abgelegt'].includes(r.previous) ? ' (die Notiz im Vault bleibt)' : '';
        const out = decided(STATUS_MESSAGE[status], r);
        return { ...out, message: out.message + kept };
      },
      /**
       * „Fertig, weg“: gelesen, keine Notiz; eine vorhandene bleibt unberührt.
       * Aus der Leseansicht schließt es den Artikel: zurück in die Liste, aus der er
       * kam (Eingang oder Stapel); Meldung und Rückgängig kommen dorthin mit.
       */
      async '/aktion/lesen/doc/fertig'(form) {
        const out = decided('Fertig, weg', await asAction(() => store.setStatus(form.get('id'), 'weg', { read: true })));
        return fromReader(form) ? { ...out, redirect: listOf(form, out.undo?.fields.status) } : out;
      },
      /**
       * „In den Vault“: Notiz mit `lesestatus: gelesen`, mit `volltext=1` samt Volltext; dann archiviert.
       * Mit `wiki=1` (V in der Leseansicht) immer mit Volltext und danach ein Ingest-Entwurf;
       * ohne das Feld (etwa „Nur in den Vault“ unter „Weiter“, ältere App) bleibt es bei der Notiz.
       */
      async '/aktion/lesen/doc/vault'(form) {
        const wiki = form.get('wiki') === '1';
        const fullText = wiki || form.get('volltext') === '1';
        const doc = must(form.get('id'));
        mustWrite(doc);
        const draft = wiki ? draftable() : null;
        // Erst gelesen (`read_at`, Datum für `gelesen:`), dann die Notiz, dann der Status.
        store.setStatus(doc.id, doc.status, { read: true });
        // `ingest: offen` (für den Skill) nur, wenn das Cockpit nicht selbst entwirft; ein altes nimmt es zurück.
        toVault(doc, { read: true, fullText, ...(draft?.ok ? { markIngest: false, claimIngest: true } : {}) });
        const r = store.setStatus(doc.id, 'archiv');
        if (!wiki) return decided(fullText ? 'Mit Volltext im Vault' : 'Im Vault', r);
        return decided(`Im Vault, ${draft.ok ? requestDraft(doc) : `ohne Entwurf fürs Wiki (${draft.reason})`}`, r);
      },
      /** „Im Vault ablegen“ aus Eingang oder Stapel: ungelesen, immer mit Volltext; verlässt Eingang und Stapel. */
      async '/aktion/lesen/ablegen'(form) {
        const doc = must(form.get('id'));
        if (!['eingang', 'stapel', 'abgelegt'].includes(doc.status)) throw new ActionError(`Liegt nicht mehr in Eingang oder Stapel: ${name(doc)}`, 409);
        toVault(doc, { read: false, fullText: true });
        return decided('Im Vault abgelegt', store.setStatus(doc.id, 'abgelegt'));
      },
      /** Lesefortschritt (`fortschritt` 0..1, `anker` Zeichen im Lesetext); still, ohne Meldung. */
      async '/aktion/lesen/doc/fortschritt'(form) {
        const progress = form.get('fortschritt');
        if (!progress) throw new ActionError('Fortschritt fehlt');
        const anchor = form.get('anker');
        const doc = await asAction(() => store.setProgress(form.get('id'), progress, /^\d{1,8}$/.test(anchor ?? '') ? anchor : undefined));
        return { message: '', progress: doc.progress };
      },
    },
  };
}
