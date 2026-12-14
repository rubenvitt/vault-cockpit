import { DocumentError, INBOX_DAYS, isDocumentId, checkUpload } from './store.js';
import { extractText } from './extract.js';
import {
  renderDocumentNote, parseDeadlines, normalizeTags, linkTarget, isIsoDate, dateIn, addDays, addMonths,
  FIELD_KEY, RESERVED_FIELDS, NoteError, TIME_ZONE,
} from './note.js';
import { assertNoteFolder } from '../vault/policy.js';
import { noteFileName } from '../vault/edit.js';

/**
 * Dokumente für Claude (VCP-154, MCP-Werkzeuge `dokument_*`): Eingang ansehen,
 * lesen, einsortieren (Original verschlüsseln, Notiz anlegen, Fristen nach
 * Zunder), verwerfen und kommende Fristen aus allen `type: dokument`-Notizen.
 *
 * Einsortieren prüft erst alle Eingaben und den Schlüsselbund, dann:
 *   1. Original verschlüsseln (Eingang ist danach leer),
 *   2. Notiz anlegen (`editor.create`, Ordner wie beim Anlegen aus Folgen/Fragen),
 *   3. Fristen als Zunder-Aufgaben (`clientRef dokument:<id>:<n>`, idempotent),
 *   4. Aufgaben-Kennungen in die Notiz schreiben.
 * Scheitert 2., liegt das Original schon verschlüsselt; die Meldung nennt die
 * ID, mit der sich erneut einsortieren lässt (bei `fileDirect` wird das
 * Original stattdessen wieder gelöscht). Fehler bei 3./4. sind Hinweise
 * (`warnings`), die Notiz bleibt.
 */

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
/** Bilder darüber nimmt Claude nicht an (≈ 5 MB je Bild). */
export const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_DEADLINES = 20;
const MAX_FIELDS = 40;
const RECURRENCE = { jaehrlich: 'year', monatlich: 'month' };

const bad = (message) => new DocumentError(message, 400);

function line(value, what, { max = 200, required = true } = {}) {
  if (value == null || (typeof value === 'string' && !value.trim())) {
    if (required) throw bad(`${what} fehlt.`);
    return null;
  }
  if (typeof value !== 'string') throw bad(`${what} muss Text sein.`);
  const s = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(s)) throw bad(`${what} darf keine Zeilenumbrüche oder Steuerzeichen enthalten.`);
  if (s.length > max) throw bad(`${what} ist zu lang (höchstens ${max} Zeichen).`);
  return s;
}

/** Dateiname aus dem Titel: was Obsidian nicht mag, wird zu „-“. */
function fileStem(title) {
  return title
    .replace(/[\\/:*?"<>|#^[\]]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 180)
    .trim();
}

/** Prüft die Eingabe von `file` vollständig, bevor irgendetwas passiert. */
export function validateFiling(input = {}, { policy }) {
  const title = line(input.title, 'Der Titel');
  const stem = fileStem(title);
  try {
    noteFileName(stem);
  } catch {
    throw bad(`Aus dem Titel „${title}“ entsteht kein gültiger Dateiname.`);
  }
  const folder = line(input.folder, 'Der Ordner', { max: 300 })?.replace(/^\/+|\/+$/g, '');
  if (!folder || folder.split('/').some((p) => !p.trim() || p === '.' || p === '..' || p.startsWith('.')) || folder.includes('\\')) {
    throw bad(`„${input.folder}“ ist kein gültiger Ordner.`);
  }
  try {
    assertNoteFolder(policy, folder);
  } catch (err) {
    throw bad(`Dorthin kommt keine Dokument-Notiz: ${err.message}.`);
  }
  const category = line(input.category, 'Die Kategorie', { max: 60 });
  const area = line(input.area, 'Der Bereich', { max: 100, required: false });

  const fields = {};
  const rawFields = input.fields ?? {};
  if (typeof rawFields !== 'object' || Array.isArray(rawFields)) throw bad('fields muss ein Objekt aus Feldname → Wert sein.');
  const entries = Object.entries(rawFields);
  if (entries.length > MAX_FIELDS) throw bad(`Höchstens ${MAX_FIELDS} Felder.`);
  for (const [key, value] of entries) {
    if (!FIELD_KEY.test(key)) throw bad(`Feldname „${key}“ ist ungültig (nur a–z, 0–9 und _, beginnt mit einem Buchstaben, höchstens 41 Zeichen).`);
    if (RESERVED_FIELDS.has(key)) throw bad(`Feldname „${key}“ ist reserviert; die Notiz setzt ihn selbst.`);
    if (typeof value === 'string') fields[key] = line(value, `Feld „${key}“`, { max: 500, required: false }) ?? '';
    else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) fields[key] = value;
    else throw bad(`Feld „${key}“: nur Text, Zahl oder Wahrheitswert.`);
  }

  const summary = input.summary == null ? '' : String(input.summary).replace(/\r\n?/g, '\n').trim();
  if (summary.length > 50000) throw bad('Die Kerninfos sind zu lang (höchstens 50 000 Zeichen).');

  const rawDeadlines = input.deadlines ?? [];
  if (!Array.isArray(rawDeadlines)) throw bad('deadlines muss eine Liste sein.');
  if (rawDeadlines.length > MAX_DEADLINES) throw bad(`Höchstens ${MAX_DEADLINES} Fristen.`);
  const deadlines = rawDeadlines.map((d, i) => {
    const n = i + 1;
    if (!d || typeof d !== 'object') throw bad(`Frist ${n} ist ungültig.`);
    if (!isIsoDate(d.date)) throw bad(`Frist ${n}: „${d.date}“ ist kein gültiges Datum (JJJJ-MM-TT).`);
    const leadDays = d.lead_days ?? 0;
    if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 365) throw bad(`Frist ${n}: lead_days muss eine ganze Zahl von 0 bis 365 sein.`);
    if (d.repeat != null && !(d.repeat in RECURRENCE)) throw bad(`Frist ${n}: repeat ist „jaehrlich“ oder „monatlich“.`);
    return { date: d.date, title: line(d.title, `Der Titel von Frist ${n}`), leadDays, repeat: d.repeat ?? null };
  });

  let tags;
  let replaces;
  try {
    if (input.tags != null && !Array.isArray(input.tags)) throw bad('tags muss eine Liste sein.');
    tags = normalizeTags(input.tags ?? []);
    replaces = input.replaces ? linkTarget(input.replaces) : null;
  } catch (err) {
    throw err instanceof NoteError ? bad(err.message) : err;
  }
  return { title, stem, folder, category, area, fields, summary, deadlines, tags, replaces };
}

