import { readPages } from '../lesen/pdf.js';
import { DocumentError } from './store.js';

/**
 * Text eines Uploads für Claude (`dokument_lesen`): PDF-Textebene über unpdf
 * (dieselben Grenzen wie im Lesestapel, `src/lesen/pdf.js`), Textdateien direkt
 * als UTF-8. Bilder → `null` (gehen als Bild an Claude). Lange Texte in
 * Stücken nach Zeichen: `{ text, total, offset, next, pages }`, `next` ist der
 * nächste `offset` oder `null`. Ein PDF ohne Textebene (gescannt) liefert
 * `{ text: '', scanned: true, … }`.
 */

export const DEFAULT_LIMIT = 40000;
const MAX_LIMIT = 200000;

function page(full, { offset = 0, limit = DEFAULT_LIMIT } = {}, pages = null) {
  const total = full.length;
  const lim = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_LIMIT) : DEFAULT_LIMIT;
  const start = Number.isInteger(offset) && offset > 0 ? Math.min(offset, total) : 0;
  const end = Math.min(start + lim, total);
  return { text: full.slice(start, end), total, offset: start, next: end < total ? end : null, pages };
}

export async function extractText({ type, data }, options = {}) {
  if (type === 'text/plain') {
    return page(new TextDecoder('utf-8').decode(data).replace(/^﻿/, ''), options);
  }
  if (type !== 'application/pdf') return null;
  let pages;
  try {
    ({ pages } = await readPages(data));
  } catch (err) {
    throw new DocumentError(err.message, err.status ?? 422);
  }
  const parts = pages.map((t) => t.trim());
  if (!parts.some(Boolean)) return { text: '', total: 0, offset: 0, next: null, pages: pages.length, scanned: true };
  const full = parts.length > 1 ? parts.map((t, i) => `[Seite ${i + 1}]\n${t}`).join('\n\n') : parts[0];
  return page(full, options, pages.length);
}
