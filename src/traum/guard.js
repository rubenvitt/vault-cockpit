import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { relationList } from '../lesen/einpflanzen.js';
import { headingsOf, noteFileName } from '../vault/edit.js';
import { parseNote } from '../vault/markdown.js';

const EDIT_DIRS = ['concepts', 'entities', 'synthesis', 'sources', 'questions', 'procedures'].map((d) => `wiki/${d}/`);
const CREATE_DIRS = ['wiki/concepts', 'wiki/synthesis', 'wiki/procedures'];
const IDEA = /^00-inbox\/Ideen\/[^/]+\.md$/;
// Reihenfolge zählt: „Verbindungen“ vor dem älteren „Querverbindungen“; fehlen beide, legt der Wächter „Verbindungen“ an.
const IDEA_HEADINGS = ['Verbindungen', 'Querverbindungen'];
const STATUS = ['active', 'draft', 'faded', 'stale'];
const CREATE_STATUS = ['draft', 'active'];
const REQUIRED = ['type', 'title', 'summary', 'status', 'confidence', 'tags'];
// Wie im Wiki-Schema (mycel.py lint, Kategorie meta): Einzeiler mit höchstens 80 Zeichen.
const SUMMARY_MAX = 80;
// Datumsfelder einer neuen Seite; fehlen sie, setzt der Wächter den Tag des Laufs ein.
const DATED = ['created', 'updated'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WIKILINK = /^\[\[[^[\]\n]+\]\]$/;
const NEW_ENTRY = { relations: /^[a-z-]+ \[\[[^\]]+\]\]$/, sources: /\[\[[^\]]+\]\]/ };

const denied = (p, why) => new Error(`„${p}“ ist für den Traum nicht freigegeben: ${why}`);
const isLinkList = (v) => [v].flat().length > 0 && [v].flat().every((x) => typeof x === 'string' && WIKILINK.test(x.trim()));
const STRICT_BLOCK = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const LOOSE = null;
/**
 * Frontmatter-Block als roher Text: '' ohne Frontmatter, LOOSE bei einem Öffner, den nur
 * manche Parser akzeptieren (`--- `, BOM, Leerraum davor, kein strikter Abschluss).
 * Der strikte Block reicht immer mindestens so weit wie der von parseNote oder mycel.py.
 */
