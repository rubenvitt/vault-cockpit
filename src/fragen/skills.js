import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parseNote } from '../vault/markdown.js';

/**
 * Skills aus dem Vault (`_System/claude-skills/<name>/SKILL.md`), dieselben
 * Dateien, die Claude Code benutzt. Gelesen wird bei jedem Aufruf: Eine
 * Änderung am Skill gilt sofort, eine Kopie gibt es hier nicht.
 *
 * Der Titel ist die erste Überschrift bis zum Gedankenstrich („Titel — Untertitel“),
 * `description` sagt wie in Claude Code, wofür der Skill da ist.
 */

export const SKILLS_DIR = '_System/claude-skills';
/** Verteilt auf die übrigen; nimmt jede Frage ohne eigenen Skill. */
export const ROUTER = 'wiki';
export const QUERY = 'wiki-query';
export const CRYSTALLIZE = 'wiki-crystallize';

/** Liegt der Pfad bei den Skills? Auch über Umwege wie `./`, `//` oder andere Großschreibung. */
export const inSkills = (path) => `${posix.normalize(String(path ?? '')).normalize('NFC').toLowerCase()}/`.startsWith(`${SKILLS_DIR.toLowerCase()}/`);

const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u;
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
    const { frontmatter, body } = parseNote(raw);
    const [title] = (body.match(/^#\s+(.+)$/m)?.[1] ?? name).split(/\s+[—–]\s+/);
    return { name, title: title.trim(), description: String(frontmatter.description ?? '').replace(/\s+/g, ' ').trim(), body: body.trim(), dir: `${dir}/${name}` };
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

  /** „/name Text“ am Anfang, wie in Claude Code: `{ name, text }`, sonst null. */
  function command(question) {
    const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(question);
    if (!m) return null;
    // Die Tastatur am Telefon schreibt den ersten Buchstaben gern groß.
    const same = (v) => v.normalize('NFC').toLowerCase();
    return { name: list().find((s) => same(s.name) === same(m[1]))?.name ?? m[1], text: m[2] ?? '' };
  }

  return { get, list, command };
}
