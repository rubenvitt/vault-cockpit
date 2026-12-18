// Policy-Filter: Arbeits-Einträge dürfen nur abstrahiert ins private Wiki.

// Kommagetrennte Einträge des Abschnitts, dessen Überschrift mit `prefix` beginnt.
function section(markdown, prefix) {
  const part = markdown.split(/^## /m).slice(1).find((s) => s.startsWith(prefix));
  if (!part) return [];
  return part.split('\n').slice(1).join('\n').split(',')
    .map((s) => s.trim().replace(/`/g, '').trim()).filter(Boolean);
}

export function parsePolicy(markdown) {
  const terms = section(markdown, 'Deny-Begriffe');
  // Fail-closed: ohne Begriffe würde der Filter alles durchlassen.
  if (!terms.length) throw new Error('Traum-Policy: keine Deny-Begriffe gefunden – Lauf abgebrochen');
  return { terms, patterns: section(markdown, 'Deny-Quellmuster') };
}

// Vergleichsform: NFC, klein, ß=ss, ä/ö/ü=ae/oe/ue, Leerraum gefaltet.
const UMLAUT = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };
export const fold = (s) => String(s ?? '').normalize('NFC').toLowerCase().replace(/[äöüß]/g, (c) => UMLAUT[c]).replace(/\s+/g, ' ');

// Groß/klein egal, auch Teilwort-Treffer; liefert den Regel-Begriff.
export function deniedTerm(text, rules) {
  const hay = fold(text);
  return rules.terms.find((t) => hay.includes(fold(t))) ?? null;
}

export function filterWorkEntry(entry, rules) {
  const text = [entry.title, entry.context, ...(entry.bullets ?? []), ...(entry.insights ?? []), ...(entry.open ?? [])].join('\n');
  if (deniedTerm(text, rules)) return null;
  return { ...entry, project: null };
}
