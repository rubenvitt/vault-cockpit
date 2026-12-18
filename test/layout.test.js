import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appHeader, setNavBadges } from '../src/web/layout.js';

afterEach(() => setNavBadges(() => ({})));

test('Kopfzeile enthält Träume in Kopf und Tableiste', () => {
  const html = appHeader({ current: 'traeume' });
  assert.equal(html.match(/href="\/traeume"/g)?.length, 2);
  assert.match(html, /<span>Träume<\/span>/);
  assert.match(html, /href="\/traeume" class="nav-link" aria-current="page"/);
  assert.ok(html.indexOf('/lesen') < html.indexOf('/traeume') && html.indexOf('/traeume') < html.indexOf('href="/graph" class="nav-link"'));
});

test('Zahl nur bei ungesehenen', () => {
  setNavBadges(() => ({ traeume: 2 }));
  assert.equal(appHeader().match(/<span class="nav-badge" aria-label="2 ungesehen">2<\/span>/g)?.length, 2);
  setNavBadges(() => ({ traeume: 0 }));
  assert.doesNotMatch(appHeader(), /nav-badge/);
});

test('werfender Zähler lässt die Kopfzeile stehen', () => {
  setNavBadges(() => {
    throw new Error('kaputt');
  });
  const html = appHeader();
  assert.match(html, /Träume/);
  assert.doesNotMatch(html, /nav-badge/);
});
