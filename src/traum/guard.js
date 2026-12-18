import { relationList } from '../lesen/einpflanzen.js';
import { noteFileName } from '../vault/edit.js';
import { parseNote } from '../vault/markdown.js';

const EDIT_DIRS = ['concepts', 'entities', 'synthesis', 'sources', 'questions', 'procedures'].map((d) => `wiki/${d}/`);
const CREATE_DIRS = ['wiki/concepts', 'wiki/synthesis', 'wiki/procedures'];
const IDEA = /^00-inbox\/Ideen\/[^/]+\.md$/;
const IDEA_HEADING = 'Verbindungen';
const STATUS = ['active', 'draft', 'faded', 'stale'];
const CREATE_STATUS = ['draft', 'active'];
const REQUIRED = ['type', 'title', 'summary', 'status', 'confidence', 'tags'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WIKILINK = /^\[\[[^[\]\n]+\]\]$/;
const ADD_ONLY = ['relations', 'sources'];

const denied = (p, why) => new Error(`„${p}“ ist für den Traum nicht freigegeben: ${why}`);
const frontmatterBlock = (s) => s.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0] ?? '';
const isLinkList =(v) => [v].flat().length > 0 && [v].flat().every((x) => typeof x === 'string' && WIKILINK.test(x.trim()));

/** Wiki-Seite oder Idee; alles andere (Traversal, versteckte Segmente, Doppel-Slash, andere Ordner) wird abgelehnt. */
function classify(path) {
  const p = String(path ?? '');
  if (!p.endsWith('.md') || p.includes('\\') || p.split('/').some((s) => !s || s === '..' || s.startsWith('.'))) {
    throw denied(p, 'nur relative .md-Pfade ohne „..“ und ohne versteckte Ordner');
  }
  if (EDIT_DIRS.some((d) => p.startsWith(d))) return { p, idea: false };
  if (IDEA.test(p)) return { p, idea: true };
  throw denied(p, `nur Seiten unter ${EDIT_DIRS.join(', ')} und Ideen unter 00-inbox/Ideen/`);
}

/** Prüft die Frontmatter-Änderungen; liefert `set` mit normalisierten Listen für relations/sources. */
function checkFrontmatter(current, set) {
  const next = { ...set };
  for (const [key, value] of Object.entries(set ?? {})) {
    if (ADD_ONLY.includes(key)) {
      const before = relationList(current?.[key]);
      const after = relationList(value);
      const lost = before.filter((r) => !after.includes(r));
      if (lost.length) throw new Error(`${key} nur ergänzen; es fehlten danach: ${lost.join(', ')}`);
      next[key] = after;
    } else if (key === 'status') {
      if (!STATUS.includes(value)) throw new Error(`status muss einer von ${STATUS.join(', ')} sein, nicht „${value}“`);
    } else if (key === 'confirmed') {
      if (typeof value !== 'string' || !DATE.test(value)) throw new Error(`confirmed muss ein Datum JJJJ-MM-TT sein, nicht „${value}“`);
    } else if (key === 'decay') {
      if (typeof value !== 'string' && typeof value !== 'number') throw new Error('decay muss Text oder Zahl sein');
    } else if (key === 'supersedes' || key === 'superseded_by') {
      if (!isLinkList(value)) throw new Error(`${key} muss ein Wikilink [[…]] oder eine Liste davon sein`);
    } else {
      throw new Error(`Frontmatter-Feld „${key}“ ist für den Traum gesperrt; erlaubt sind status, confirmed, decay, supersedes, superseded_by, relations, sources`);
    }
  }
  return next;
}

/**
 * Wächter-Editor für den Traum-Agenten. Die Grenzen des Laufs stehen nur hier;
 * der Prompt wiederholt sie bloß. Ein Journal-Text mit Prompt-Injection kann den
 * Agenten also nichts tun lassen, was dieser Editor nicht durchlässt.
 *
 * - Ändern: Seiten unter `wiki/{concepts,entities,synthesis,sources,questions,procedures}/`
 *   (auch Unterordner), nie Log, Index oder versteckte Ordner.
 * - Anlegen: nur in `wiki/concepts`, `wiki/synthesis`, `wiki/procedures`, mit vollständigem Frontmatter.
 * - Frontmatter: nur `status`, `confirmed`, `decay`, `supersedes`, `superseded_by`,
 *   `relations` und `sources` (beide nur ergänzen). `vault_edit` darf das Frontmatter nicht ändern.
 * - Ideen (`00-inbox/Ideen/*.md`): nur anhängen unter „Verbindungen“.
 * - Verschieben nie; höchstens `maxPages` verschiedene Dateien.
 * Vor jeder erlaubten Schreibaktion sichert `snapshots.before` den Vorher-Stand.
 */