function frontmatterBlock(s) {
  const strict = s.match(STRICT_BLOCK)?.[0];
  if (strict) return strict;
  return s.trimStart().startsWith('---') ? LOOSE : '';
}
/** Rohwert von `status` im Block, mit Originalschreibung (parseNote macht ihn klein). */
const rawStatus = (block) => block.match(/^status:[ \t]*(["']?)([^"'\r\n]*?)\1[ \t]*\r?$/m)?.[2];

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
  if (!set || typeof set !== 'object' || Object.keys(set).length === 0) throw new Error('Mindestens ein Frontmatter-Feld angeben');
  const next = { ...set };
  for (const [key, value] of Object.entries(set)) {
    if (NEW_ENTRY[key]) {
      const before = relationList(current?.[key]);
      const after = relationList(value);
      const lost = before.filter((r) => !after.includes(r));
      if (lost.length) throw new Error(`${key} nur ergänzen; es fehlten danach: ${lost.join(', ')}`);
      const bad = after.filter((r) => !before.includes(r) && !NEW_ENTRY[key].test(r));
      if (bad.length) {
        const form = key === 'relations' ? '„typ [[Ziel]]“ (Typ klein, mit Bindestrich)' : 'mit einem Wikilink [[…]]';
        throw new Error(`Neue Einträge in ${key} müssen die Form ${form} haben, nicht: ${bad.join(', ')}`);
      }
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

/** Die Überschrift muss genau einmal vorkommen (wie in editor.append), sonst Fehler vor dem Vorher-Stand. */
function checkHeading(content, heading) {
  const wanted = String(heading).replace(/^#+\s*/, '').trim();
  const count = headingsOf(content).filter((h) => h.text === wanted).length;
  if (count !== 1) throw new Error(`Überschrift „${wanted}“ ${count ? `kommt ${count}-mal vor` : 'nicht gefunden'}`);
}

/**
 * Wächter-Editor für den Traum-Agenten. Die Grenzen des Laufs stehen nur hier;
 * der Prompt wiederholt sie bloß. Ein Journal-Text mit Prompt-Injection kann den
 * Agenten also nichts tun lassen, was dieser Editor nicht durchlässt.
 *
 * - Ändern: Seiten unter `wiki/{concepts,entities,synthesis,sources,questions,procedures}/`
 *   (auch Unterordner), nie Log, Index, versteckte Ordner oder durch einen Symlink.
 * - Anlegen: nur in `wiki/concepts`, `wiki/synthesis`, `wiki/procedures`, mit striktem, vollständigem Frontmatter;
 *   `summary` ein Einzeiler mit höchstens 80 Zeichen, fehlende `created`/`updated` setzt der Wächter auf `today`.
 * - Frontmatter: nur `status`, `confirmed`, `decay`, `supersedes`, `superseded_by`,
 *   `relations` und `sources` (beide nur ergänzen). `vault_edit` darf das Frontmatter nicht ändern.
 * - Ideen (`00-inbox/Ideen/*.md`): nur anhängen, unter „Verbindungen“, sonst „Querverbindungen“,
 *   sonst in einem neuen Abschnitt „Verbindungen“ am Ende.
 * - Verschieben nie; höchstens `maxPages` verschiedene Dateien.
 * Vor jeder erlaubten Schreibaktion sichert `snapshots.before` den Vorher-Stand.
 */
export function guardTraumEditor(editor, { index, vaultPath, runId, snapshots, today, maxPages = 30, onWrite = () => {} }) {
  if (!DATE.test(String(today ?? ''))) throw new Error('Wächter braucht today als Datum JJJJ-MM-TT');
  const vaultReal = realpathSync(vaultPath);
  const touched = new Set();
  const created = new Set();
  const exists = (rel) => {
    try {
      lstatSync(join(vaultPath, rel));
      return true;
    } catch {
      return false;
    }
  };
  /** Kein Symlink auf dem Weg: der reale Pfad des nächsten vorhandenen Elements muss genau dort im Vault liegen. */
  const noSymlink = (p) => {
    let rel = p;
    while (rel !== '.' && !exists(rel)) rel = dirname(rel);
    let real = null;
    try {
      real = realpathSync(join(vaultPath, rel));
    } catch {
      /* hängender Symlink */
    }
    if (real !== join(vaultReal, rel)) throw denied(p, 'Symlinks im Pfad sind gesperrt');
  };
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
  // Nur Seiten aus dem Index, ohne Symlink; liefert den aktuellen Inhalt von der Platte.
  const existing = (path) => {
    const c = classify(path);
    noSymlink(c.p);
    const note = index.getNote(c.p);
    if (!note || note.content == null) throw new Error(`Notiz „${c.p}“ wurde nicht gefunden`);
    return { ...c, content: note.content };
  };
  const wikiOnly = (path, what) => {
    const c = existing(path);
    if (c.idea) throw denied(c.p, `${what} ist bei Ideen gesperrt, dort wird nur unter „Verbindungen“ angehängt`);
    return c;
  };

  return {
    touched,
    created,
    replace({ path, oldText, newText, replaceAll = false }) {
      const { p, content } = wikiOnly(path, 'Ersetzen');
      const from = String(oldText ?? '');
      const to = String(newText ?? '');
      if (!from || !content.includes(from)) throw new Error('old_text muss in der Notiz vorkommen und darf nicht leer sein');
      if (from === to) throw new Error('old_text und new_text sind identisch');
      if (!replaceAll && content.split(from).length > 2) throw new Error('old_text kommt mehrfach vor; mehr Kontext angeben oder replace_all setzen');
      const before = frontmatterBlock(content);
      if (before === LOOSE) throw new Error('Die Seite hat kein sauberes Frontmatter (Öffner oder Abschluss nicht genau „---“); vault_edit ist dort gesperrt');
      const after = replaceAll ? content.split(from).join(to) : content.replace(from, () => to);
      // Roher Textvergleich statt geparster Werte: doppelte Schlüssel o. Ä. liest mycel.py anders als parseNote.
      if (frontmatterBlock(after) !== before) throw new Error('Frontmatter nur über vault_set_frontmatter ändern, nicht mit vault_edit');
      return done(editor.replace({ path: reserve(p), oldText, newText, replaceAll }));
    },
    append({ path, text, heading = null }) {
      const { p, idea, content } = existing(path);
      if (!String(text ?? '').trim()) throw new Error('Text darf nicht leer sein');
      if (idea) {
        const asked = heading == null ? null : String(heading).replace(/^#+\s*/, '').trim();
        if (asked !== null && asked !== IDEA_HEADINGS[0]) throw denied(p, `bei Ideen nur Anhängen unter „${IDEA_HEADINGS[0]}“`);
        const present = new Set(headingsOf(content).map((h) => h.text));
        const target = IDEA_HEADINGS.find((h) => present.has(h));
        if (!target) return done(editor.append({ path: reserve(p), text: `\n## ${IDEA_HEADINGS[0]}\n\n${text}`, heading: null }));
        checkHeading(content, target);
        return done(editor.append({ path: reserve(p), text, heading: target }));
      }
      if (heading != null) checkHeading(content, heading);
      // Ohne Überschrift landet der Text am Dateiende; ohne Frontmatter könnte er sonst selbst eines werden.
      else if (!frontmatterBlock(content)) throw new Error('Anhängen ohne Überschrift nur an Seiten mit Frontmatter; eine Überschrift angeben');
      return done(editor.append({ path: reserve(p), text, heading }));
    },
    setFrontmatter({ path, set }) {
      const { p, content } = wikiOnly(path, 'Frontmatter setzen');
      const next = checkFrontmatter(parseNote(content).frontmatter, set);
      return done(editor.setFrontmatter({ path: reserve(p), set: next }));
    },
    create({ folder, name, content }) {
      // Wie editor.create: Schrägstriche am Ende fallen weg; danach exakter Vergleich (ein führender „/“ fällt durch).
      const raw = String(folder ?? '');
      const dir = raw.replace(/\/+$/g, '');
      if (!CREATE_DIRS.includes(dir)) throw denied(raw, `Anlegen nur in ${CREATE_DIRS.join(', ')}`);
      const target = `${dir}/${noteFileName(name)}`;
      const text = String(content ?? '');
      const block = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/)?.[0];
      if (!block) throw new Error('Neue Seite braucht Frontmatter, das mit einer Zeile „---“ beginnt und endet (ohne BOM oder Leerraum davor)');
      // Doppelte Schlüssel liest parseNote (erster) anders als mycel.py (letzter).
      const keys = (block.match(/^[^\s#:-][^:\r\n]*:/gm) ?? []).map((k) => k.slice(0, -1).trim());
      const twice = keys.filter((k, i) => keys.indexOf(k) !== i);
      if (twice.length) throw new Error(`Frontmatter-Schlüssel doppelt: ${[...new Set(twice)].join(', ')}`);
      const fm = parseNote(text).frontmatter;
      const missing = REQUIRED.filter((k) => fm[k] == null || fm[k] === '');
      if (missing.length) throw new Error(`Neue Seite braucht Frontmatter mit ${REQUIRED.join(', ')}; es fehlen: ${missing.join(', ')}`);
      const status = rawStatus(block);
      if (!CREATE_STATUS.includes(status)) throw new Error(`status einer neuen Seite muss genau draft oder active sein, nicht „${status ?? fm.status}“`);
      const summary = String(fm.summary);
      if (/[\r\n]/.test(summary.trim())) throw new Error('summary muss ein Einzeiler sein');
      const len = [...summary.trim()].length;
      if (len > SUMMARY_MAX) throw new Error(`summary darf höchstens ${SUMMARY_MAX} Zeichen haben, nicht ${len}; kürzer fassen`);
      for (const k of DATED) {
        if (keys.includes(k) && !DATE.test(String(fm[k] ?? ''))) throw new Error(`${k} muss ein Datum JJJJ-MM-TT sein, nicht „${fm[k]}“`);
      }
      const add = DATED.filter((k) => !keys.includes(k)).map((k) => `${k}: ${today}`);
      // Vor dem schließenden „---“ einfügen; der Rest der Seite bleibt Byte für Byte, wie der Agent ihn schrieb.
      const page = add.length ? text.replace(block, block.replace(/(\r?\n)---(\r?\n)$/, (_, a, b) => `${a}${add.join(a)}${a}---${b}`)) : text;
      noSymlink(target);
      if (index.getNote(target) || exists(target)) throw new Error(`„${target}“ gibt es schon; bestehende Seiten ändern statt neu anlegen`);
      reserve(target);
      const r = editor.create({ folder: dir, name, content: page });
      if (r?.changed) created.add(r.path);
      return done(r);
    },
    move() {
      throw new Error('Verschieben ist beim Traum gesperrt');
    },
  };
}
