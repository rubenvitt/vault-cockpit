/**
 * Gemeinsamer Rahmen aller Cockpit-Seiten: `<head>` (Stylesheet mit
 * Versions-Parameter, PWA-Manifest, Icons), die Kopfzeile mit Navigation,
 * die auf dem iPhone als Leiste unten erscheint, und die Umschalter darunter.
 */

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Adressen der eigenen Dateien. `createWebHttp` hängt beim Start einen
 * Inhalts-Hash an, damit nach einem Deploy kein altes CSS aus dem Cache kommt.
 */
export const assets = { css: '/static/cockpit.css', ui: '/static/ui.js', js: '/static/cockpit.js', graph: '/static/graph.js', wholeGraph: '/static/graph-alles.js', graphLib: '/static/vendor/graph-lib.js', offline: '/static/offline.js', inbox: '/static/lesen-eingang.js', lesenDoc: '/static/lesen-doc.js', lesenFeeds: '/static/lesen-feeds.js', lesenLinks: '/static/lesen-verbinden.js', lesenIngest: '/static/lesen-ingest.js', fragen: '/static/fragen.js', dokumenteCrypto: '/static/dokumente-crypto.js', dokumente: '/static/dokumente.js' };

export function versionAssets(versions) {
  for (const [key, v] of Object.entries(versions)) if (v && assets[key]) assets[key] = `${assets[key].split('?')[0]}?v=${v}`;
}

/** Farbe der Statusleiste, passend zu `--bg` in cockpit.css. */
export const THEME = { light: '#ffffff', dark: '#0a0a0a' };

/**
 * `script` lädt `/static/cockpit.js`, `scripts` weitere eigene Dateien (z. B. den Graphen).
 * `/static/ui.js` (Rückmeldung beim Tippen) steht an jeder Seite vorn,
 * `/static/offline.js` (Service Worker, Offline-Puffer) hinten.
 */
export function head(title, { script = false, scripts = [] } = {}) {
  return `<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Laterne</title>
<meta name="theme-color" content="${THEME.light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${THEME.dark}" media="(prefers-color-scheme: dark)">
<meta name="color-scheme" content="light dark">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Laterne">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/static/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/icons/apple-touch-icon.png">
<link rel="stylesheet" href="${esc(assets.css)}">
<script src="${esc(assets.ui)}" defer></script>
${script ? `<script src="${esc(assets.js)}" defer></script>` : ''}
${scripts.map((src) => `<script src="${esc(src)}" defer></script>`).join('\n')}
<script src="${esc(assets.offline)}" defer></script>
</head>`;
}

const svg = (path, cls = '') => `<svg viewBox="0 0 24 24" class="icon${cls ? ` ${cls}` : ''}" aria-hidden="true">${path}</svg>`;

export const ICONS = {
  flame: '<path class="fill" d="M12 2C12 2 6 8 6 14a6 6 0 0 0 12 0c0-2.6-1.2-4.6-2.6-6.2-.3 1.6-1.1 2.6-2.2 3.1C13.6 8.4 13.2 5 12 2z"/><path class="fill core" d="M12 11s-3 3-3 5.5a3 3 0 0 0 6 0c0-2-1.6-3.6-3-5.5z"/>',
  week: '<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  review: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  book: '<path d="M4.5 19V5.5A2.5 2.5 0 0 1 7 3h12.5v14.5H7A2.5 2.5 0 0 0 4.5 20 2.5 2.5 0 0 0 7 22.5h12.5M8.5 7.5h7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  logout: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  pen: '<path d="M12 20h8M4 20v-3.5L15.5 5a2.1 2.1 0 0 1 3 3L7 19.5z"/>',
  ask: '<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/><path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.9c0 1.5-2.2 1.9-2.2 3.1M12 16.4v.1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle class="fill" cx="5.5" cy="12" r="1.6"/><circle class="fill" cx="12" cy="12" r="1.6"/><circle class="fill" cx="18.5" cy="12" r="1.6"/>',
  doc: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  graph: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="9" r="2.5"/><circle cx="9" cy="18" r="2.5"/><path d="M8.2 7.2l7.6 1.2M7 8.3l1.4 7.3M16.4 10.9l-5.6 5.6"/>',
  pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
};
export const icon = (name, cls) => svg(ICONS[name], cls);

/**
 * Hauptnavigation wie die Reiter der App (ios/Cockpit/Native/MainView.swift): Heute (das Blatt mit
 * den Bögen), Lesen und Fragen, oben und als Leiste unten. Alles Weitere steht wie in der App
 * hinter Knöpfen: Suche (Befehlspalette), Hinzufügen, Einstellungen und „Mehr“ mit Woche, Phönix,
 * Träume, Dokumenten, Vault, Papierkorb und Zustand (`MORE`).
 */
const NAV = [
  ['heute', '/heute', 'Heute', 'pen'],
  ['lesen', '/lesen', 'Lesen', 'book'],
  ['fragen', '/fragen', 'Fragen', 'ask'],
];

/** Hinter „Mehr“; `current` dieser Seiten markiert den Knopf. Rückblick und Planen sind Ansichten der Woche. */
const MORE = [
  ['woche', '/', 'Woche', 'week'],
  ['phoenix', '/phoenix', 'Phönix', 'flame'],
  ['traeume', '/traeume', 'Träume', 'moon'],
  ['dokumente', '/dokumente', 'Dokumente', 'doc'],
  ['graph', '/graph', 'Vault und Graph', 'graph'],
  ['papierkorb', '/papierkorb', 'Papierkorb', 'trash'],
  ['zustand', '/zustand', 'Zustand', 'pulse'],
];

