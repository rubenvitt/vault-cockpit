import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

/**
 * Einrichtungslink des Plugins (VCP-123): obsidian://cockpit-sync setzt URL und
 * Token erst nach Rückfrage. Obsidian selbst gibt es unter Node nicht, deshalb
 * eine kleine Attrappe des Moduls `obsidian`.
 */
const require = createRequire(import.meta.url);

function loadWithFakeObsidian() {
  const opened = [];
  const notices = [];
  const el = () => {
    const node = { texts: [], setText(t) { node.texts.push(t); }, createEl(_tag, { text } = {}) { node.texts.push(text); return el(); }, empty() {} };
    return node;
  };
  class Modal {
    constructor(app) {
      this.app = app;
      this.titleEl = el();
      this.contentEl = el();
      this.buttons = {};
    }
    open() { opened.push(this); }
    close() { this.closed = true; }
  }
  class Setting {
    constructor(container) { this.container = container; }
    addButton(fn) {
      const b = { setButtonText(t) { b.text = t; return b; }, setCta() { return b; }, onClick(f) { b.click = f; return b; } };
      fn(b);
      (this.container.buttons ??= {})[b.text] = b.click;
      return this;
    }
  }
  class Plugin {}
  const fake = { Plugin, PluginSettingTab: class {}, Setting, Notice: class { constructor(t) { notices.push(t); } }, Modal, Platform: {}, requestUrl: () => {}, debounce: (f) => f, setIcon() {} };
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'obsidian' ? fake : load.call(this, request, ...rest);
  };
  const path = require.resolve('../obsidian-plugin/main.js');
  delete require.cache[path];
  try {
    return { PluginClass: require(path), opened, notices };
  } finally {
    Module._load = load;
    delete require.cache[path];
  }
}

function plugin(settings) {
  const { PluginClass, opened, notices } = loadWithFakeObsidian();
  const p = Object.create(PluginClass.prototype);
  p.app = {};
  p.settings = { url: '', token: '', mode: 'compare', state: { cursor: 5, files: { a: 1 } }, compare: { hashes: { a: 'x' }, since: {} }, ...settings };
  p.saved = 0;
  p.saveSettings = async () => { p.saved += 1; };
  p.syncs = 0;
  p.syncNow = () => { p.syncs += 1; };
  return { p, opened, notices };
}

test('Einrichtungslink fragt erst und übernimmt dann URL und Token, der Modus bleibt', async () => {
  const { p, opened } = plugin({ url: 'https://alt.example', token: 'vct_alt' });
  p.setupFromLink({ action: 'cockpit-sync', url: 'https://vault.test', token: 'vct_neu', name: 'iPhone' });
  assert.equal(opened.length, 1);
  assert.equal(p.settings.token, 'vct_alt', 'vor dem Bestätigen ändert sich nichts');
  const modal = opened[0];
  assert.ok(modal.contentEl.texts.some((t) => t.includes('https://vault.test') && t.includes('„iPhone“')));
  assert.ok(modal.contentEl.texts.some((t) => t.includes('Bisher eingetragen: https://alt.example')));
  await modal.contentEl.buttons['Übernehmen']();
  assert.equal(p.settings.url, 'https://vault.test');
  assert.equal(p.settings.token, 'vct_neu');
  assert.equal(p.settings.mode, 'compare');
  assert.deepEqual(p.settings.state, { cursor: null, files: {} }, 'anderer Server: alles neu abgleichen');
  assert.equal(p.saved, 1);
  assert.equal(p.syncs, 1);
  assert.ok(modal.closed);
});

test('Abbrechen lässt alles, wie es war; derselbe Server behält den Stand', async () => {
  const { p, opened } = plugin({ url: 'https://vault.test/', token: 'vct_alt' });
  p.setupFromLink({ action: 'cockpit-sync', url: 'https://vault.test', token: 'vct_neu' });
  opened[0].contentEl.buttons.Abbrechen();
  assert.equal(p.settings.token, 'vct_alt');
  assert.equal(p.saved, 0);
  p.setupFromLink({ action: 'cockpit-sync', url: 'https://vault.test', token: 'vct_neu' });
  await opened[1].contentEl.buttons['Übernehmen']();
  assert.equal(p.settings.state.cursor, 5, 'gleicher Server: kein neuer Vollabgleich');
});

test('unvollständige oder fremde Links öffnen keine Rückfrage', () => {
  const { p, opened, notices } = plugin({});
  p.setupFromLink({ action: 'cockpit-sync', url: 'javascript:alert(1)', token: 'vct_x' });
  p.setupFromLink({ action: 'cockpit-sync', url: 'https://vault.test', token: 'kein-token' });
  p.setupFromLink({ action: 'cockpit-sync' });
  assert.equal(opened.length, 0);
  assert.equal(notices.length, 3);
});
