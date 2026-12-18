import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffHtml } from '../src/traum/diff-html.js';

const rows = (html, cls) => [...html.matchAll(new RegExp(`<li class="${cls}">([^<]*)</li>`, 'g'))].map((m) => m[1]);

test('markiert gelöschte und neue Zeilen', () => {
  const html = diffHtml('a\nb\nc\n', 'a\nB\nc\n');
  assert.match(html, /^<ol class="diff">/);
  assert.deepEqual(rows(html, 'del'), ['b']);
  assert.deepEqual(rows(html, 'add'), ['B']);
  assert.deepEqual(rows(html, 'ctx'), ['a', 'c']);
});

test('kürzt lange unveränderte Blöcke', () => {
  const same = Array.from({ length: 20 }, (_, i) => `z${i}`);
  const html = diffHtml([...same, 'alt', ''].join('\n'), [...same, 'neu', ''].join('\n'));
  assert.deepEqual(rows(html, 'gap'), ['… 17 unveränderte Zeilen']);
  assert.deepEqual(rows(html, 'ctx'), ['z17', 'z18', 'z19']);
});

test('kurze unveränderte Blöcke bleiben ganz', () => {
  const html = diffHtml('a\nb\nc\nd\nx\n', 'a\nb\nc\nd\ny\n');
  assert.equal(rows(html, 'gap').length, 0);
  assert.equal(rows(html, 'ctx').length, 4);
});

test('neue Seite ist ganz add, gelöschte ganz del', () => {
  assert.deepEqual(rows(diffHtml(null, 'a\nb\n'), 'add'), ['a', 'b']);
  assert.deepEqual(rows(diffHtml('a\nb\n', null), 'del'), ['a', 'b']);
});

test('escaped Inhalt', () => {
  const html = diffHtml(null, '<script>x</script> [[a]]\n');
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt; [[a]]'));
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<a'));
});

test('zu viele Änderungen', () => {
  assert.equal(diffHtml('a\nb\nc\n', 'x\ny\nz\n', { maxEdits: 2 }), '<p class="meta">Zu viele Änderungen für einen Vergleich.</p>');
});

test('keine Unterschiede', () => {
  assert.equal(diffHtml('a\n', 'a\n'), '<p class="meta">Keine Unterschiede.</p>');
});
