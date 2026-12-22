import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parseNote } from '../vault/markdown.js';

/**
 * Skills aus dem Vault (`_System/claude-skills/<name>/SKILL.md`), dieselben
 * Dateien, die Claude Code benutzt. Gelesen wird bei jedem Aufruf: Eine
 * Änderung am Skill gilt sofort, eine Kopie gibt es hier nicht.
 *
 * Titel und Untertitel kommen aus der ersten Überschrift („Titel — Untertitel“).
 * `limits` nennt, was der Skill anspricht und es hier nicht gibt.
 */

export const SKILLS_DIR = '_System/claude-skills';
export const QUERY = 'wiki-query';
export const CRYSTALLIZE = 'wiki-crystallize';

/** Liegt der Pfad bei den Skills? Auch über Umwege wie `./`, `//` oder andere Großschreibung. */
export const inSkills = (path) => `${posix.normalize(String(path ?? '')).normalize('NFC').toLowerCase()}/`.startsWith(`${SKILLS_DIR.toLowerCase()}/`);

const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u;
// Diese Unterbefehle von mycel.py ersetzen die Vault-Werkzeuge und Vorschläge.
const MYCEL_OK = ['search', 'graph', 'supersede'];

// shortcut: Erkennung an Stichwörtern, kann danebenliegen; bei Bedarf ein Feld im Frontmatter des Skills.
function limitsOf(body) {
  const mycel = [...body.matchAll(/(?:mycel\.py|`M) +([a-z]+)/g)].some((m) => !MYCEL_OK.includes(m[1]));
  const missing = [
    [/fastmail/i, 'Mail'],
    [/lichtung|fantastical/i, 'Kalender'],
    [/worktime/i, 'Zeiterfassung'],
    [/freshrss/i, 'FreshRSS'],
    [/^\s*```(?:bash|sh|fish)\b|python3 (?!\S*mycel\.py)/m, 'Programme auf dem Mac'],
  ].filter(([re]) => re.test(body)).map(([, label]) => label);
  if (mycel) missing.push('Prüfwerkzeuge des Mycels');
  return missing.length ? `Hier nicht dabei: ${missing.join(', ')}` : null;
}

export function createSkills({ vaultPath, dir = SKILLS_DIR }) {
  const root = join(vaultPath, dir);

  function get(name) {
    if (!NAME.test(String(name ?? ''))) return null;
    let raw;
    try {
      raw = readFileSync(join(root, name, 'SKILL.md'), 'utf8');
    } catch {
      return null;
    }
    const body = parseNote(raw).body.trim();
    const [title, ...rest] = (body.match(/^#\s+(.+)$/m)?.[1] ?? name).split(/\s+[—–]\s+/);
    return { name, title: title.trim(), subtitle: rest.join(' – ').trim() || null, main: name.startsWith('wiki-'), limits: limitsOf(body), body, dir: `${dir}/${name}` };
  }

  function list() {
    let names;
    try {
      names = readdirSync(root);
    } catch {
      return [];
    }
    return names.map(get).filter(Boolean).sort((a, b) => a.title.localeCompare(b.title, 'de'));
  }

  return { get, list };
}