let navBadges = () => ({});

/** Zahlen an Navigationseinträgen (`{ traeume: 2 }`), z. B. ungesehene Träume; `main.js` meldet den Zähler an. */
export function setNavBadges(provider) {
  navBadges = provider;
}

/**
 * Umschalter im Seitenkopf der Woche: Planen · Woche · Rückblick, alle für
 * dieselbe Woche. `thisWeek`: Die laufende Woche liegt unter `/` (so kennt sie
 * auch der Offline-Speicher). `plan: false`, wenn das Cockpit nicht planen kann.
 */
export function weekSwitch(weekId, current, { plan = true, thisWeek = false } = {}) {
  const q = `?woche=${encodeURIComponent(weekId)}`;
  const items = [...(plan ? [['planen', `/planen${q}`, 'Planen']] : []), ['woche', thisWeek ? '/' : `/${q}`, 'Woche'], ['rueckblick', `/rueckblick${q}`, 'Rückblick']];
  return `<nav class="segments" aria-label="Ansicht der Woche">${items.map(([key, href, label]) => `<a href="${esc(href)}"${key === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
}

/**
 * Unternavigation im Vault: Suche und Graph, dazu die Synthesen (`/wissen`). Fragen ist ein
 * eigener Reiter wie in der App.
 */
export function searchNav(current) {
  const items = [['graph', '/graph', 'Vault'], ['wissen', '/wissen', 'Wissen']];
  return `<nav class="subnav tabs" aria-label="Suche">${items.map(([key, href, label]) => `<a href="${href}" class="subnav-link"${key === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
}

/**
 * Kopfzeile mit Marke, Auslöser der Befehlspalette, den Reitern und den Knöpfen der App
 * (Hinzufügen, Einstellungen, „Mehr“), darunter (in `body`) dieselben Reiter als Leiste für
 * schmale Bildschirme. `links` überschreibt Ziele, z. B. die angezeigte Woche. `alert`
 * (fertiges HTML, siehe health-render.js) steht vor den Knöpfen, etwa der Hinweis auf
 * gestörte Dienste.
 *
 * Zwischen Marke und Reitern steht der Auslöser der Befehlspalette (`data-palette`,
 * /static/ui.js): mit JavaScript öffnet er sie wie ⌘K bzw. Strg+K und zeigt das Kürzel im
 * `<kbd>`, ohne ist er ein Link zur Suche. „Mehr“ ist ein `<details>` und klappt ohne
 * JavaScript auf; die Zahl ungesehener Träume steht am Knopf und am Eintrag.
 */
export function appHeader({ current = null, user = null, links = {}, alert = '' } = {}) {
  let badges = {};
  try {
    badges = navBadges() ?? {};
  } catch {
    /* ohne Zahl: die Kopfzeile darf nie an einem Zähler scheitern */
  }
  const entry = ([key, href, label, ic]) => ({ key, href: links[key] ?? href, label, ic, n: Number(badges[key]) || 0 });
  const items = NAV.map(entry);
  const more = MORE.map(entry);
  const badge = (n) => (n > 0 ? `<span class="nav-badge" aria-label="${n} ungesehen">${n}</span>` : '');
  const here = (key) => (key === current ? ' aria-current="page"' : '');
  const link = (i, cls) => `<a href="${esc(i.href)}" class="${cls}"${here(i.key)}>${icon(i.ic)}<span>${i.label}</span>${badge(i.n)}</a>`;
  const unseen = more.reduce((sum, i) => sum + i.n, 0);
  const inMore = more.some((i) => i.key === current);
  return `<header class="app-header">
  <a href="/heute" class="brand" aria-label="Laterne, zu Heute">${icon('flame', 'brand-mark')}<span class="brand-name">Laterne</span></a>
  <a href="/graph" class="palette-open" data-palette>${icon('search')}<span>Suchen</span><kbd hidden></kbd></a>
  <nav class="app-nav" aria-label="Hauptnavigation">${items.map((i) => link(i, 'nav-link')).join('')}</nav>${alert}
  <div class="app-tools">
    <a href="/lesen/hinzufuegen" class="tool-button" title="Hinzufügen: Adresse speichern oder PDF hochladen" aria-label="Hinzufügen"${here('hinzufuegen')}>${icon('plus')}</a>
    <a href="/einstellungen" class="tool-button" title="Einstellungen" aria-label="Einstellungen"${here('einstellungen')}>${icon('settings')}</a>
    <details class="more-menu">
      <summary class="tool-button" title="Mehr" aria-label="Mehr${unseen ? `, ${unseen} ungesehen` : ''}"${inMore ? ' data-current' : ''}>${icon('more')}${unseen ? '<span class="more-dot" aria-hidden="true"></span>' : ''}</summary>
      <div class="more-panel">
        <nav aria-label="Mehr">${more.map((i) => link(i, 'more-link')).join('')}</nav>
        <form method="post" action="/logout" class="logout"><button type="submit" class="more-link" title="${esc(user ? `Abmelden (${user})` : 'Abmelden')}">${icon('logout')}<span>Abmelden</span></button></form>
      </div>
    </details>
  </div>
</header>
<nav class="tabbar" aria-label="Hauptnavigation unten">${items.map((i) => link(i, 'tab')).join('')}</nav>`;
}
