// Policy-Filter: Arbeits-Einträge dürfen nur abstrahiert ins private Wiki.

// Kommagetrennte Einträge des Abschnitts, dessen Überschrift mit `prefix` beginnt.
function section(markdown, prefix) {
  const part = markdown.split(/^## /m).slice(1).find((s) => s.startsWith(prefix));
  if (!part) return [];
  return part.split('\n').slice(1).join('\n').split(',')
    .map((s) => s.trim().replace(/`/g, '').trim()).filter(Boolean);
}

export function parsePolicy(markdown) {
  return { terms: section(markdown, 'Deny-Begriffe'), patterns: section(markdown, 'Deny-Quellmuster') };
}

// Groß/klein egal, auch Teilwort-Treffer; liefert den Regel-Begriff.
export function deniedTerm(text, rules) {
  const hay = String(text).toLowerCase();
  return rules.terms.find((t) => hay.includes(t.toLowerCase())) ?? null;
}

export function filterWorkEntry(entry, rules) {
  const text = [entry.title, entry.context, ...entry.bullets, ...entry.insights, ...entry.open].join('\n');
  if (deniedTerm(text, rules)) return null;
  return { ...entry, project: null };
}
