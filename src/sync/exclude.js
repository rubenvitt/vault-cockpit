/**
 * Ausschlussliste des eigenen Syncs (VCP-139): Glob-Muster aus den
 * Einstellungen (Einstellungen → Sync), die weder Server noch Geräte
 * abgleichen, etwa `__pycache__/` oder `*.pyc`.
 *
 * Schreibweise wie in `.gitignore`, vereinfacht:
 * - Ohne „/“ gilt ein Muster für einen Namen auf jeder Ebene: `*.pyc` trifft
 *   jede Datei mit der Endung, `__pycache__` jeden Ordner (samt Inhalt) und
 *   jede Datei mit dem Namen.
 * - Mit „/“ gilt es ab der Wurzel des Vaults: `20-lebensbereiche/repomix-output.xml`,
 *   `_System/**\/scripts/*.pyc`; ein führendes „/“ ist erlaubt.
 * - Ein „/“ am Ende trifft nur Ordner: `__pycache__/`.
 * - `*` steht für beliebig viele Zeichen außer „/“, `?` für eines, `**` für
 *   beliebig viele Ebenen.
 * - Trifft ein Muster einen Ordner, ist alles darin ausgeschlossen.
 *
 * Das Obsidian-Plugin hat eine Kopie davon (`compileExclude` in
 * obsidian-plugin/main.js, ohne Build-Schritt); test/sync-exclude.test.js
 * prüft, dass beide gleich entscheiden. Der Server schickt die Liste in
 * `state` und `changes` mit, die Geräte richten sich danach.
 */

/** Was ohne eigene Einstellung ausgeschlossen ist. */
export const DEFAULT_SYNC_EXCLUDE = ['__pycache__/', '*.pyc'];
export const MAX_EXCLUDE_PATTERNS = 100;
export const MAX_EXCLUDE_LENGTH = 200;

function globToRegex(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const before = i === 0 || glob[i - 1] === '/';
      const after = glob[i + 2] === '/';
      if (before && after) {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** Ein Muster als Prüfer `(segments, isDir) → bool` für einen Pfad oder Ordner. */
function compileOne(raw) {
  let p = String(raw).trim().normalize('NFC');
  const dirOnly = p.endsWith('/');
  p = p.replace(/\/+$/, '').replace(/^\.\//, '');
  const anchored = p.includes('/');
  p = p.replace(/^\/+/, '');
  if (!p) return null;
  const re = globToRegex(p);
  return (parts, isDir) => {
    // Jeder Ordner auf dem Weg und (außer bei „nur Ordner“) der Pfad selbst.
    const last = isDir || !dirOnly ? parts.length : parts.length - 1;
    for (let n = 1; n <= last; n += 1) {
      if (anchored ? re.test(parts.slice(0, n).join('/')) : re.test(parts[n - 1])) return true;
    }
    return false;
  };
}

/**
 * Macht aus einer Musterliste eine Prüffunktion `(path, isDir = false) → bool`
 * für Vault-relative Pfade mit „/“. Leere Muster fallen weg.
 */
export function compileExclude(patterns) {
  const tests = (patterns ?? []).map(compileOne).filter(Boolean);
  if (!tests.length) return () => false;
  return (path, isDir = false) => {
    const parts = String(path).normalize('NFC').split('/');
    return tests.some((t) => t(parts, isDir));
  };
}

export class ExcludeError extends Error {}

/**
 * Prüft eine Musterliste aus den Einstellungen und gibt sie bereinigt zurück
 * (ohne Leere und Doppelte). Abgelehnt: zu lang, Steuerzeichen, Backslash,
 * „..“, und Muster, die den ganzen Vault träfen.
 */
export function cleanExclude(list) {
  const out = [];
  for (const raw of list ?? []) {
    const p = String(raw ?? '').trim();
    if (!p || out.includes(p)) continue;
    if (p.length > MAX_EXCLUDE_LENGTH) throw new ExcludeError(`Muster „${p.slice(0, 40)}…“ ist zu lang (höchstens ${MAX_EXCLUDE_LENGTH} Zeichen)`);
    if (/[\u0000-\u001f\u007f\\]/.test(p)) throw new ExcludeError(`Muster „${p}“ enthält unzulässige Zeichen`);
    if (p.split('/').includes('..')) throw new ExcludeError(`Muster „${p}“ darf kein „..“ enthalten`);
    const test = compileExclude([p]);
    if (!p.replace(/[/.]/g, '') || ['Notiz.md', 'Ordner/Notiz.md', 'a/b/c.pdf'].every((path) => test(path))) {
      throw new ExcludeError(`Muster „${p}“ schlösse den ganzen Vault aus`);
    }
    out.push(p);
  }
  if (out.length > MAX_EXCLUDE_PATTERNS) throw new ExcludeError(`Höchstens ${MAX_EXCLUDE_PATTERNS} Ausschlussmuster`);
  return out;
}