export function createDocumentService({
  store, keyring, editor, policy, index, zunder = () => null, publicUrl = '', now = () => new Date(), tz = TIME_ZONE, logger = console,
}) {
  const zone = () => (typeof tz === 'function' ? tz() : tz) || TIME_ZONE;
  const today = () => dateIn(now(), zone());
  const checkId = (id) => {
    if (!isDocumentId(id)) throw bad('Ungültige Dokument-ID (32 Hex-Zeichen aus dokument_eingang).');
    return id;
  };

  /** Notiz mit dieser `dokument_id`, falls schon einsortiert. */
  function noteFor(id) {
    return (index.notesOfType?.('dokument') ?? []).find((n) => String(n.frontmatter?.dokument_id ?? '') === id) ?? null;
  }

  /** Freier Pfad im Ordner: „Titel.md“, sonst „Titel (2).md“ usw. */
  function createNote(folder, stem, content) {
    for (let n = 1; n <= 50; n += 1) {
      const name = n === 1 ? stem : `${stem} (${n})`;
      if (index.getNote(`${folder}/${name}.md`)) continue;
      try {
        return editor.create({ folder, name, content }).path;
      } catch (err) {
        if (/gibt es schon eine Notiz/.test(err.message)) continue;
        throw err;
      }
    }
    throw new Error(`In „${folder}“ ist kein freier Name für „${stem}“ zu finden.`);
  }

  /** Stelle in Zunder: Bereich mit passendem Namen, sonst Inbox (ohne `location`). */
  async function locate(client, area, warnings) {
    if (!area) return null;
    try {
      const areas = await client.listStructure();
      const hit = areas.find((a) => String(a.name ?? '').trim().toLowerCase() === area.toLowerCase());
      if (hit) return { kind: 'area', id: String(hit.id) };
      warnings.push(`Zunder kennt keinen Bereich „${area}“; die Aufgaben liegen in der Inbox.`);
    } catch (err) {
      warnings.push(`Zunder-Bereiche nicht lesbar (${err.message}); die Aufgaben liegen in der Inbox.`);
    }
    return null;
  }

  return {
    /** Offene Uploads und ob ein Schlüsselbund eingerichtet ist. */
    inbox() {
      const t = now().getTime();
      const items = store.listInbox().map((m) => {
        const uploaded = Date.parse(m.uploaded);
        return {
          ...m,
          age_days: Number.isFinite(uploaded) ? Math.floor((t - uploaded) / 86400000) : null,
          expires: Number.isFinite(uploaded) ? new Date(uploaded + INBOX_DAYS * 86400000).toISOString() : null,
        };
      });
      return { keyring: Boolean(keyring?.isSetUp()), window_days: INBOX_DAYS, count: items.length, items };
    },

    /**
     * Inhalt eines Uploads: `{ id, name, type, size, text, total, offset, next, pages }`,
     * bei Bildern `image: { data, mimeType }` (Base64), bei Scans/HEIC/großen Bildern `hint`.
     */
    async read(id, { offset = 0 } = {}) {
      const { meta, data } = store.readInbox(checkId(id));
      const head = { id: meta.id, name: meta.name, type: meta.type, size: meta.size };
      if (meta.type.startsWith('image/')) {
        if (!IMAGE_TYPES.includes(meta.type)) {
          return { ...head, hint: 'HEIC-Bilder kann Claude nicht ansehen. Den Nutzer nach den Kerninfos fragen oder um ein JPEG/PNG bitten; einsortieren geht trotzdem.' };
        }
        if (data.length > MAX_IMAGE) {
          return { ...head, hint: `Das Bild ist zu groß zum Ansehen (über ${MAX_IMAGE / 1024 / 1024} MB). Den Nutzer nach den Kerninfos fragen; einsortieren geht trotzdem.` };
        }
        return { ...head, image: { data: data.toString('base64'), mimeType: meta.type } };
      }
      const text = await extractText({ type: meta.type, data }, { offset });
      if (!text) return { ...head, hint: 'Für diesen Typ gibt es keinen Text.' };
      if (text.scanned) {
        return { ...head, pages: text.pages, text: '', hint: 'Gescanntes PDF ohne Textebene: Text lässt sich nicht lesen. Den Nutzer nach den Kerninfos fragen; einsortieren geht trotzdem.' };
      }
      return { ...head, ...text };
    },

    /**
     * Einsortieren: Original verschlüsseln, Notiz anlegen, Fristen nach Zunder.
     * Liefert `{ path, id, tasks: [{ ref, url, due, title }], warnings }`.
     */
    async file(id, input = {}) {
      checkId(id);
      const v = validateFiling(input, { policy });
      if (!keyring?.isSetUp()) throw new DocumentError('Zuerst unter /dokumente einen Passkey einrichten.', 409, 'NO_KEYRING');
      const existing = noteFor(id);
      if (existing) throw new DocumentError(`Dokument ${id} ist schon einsortiert: ${existing.path}`, 409);
      const inInbox = store.listInbox().some((m) => m.id === id);
      if (!inInbox && !store.hasSealed(id)) throw new DocumentError(`Kein Upload mit der ID ${id} im Eingang.`, 404);

      // 1. Original verschlüsseln (oder liegt schon verschlüsselt von einem früheren Versuch).
      if (inInbox) await store.seal(id);

      // 2. Notiz.
      const captured = now();
      const render = (tasks = []) => renderDocumentNote({
        id, title: v.title, category: v.category, area: v.area, fields: v.fields, summary: v.summary,
        deadlines: v.deadlines.map((d, i) => ({ ...d, task: tasks[i] ?? null })),
        tags: v.tags, replaces: v.replaces, captured, publicUrl, tz: zone(),
      });
      const content = render();
      let path;
      try {
        path = createNote(v.folder, v.stem, content);
      } catch (err) {
        throw new DocumentError(
          `Das Original ist verschlüsselt abgelegt (Dokument-ID ${id}), aber die Notiz wurde nicht angelegt: ${err.message}. ` +
            `Mit dokument_einsortieren und derselben ID erneut versuchen.`,
          500,
          'NOTE_FAILED',
          err,
        );
      }

      // 3. Fristen nach Zunder.
      const warnings = [];
      const tasks = [];
      const refs = [];
      if (v.deadlines.length) {
        const client = zunder?.() ?? null;
        if (!client) {
          warnings.push('Zunder ist nicht eingerichtet; die Fristen stehen nur in der Notiz.');
        } else {
          const location = await locate(client, v.area, warnings);
          const name = path.replace(/\.md$/i, '');
          for (const [i, d] of v.deadlines.entries()) {
            const due = addDays(d.date, -d.leadDays);
            const title = `${d.title} – ${v.title}`;
            try {
              const task = await client.createTask({
                title,
                description:
                  `Frist am ${d.date} aus dem Dokument [[${name}]] (\`${path}\`).` +
                  `${d.leadDays ? ` Vorlauf ${d.leadDays} ${d.leadDays === 1 ? 'Tag' : 'Tage'}.` : ''}\n\n` +
                  `Original: ${String(publicUrl).replace(/\/+$/, '')}/dokumente#${id}\n\n_Angelegt im Vault Cockpit_`,
                vaultLinks: [path],
                due,
                location,
                clientRef: `dokument:${id}:${i + 1}`,
                recurrence: d.repeat ? { every: 1, unit: RECURRENCE[d.repeat], from: 'due' } : null,
              });
              refs[i] = { ref: task.ref ?? task.id, url: task.url ?? null };
              tasks.push({ ref: task.ref ?? task.id, url: task.url ?? null, due, title });
            } catch (err) {
              warnings.push(`Frist „${d.title}“: keine Zunder-Aufgabe (${err.message}).`);
            }
          }
        }
      }

      // 4. Kennungen in die Notiz.
      if (tasks.length) {
        try {
          editor.replace({ path, oldText: content, newText: render(refs) });
        } catch (err) {
          warnings.push(`Die Aufgaben-Kennungen stehen nicht in der Notiz (${err.message}).`);
        }
      }
      if (warnings.length) logger.warn?.(`Dokumente: ${id} einsortiert mit Hinweisen: ${warnings.join(' ')}`);
      return { path, id, tasks, warnings };
    },

    /**
     * Ohne Eingang direkt verschlüsseln (E5, Upload „ohne Auswertung“): Titel und
     * Ordner werden vorher geprüft, die Notiz hat Kategorie `sonstiges` und keine
     * Kerninfos. Liefert dasselbe wie `file`.
     */
    async fileDirect({ name, type, data, title, folder }) {
      const input = { title, folder, category: 'sonstiges', summary: '' };
      validateFiling(input, { policy });
      const file = checkUpload({ name, type, data });
      if (!keyring?.isSetUp()) throw new DocumentError('Zuerst unter /dokumente einen Passkey einrichten.', 409, 'NO_KEYRING');
      const { id } = await store.storeDirect(file);
      try {
        return await this.file(id, input);
      } catch (err) {
        // Ohne Notiz fände niemand das Original wieder: wegräumen statt verwaisen lassen.
        try {
          store.removeSealed(id);
        } catch (cleanup) {
          logger.warn?.(`Dokumente: verschlüsseltes Original ${id} nicht entfernt (${cleanup.message}).`);
        }
        const reason = err.cause?.message ?? err.message;
        throw new DocumentError(`Die Notiz wurde nicht angelegt (${reason}); es ist nichts gespeichert. Bitte noch einmal versuchen.`, 500);
      }
    },

    /**
     * Abgelegte Dokumente (`type: dokument`-Notizen) für die Seite: `{ id, title,
     * category, path, sealed, next }`, `next` = nächste Frist ab heute oder `null`.
     */
    filed() {
      const next = new Map();
      for (const d of this.deadlines().deadlines) if (!next.has(d.note)) next.set(d.note, { date: d.date, title: d.title });
      return (index.notesOfType?.('dokument') ?? []).map((n) => {
        const id = String(n.frontmatter?.dokument_id ?? '');
        return {
          id: isDocumentId(id) ? id : null,
          title: n.title ?? n.path.split('/').pop().replace(/\.md$/i, ''),
          category: n.frontmatter?.kategorie != null ? String(n.frontmatter.kategorie) : null,
          path: n.path,
          sealed: isDocumentId(id) && store.hasSealed(id),
          next: next.get(n.path) ?? null,
        };
      });
    },

    /** Upload aus dem Eingang löschen. */
    discard(id) {
      if (!store.discard(checkId(id))) throw new DocumentError(`Kein Upload mit der ID ${id} im Eingang.`, 404);
      return { id, discarded: true };
    },

    /**
     * Kommende Fristen aus allen Dokument-Notizen, nach Datum sortiert, ab heute
     * und bis `until` (einschließlich). Wiederkehrende Fristen zählen mit ihrem
     * nächsten Termin ab heute.
     */
    deadlines({ until = null } = {}) {
      if (until != null && !isIsoDate(until)) throw bad(`„${until}“ ist kein gültiges Datum (JJJJ-MM-TT).`);
      const from = today();
      const out = [];
      for (const n of index.notesOfType?.('dokument') ?? []) {
        const content = index.getNote(n.path)?.content;
        if (!content) continue;
        for (const d of parseDeadlines(content)) {
          let date = d.date;
          if (d.repeat) {
            const step = d.repeat === 'jaehrlich' ? 12 : 1;
            for (let k = 1; date < from && k <= 2400; k += 1) date = addMonths(d.date, step * k);
          }
          if (date < from || (until && date > until)) continue;
          out.push({
            date,
            title: d.title,
            ...(d.repeat ? { repeat: d.repeat } : {}),
            task: d.task,
            note: n.path,
            document: n.title ?? n.path.split('/').pop().replace(/\.md$/i, ''),
          });
        }
      }
      out.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
      return { today: from, until, deadlines: out };
    },
  };
}
