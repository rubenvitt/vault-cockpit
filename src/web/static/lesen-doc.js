// Leseansicht (VCP-71, src/lesen/doc.js): Fortschritt speichern, Verbinden, Schriftgröße, Fokus (nur der Text) und Tastenkürzel. Braucht /static/cockpit.js
// (window.cockpit) davor. Ohne Script bleibt der Text lesbar, jede Entscheidung
// (Fertig, weg · In den Vault) ist ein Formular.
//
// Anker zählen Zeichen in `textContent` von `.lesen-text`, genau wie
// src/lesen/anchor.js auf dem Server. Deshalb steht dort nur der Artikel. Auch der Strich am
// aktiven Absatz (`.lesen-fokus`) hängt am Leser, nicht im Lesetext.
//
// „Verbinden“ (VCP-73) geht als Ereignis `lesen:verbinden` (`detail`: { docId, anchor?,
// highlightId? }) an /static/lesen-verbinden.js: für eine Auswahl, den aktiven Absatz
// oder eine gespeicherte Markierung (neue lassen sich nicht mehr anlegen).
//
// Ohne Netz oder auf der gespeicherten Seite (VCP-80) gehen Fortschritt und
// Entscheidungen in den Puffer von /static/offline.js (`window.cockpitPuffer`)
// und von dort später raus, auch wenn erst das Senden zeigt, dass kein Netz da
// ist (Funkloch, VCP-87).
(() => {
  'use strict';

  const bar = document.querySelector('.lesen-selbar');
  if (!bar || !window.cockpit || !document.querySelector('.lesen-reader')) return;
  const { toast, csrf } = window.cockpit;
  const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figure, table, dt, dd';
  // Nach einem Formular aus /static/cockpit.js wird `main` ausgetauscht: Elemente immer frisch holen.
  const reader = () => document.querySelector('.lesen-reader');
  const textEl = () => document.querySelector('.lesen-text');
  const docId = () => reader()?.dataset.doc;
  const html = document.documentElement;
  html.classList.add('lesen-js');
  // offline.js läuft nach diesem Skript: erst beim Aufruf nachsehen.
  const puffer = () => window.cockpitPuffer;
  const BUFFERED = {
    '/aktion/lesen/doc/fortschritt': 'Lesefortschritt',
    '/aktion/lesen/doc/status': 'Status',
    '/aktion/lesen/doc/fertig': 'Fertig, weg',
    '/aktion/lesen/doc/vault': 'In den Vault',
  };

  /** Zeichen im Lesetext vor (`node`, `offset`). */
  function offsetOf(root, node, offset) {
    const r = document.createRange();
    r.selectNodeContents(root);
    r.setEnd(node, offset);
    return r.toString().length;
  }

  /** Anker der Auswahl, wenn sie ganz im Lesetext liegt: { quote }. */
  function anchorOf(sel) {
    const root = textEl();
    if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null;
    if (!root.contains(sel.getRangeAt(0).commonAncestorContainer)) return null;
    const quote = sel.toString();
    return quote.trim() ? { quote } : null;
  }

  // --- Leiste für Auswahl und Markierungen -----------------------------------

  // Unten fixiert, nicht an der Auswahl: Dort zeigt iOS sein eigenes Menü.
  // `current` ist { anchor } für eine neue Auswahl oder { id } für eine angetippte Markierung.
  let current = null;
  let hideTimer = null;

  function show(state) {
    clearTimeout(hideTimer);
    current = state;
    bar.hidden = false;
  }
  function hide() {
    current = null;
    bar.hidden = true;
  }

  // `selectionchange` statt `mouseup`: kommt auch, wenn man die Auswahl auf dem iPhone mit den Griffen zieht.
  document.addEventListener('selectionchange', () => {
    const anchor = anchorOf(getSelection());
    if (anchor) return show({ anchor });
    // Verzögert: Ein Tipp auf die Leiste hebt die Auswahl auf dem iPhone auf, bevor `click` ankommt.
    if (current?.anchor) {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, 400);
    }
  });
  // Am Desktop behält die Auswahl so ihren Stand, während man klickt.
  bar.addEventListener('mousedown', (e) => e.preventDefault());
  bar.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('button[data-cmd=link]')) link();
  });
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element) || bar.contains(e.target)) return;
    const mark = e.target.closest('.lesen-text mark[data-hl]');
    if (mark && getSelection().isCollapsed) show({ id: mark.dataset.hl });
    else if (current?.id) hide();
  });

  function link(s = current) {
    if (!s) return;
    document.dispatchEvent(new CustomEvent('lesen:verbinden', { cancelable: true, detail: { docId: docId(), anchor: s.anchor ?? null, highlightId: s.id ?? null } }));
  }

  // --- Ohne Netz: Puffer -------------------------------------------------------

  /**
   * Legt die Aktion in den Puffer. Schlüssel: Aktion und Dokument, damit nur
   * der letzte Stand rausgeht. `true`, wenn es geklappt hat.
   */
  async function buffer(action, fields, { quiet = false } = {}) {
    const p = puffer();
    const title = document.querySelector('.lesen-doc-head h1')?.textContent ?? '';
    // Das CSRF-Token holt der Puffer beim Nachsenden frisch; `back` braucht nur der Weg ohne JavaScript.
    const rest = { ...fields };
    delete rest.csrf;
    delete rest.back;
    const ok = p ? await p.queue({ id: `${action}:${rest.id}`, action, fields: rest, label: `${BUFFERED[action]}: ${title}`, quiet }) : false;
    if (quiet) return ok;
    if (!ok) {
      toast('Ohne Netz, und dieses Gerät kann gerade nichts zwischenspeichern. Nichts gespeichert.', { kind: 'error' });
      return false;
    }
    toast(`${BUFFERED[action]} wartet auf Netz und geht automatisch raus.`);
    return true;
  }

  // Entscheidungen ohne Netz (Fertig, weg · In den Vault · Zurück auf den Stapel): in den Puffer, der Server
  // schreibt die Notiz beim Nachsenden. Die Knöpfe bleiben, wie sie sind; die Meldung sagt, dass es wartet.
  const decision = (form) => buffer(form.getAttribute('action'), Object.fromEntries(new FormData(form)));
  document.addEventListener(
    'submit',
    async (e) => {
      const form = e.target;
      if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-decide') || !puffer()?.offline()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      await decision(form);
    },
    true,
  );
  // Funkloch: `navigator.onLine` sagt true, das Senden über cockpit.js scheitert. Dann fragt es hier nach.
  window.cockpitLesen = { decision: (form) => (form.hasAttribute('data-decide') && BUFFERED[form.getAttribute('action')] ? decision(form) : Promise.resolve(false)) };

  // --- Fortschritt ------------------------------------------------------------

  let best = Number(document.querySelector('.lesen-progress progress')?.value) || 0;
  let dirty = false;
  let saveTimer = null;

  /** Anteil bis zum unteren Bildrand und Anfang des obersten sichtbaren Absatzes. */
  function position(withAnchor) {
    const root = textEl();
    if (!root) return null;
    const rect = root.getBoundingClientRect();
    const progress = rect.height ? Math.min(1, Math.max(0, (innerHeight - rect.top) / rect.height)) : 1;
    if (!withAnchor) return { progress };
    let anchor = 0;
    for (const b of root.querySelectorAll(BLOCKS)) {
      if (b.getBoundingClientRect().bottom > 0) {
        anchor = offsetOf(root, b, 0);
        break;
      }
    }
    return { progress, anchor };
  }

  function showProgress() {
    const p = position(false);
    if (!p) return;
    best = Math.max(best, p.progress);
    const meter = document.querySelector('.lesen-progress progress');
    if (meter) meter.value = best;
    const rest = document.querySelector('[data-rest]');
    const minutes = Number(reader()?.dataset.minutes) || 0;
    if (rest) rest.textContent = best >= 1 ? 'gelesen' : minutes ? `noch ${Math.max(1, Math.ceil(minutes * (1 - best)))} min` : '';
  }

  /** Speichert den Stand; `keepalive`, damit es auch beim Verlassen der Seite ankommt. */
  function save(keepalive = false) {
    clearTimeout(saveTimer);
    if (!dirty) return;
    dirty = false;
    const p = position(true);
    if (!p) return;
    // Zurückblättern senkt den Fortschritt nicht, verschiebt aber die Stelle zum Weiterlesen.
    const fields = { id: docId(), fortschritt: Math.max(best, p.progress).toFixed(3), anker: String(p.anchor) };
    const later = () => buffer('/aktion/lesen/doc/fortschritt', fields, { quiet: true });
    if (puffer()?.offline()) return void later();
    const body = new URLSearchParams({ csrf: csrf(), ...fields });
    fetch('/aktion/lesen/doc/fortschritt', { method: 'POST', keepalive, credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body }).catch(later);
  }

  addEventListener(
    'scroll',
    () => {
      dirty = true;
      showProgress();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 1500);
    },
    { passive: true },
  );
  addEventListener('pagehide', () => save(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') save(true);
  });

  // --- Darstellung --------------------------------------------------------------

  // Schriftgröße, Schriftart und „Fokus“ (nur der Text: `data-read-nur-text` am <html>, cockpit.css
  // blendet dann Unternavigation und Seitenspalten aus). Am <html> wie die Schrift, weil
  // /static/cockpit.js nach einem Formular `main` austauscht und der Stand das überstehen soll.
  const PREFS = 'lesen-darstellung';
  let prefs = { size: 3, sans: false, nurText: false };
  try {
    prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') };
  } catch {
    /* privater Modus: Standard */
  }
  function applyPrefs() {
    html.dataset.readSize = String(prefs.size);
    html.toggleAttribute('data-read-sans', prefs.sans);
    html.toggleAttribute('data-read-nur-text', Boolean(prefs.nurText));
    for (const b of document.querySelectorAll('[data-font]')) b.setAttribute('aria-pressed', String(prefs.sans));
    for (const b of document.querySelectorAll('[data-nur-text]')) b.setAttribute('aria-pressed', String(Boolean(prefs.nurText)));
    try {
      localStorage.setItem(PREFS, JSON.stringify(prefs));
    } catch {
      /* egal */
    }
  }
  applyPrefs();
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('.lesen-view button') : null;
    if (!b) return;
    if (b.dataset.size) prefs.size = Math.min(5, Math.max(1, prefs.size + Number(b.dataset.size)));
    else if (b.hasAttribute('data-font')) prefs.sans = !prefs.sans;
    else if (b.hasAttribute('data-nur-text')) prefs.nurText = !prefs.nurText;
    else return;
    applyPrefs();
  });

  // --- Tastenkürzel -------------------------------------------------------------

  // --- Aktiver Absatz ------------------------------------------------------------

  // Wie bei Readwise: Ein Strich am linken Rand zeigt den aktiven Absatz. J/K und ↓/↑ schieben ihn
  // weiter, ein Klick setzt ihn, beim Scrollen wandert er mit, sobald er aus dem Bild ist.
  // Ohne Auswahl wirkt L auf ihn. Gemerkt wird die Nummer des Absatzes, weil
  // cockpit.js nach einem Formular `main` austauscht.
  // Bezugslinie ist `scroll-margin-top` der Absätze (cockpit.css), damit der Fortschrittsbalken nichts verdeckt.
  const LINE = 64;
  let active = -1;
  // Bis dahin scrollt J/K selbst: Der Strich bleibt, wo die Taste ihn hingesetzt hat.
  let steerUntil = 0;
  const fokus = document.createElement('div');
  fokus.className = 'lesen-fokus';
  fokus.setAttribute('aria-hidden', 'true');
  fokus.hidden = true;

  /** Absätze des Lesetexts, ohne die in einem anderen Absatz (Absätze im Zitat zählen nicht einzeln). */
  const blocks = () => [...(textEl()?.querySelectorAll(BLOCKS) ?? [])].filter((b) => !b.parentElement.closest(BLOCKS));
  const activeBlock = () => blocks()[active] ?? null;
  const inView = (r) => r.bottom > LINE && r.top < innerHeight;

  /** Strich neben den aktiven Absatz setzen; nach neuem `main` neu einhängen. */
  function place() {
    const b = activeBlock();
    const r = reader();
    if (!b || !r) return void (fokus.hidden = true);
    if (fokus.parentElement !== r) r.append(fokus);
    const top = b.getBoundingClientRect().top - r.getBoundingClientRect().top;
    fokus.style.top = `${top}px`;
    fokus.style.height = `${b.getBoundingClientRect().height}px`;
    fokus.hidden = false;
  }

  function activate(i) {
    active = i;
    place();
  }

  /** Erster Absatz, der unter dem Fortschrittsbalken zu sehen ist. */
  const firstVisible = () => blocks().findIndex((b) => b.getBoundingClientRect().bottom > LINE + 4);

  /** Aktiven Absatz einen weiter (`1`) oder zurück (`-1`); scrollt nur, wenn er nicht ganz zu sehen ist. */
  function step(dir) {
    const all = blocks();
    if (!all.length) return;
    const now = all[active];
    const i = now && inView(now.getBoundingClientRect()) ? Math.min(all.length - 1, Math.max(0, active + dir)) : Math.max(0, firstVisible());
    activate(i);
    const r = all[i].getBoundingClientRect();
    if (r.top >= LINE - 4 && r.bottom <= innerHeight) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    steerUntil = Date.now() + (smooth ? 800 : 100);
    all[i].scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  }

  /** Ragt der aktive (sichtbare) Absatz nach unten (`1`) oder oben (`-1`) aus dem Bild? Dann ist er noch nicht zu Ende gelesen. */
  function overhangs(dir) {
    const b = activeBlock();
    if (!b) return false;
    const r = b.getBoundingClientRect();
    if (!inView(r)) return false;
    return dir > 0 ? r.bottom > innerHeight + 1 : r.top < LINE - 4;
  }

  addEventListener(
    'scroll',
    () => {
      if (Date.now() < steerUntil) return;
      const b = activeBlock();
      if (!b || !inView(b.getBoundingClientRect())) activate(firstVisible());
    },
    { passive: true },
  );
  // Bilder laden nach, Schriftgröße und Fensterbreite ändern sich: Der Strich zieht mit.
  if (window.ResizeObserver) new ResizeObserver(() => place()).observe(document.body);
  document.addEventListener('DOMContentLoaded', () => requestAnimationFrame(() => activate(firstVisible())));
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element) || !getSelection().isCollapsed) return;
    const b = e.target.closest(BLOCKS);
    const i = b ? blocks().findIndex((x) => x === b || x.contains(b)) : -1;
    if (i !== -1) activate(i);
  });

  /** Markierung, die den ganzen Absatz deckt (sonst `null`). */
  function wholeHighlight(b) {
    const marks = [...b.querySelectorAll('mark[data-hl]')];
    const id = marks[0]?.dataset.hl;
    if (!id || marks.some((m) => m.dataset.hl !== id)) return null;
    const squash = (s) => s.replace(/\s+/g, '');
    return squash(marks.map((m) => m.textContent).join('')) === squash(b.textContent) ? id : null;
  }

  /** L ohne Auswahl: auf den aktiven Absatz. */
  function linkBlock() {
    const b = activeBlock();
    if (!b) return;
    const id = wholeHighlight(b);
    const quote = b.textContent.trim();
    if (!id && !quote) return toast('In diesem Absatz gibt es keinen Text zum Verbinden.');
    link(id ? { id } : { anchor: { quote } });
  }

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const key = e.key.toLowerCase();
    if (key === 'l') {
      e.preventDefault();
      if (current) link();
      else linkBlock();
    } else if (key === 'e' || key === 'v') {
      // E: Fertig, weg · V: In den Vault (mit der Wahl im Formular).
      e.preventDefault();
      document.querySelector(`form[data-decide=${key === 'e' ? 'fertig' : 'vault'}]`)?.requestSubmit();
    } else if (key === 'j' || key === 'k') {
      e.preventDefault();
      step(key === 'j' ? 1 : -1);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey) {
      // Pfeiltasten wie J/K. Ragt der aktive Absatz in diese Richtung aus dem Bild, scrollt erst der Browser wie gewohnt.
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      if (overhangs(dir)) return;
      e.preventDefault();
      step(dir);
    } else if (key === 'f') {
      // F: Fokus an oder aus. Auf schmalen Bildschirmen gibt es keine Seitenspalten, dort ändert es nichts.
      e.preventDefault();
      prefs.nurText = !prefs.nurText;
      applyPrefs();
    }
  });
})();