export function guardTraumEditor(editor, { index, runId, snapshots, maxPages = 30, onWrite = () => {} }) {
  const touched = new Set();
  const created = new Set();
  // Erst alles prüfen, dann Seitenzahl, dann Vorher-Stand: Abgelehntes hinterlässt keinen Snapshot.
  const reserve = (p) => {
    if (!touched.has(p) && touched.size >= maxPages) throw new Error(`Höchstens ${maxPages} Seiten je Traum-Lauf; „${p}“ bleibt unverändert`);
    snapshots.before(runId, p);
    return p;
  };
  const done = (r) => {
    if (r?.changed) {
      touched.add(r.path);
      onWrite(r.path);
    }
    return r;
  };
  // Nur Seiten aus dem Index; sonst entstünde für einen Tippfehler ein Vorher-Stand.
  const existing = (path) => {
    const c = classify(path);
    if (!index.getNote(c.p)) throw new Error(`Notiz „${c.p}“ wurde nicht gefunden`);
    return c;
  };
  const wikiOnly = (path, what) => {
    const { p, idea } = existing(path);
    if (idea) throw denied(p, `${what} ist bei Ideen gesperrt, nur Anhängen unter „${IDEA_HEADING}“`);
    return p;
  };
  const frontmatterOf = (p) => parseNote(index.getNote(p)?.content ?? '').frontmatter;

  return {
    touched,
    created,
    replace({ path, oldText, newText, replaceAll = false }) {
      const p = wikiOnly(path, 'Ersetzen');
      const content = index.getNote(p)?.content ?? '';
      const from = String(oldText ?? '');
      const to = String(newText ?? '');
      if (!from || !content.includes(from)) throw new Error('old_text muss in der Notiz vorkommen und darf nicht leer sein');
      const after = replaceAll ? content.split(from).join(to) : content.replace(from, () => to);
      // Roher Textvergleich statt geparster Werte: doppelte Schlüssel o. Ä. liest mycel.py anders als parseNote.
      if (frontmatterBlock(content) !== frontmatterBlock(after)) {
        throw new Error('Frontmatter nur über vault_set_frontmatter ändern, nicht mit vault_edit');
      }
      return done(editor.replace({ path: reserve(p), oldText, newText, replaceAll }));
    },
    append({ path, text, heading = null }) {
      const { p, idea } = existing(path);
      if (idea) {
        const wanted = String(heading ?? '').replace(/^#+\s*/, '').trim();
        if (wanted !== IDEA_HEADING) throw denied(p, `bei Ideen nur Anhängen unter „${IDEA_HEADING}“`);
        return done(editor.append({ path: reserve(p), text, heading: wanted }));
      }
      return done(editor.append({ path: reserve(p), text, heading }));
    },
    setFrontmatter({ path, set }) {
      const p = wikiOnly(path, 'Frontmatter setzen');
      const next = checkFrontmatter(frontmatterOf(p), set);
      return done(editor.setFrontmatter({ path: reserve(p), set: next }));
    },
    create({ folder, name, content }) {
      // Wie editor.create: Schrägstriche am Rand fallen weg; danach exakter Vergleich.
      const dir = String(folder ?? '').replace(/^\/+|\/+$/g, '');
      if (!CREATE_DIRS.includes(dir) || String(folder ?? '').startsWith('/')) throw denied(String(folder ?? ''), `Anlegen nur in ${CREATE_DIRS.join(', ')}`);
      const target = `${dir}/${noteFileName(name)}`;
      const fm = parseNote(String(content ?? '')).frontmatter;
      const missing = REQUIRED.filter((k) => fm[k] == null || fm[k] === '');
      if (missing.length) throw new Error(`Neue Seite braucht Frontmatter mit ${REQUIRED.join(', ')}; es fehlen: ${missing.join(', ')}`);
      if (!CREATE_STATUS.includes(fm.status)) throw new Error(`status einer neuen Seite muss draft oder active sein, nicht „${fm.status}“`);
      if (index.getNote(target)) throw new Error(`„${target}“ gibt es schon; bestehende Seiten ändern statt neu anlegen`);
      reserve(target);
      const r = editor.create({ folder: dir, name, content });
      if (r?.changed) created.add(r.path);
      return done(r);
    },
    move() {
      throw new Error('Verschieben ist beim Traum gesperrt');
    },
  };
}
