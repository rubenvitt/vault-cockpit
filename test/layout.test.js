import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appHeader, setNavBadges } from '../src/web/layout.js';

afterEach(() => setNavBadges(() => ({})));

test('Kopfzeile: Reiter der App, der Rest unter „Mehr“', () => {
  const html = appHeader({ current: 'heute' });
  const tabs = html.match(/<nav class="tabbar"[^]*?<\/nav>/)[0];
  assert.deepEqual([...tabs.matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]), ['Heute', 'Lesen', 'Fragen']);
  assert.match(html, /href="\/heute" class="nav-link" aria-current="page"/);
  assert.match(html, /href="\/heute" class="brand"/);
  const more = html.match(/<div class="more-panel">[^]*?<\/div>/)[0];
  assert.deepEqual([...more.matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]), ['Woche', 'Phönix', 'Träume', 'Dokumente', 'Vault und Graph', 'Papierkorb', 'Zustand', 'Abmelden']);
  assert.match(html, /href="\/lesen\/hinzufuegen" class="tool-button"/);
  assert.match(html, /href="\/einstellungen" class="tool-button"/);
});

test('Seite aus „Mehr“ markiert Eintrag und Knopf', () => {
  const html = appHeader({ current: 'traeume' });
  assert.match(html, /href="\/traeume" class="more-link" aria-current="page"/);
  assert.match(html, /<summary class="tool-button"[^>]*data-current>/);
  assert.doesNotMatch(appHeader({ current: 'heute' }), /data-current/);
});

test('Zahl nur bei ungesehenen, am Eintrag und als Punkt am Knopf', () => {
  setNavBadges(() => ({ traeume: 2 }));
  const html = appHeader();
  assert.equal(html.match(/<span class="nav-badge" aria-label="2 ungesehen">2<\/span>/g)?.length, 1);
  assert.match(html, /aria-label="Mehr, 2 ungesehen"/);
  assert.match(html, /more-dot/);
  setNavBadges(() => ({ traeume: 0 }));
  assert.doesNotMatch(appHeader(), /nav-badge|more-dot/);
});

test('werfender Zähler lässt die Kopfzeile stehen', () => {
  setNavBadges(() => {
    throw new Error('kaputt');
  });
  const html = appHeader();
  assert.match(html, /Träume/);
  assert.doesNotMatch(html, /nav-badge/);
});
