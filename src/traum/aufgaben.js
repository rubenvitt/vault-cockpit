import { createHash } from 'node:crypto';
import { deniedTerm } from './policy.js';

/**
 * Zunder-Aufgaben aus dem Traum (VCP-172). Der Agent schlägt im Ergebnis unter `aufgaben` vor,
 * Laterne legt nach dem Lauf an: Der Agent bekommt kein Schreibwerkzeug für Zunder (E3).
 *
 * - `admitTasks` prüft die Vorschläge im Code: Herkunft nur aus dem Paket, je Herkunft höchstens
 *   eine Aufgabe, Höchstzahl je Nacht, Ort nur aus `list_structure`, sonst Inbox, Deny-Begriffe
 *   und Secrets fallen weg. Zugelassenes geht als `wartet` in den Traum-Zustand.
 * - `flushTasks` legt alles Wartende an, auch aus früheren Nächten. `client_ref` hängt an der
 *   Herkunft: Eine Wiederholung nach Abbruch oder Fehler legt nichts doppelt an.
 * - `undoRunTasks` setzt die Aufgaben eines Laufs auf `dropped`, sofern sie seitdem niemand
 *   geändert hat (Vergleich von `updated_at`). Löschen gibt es über MCP nicht.
 */

export const DEFAULT_MAX_TASKS = 3;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;
const REF_PREFIX = 'laterne-traum';

// Wie SECRET_PATTERNS in vendor/mycel.py (`mycel.py scan`), dazu Bearer-Token; deterministisch, ohne Datei.
const SECRETS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/,
  /\b(?:passwor[dt]|passwd|pwd|api[_-]?key|secret|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["']?(?=[^\s"']*[0-9])(?=[^\s"']*[A-Za-z])[^\s"'<>{}]{8,}/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/,
];

/** true, wenn der Text wie ein Zugangsdatum aussieht. */
export const hasSecret = (text) => SECRETS.some((re) => re.test(String(text ?? '')));

const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const block = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);

/** Idempotenzschlüssel für Zunder (`client_ref`): Hash der Herkunft, nach Rückgängig mit neuer Generation. */
export function clientRefFor(herkunft, gen = 0) {
  const h = createHash('sha256').update(String(herkunft)).digest('hex').slice(0, 32);
  return `${REF_PREFIX}:${h}${gen ? `:${gen}` : ''}`;
}

/**
 * Bekannte Orte aus `list_structure`: Bereiche und aktive Projekte. Ein Name mit Deny-Begriff
 * fällt weg, er ginge sonst ins Paket des Agenten.
 */
export function zunderPlaces(areas, rules) {
  const out = [];
  for (const a of Array.isArray(areas) ? areas : []) {
    if (!a?.id || !a.name || deniedTerm(a.name, rules)) continue;
    out.push({ kind: 'area', id: String(a.id), name: oneLine(a.name, 120) });
    for (const p of a.projects ?? []) {
      if (!p?.id || !p.name || (p.status && p.status !== 'active') || deniedTerm(p.name, rules)) continue;
      out.push({ kind: 'project', id: String(p.id), name: `${oneLine(a.name, 120)} / ${oneLine(p.name, 120)}` });
    }
  }
  return out;
}

/** Abschnitt fürs Paket; nur wenn Aufgaben erlaubt sind. */
export function renderTaskSection({ max, places }) {
  const out = [
    '', `## Zunder-Aufgaben (höchstens ${max} je Nacht)`,
    'Schlage unter „aufgaben“ nur vor, was der Skill dafür nennt. „herkunft“ ist die ID eines Eintrags oder offenen Punkts aus diesem Paket, „ort“ eine ID von unten oder leer (Inbox).',
  ];
  if (places.length) out.push(...places.map((p) => `- ${p.id}: ${p.kind === 'area' ? 'Bereich' : 'Projekt'} ${p.name}`));
  else out.push('- (keine Orte bekannt: „ort“ leer lassen)');
  return out;
}

/**
 * Vorschläge des Agenten prüfen und als `wartet` festhalten. `offered`: Herkunfts-IDs aus dem Paket.
 * Liefert `{ admitted, denied, ignored, overCap, points }` (Zahlen, `points`: übernommene Punkt-IDs);
 * `note(text)` schreibt einen Worklog-Schritt ohne Agenten-Text (der kann Deny-Begriffe tragen).
 *
 * VCP-173: `punkte` fasst weitere offene Punkte desselben Themas in die Aufgabe (nur Punkte aus
 * `openIds`). Jeder zugelassene Punkt wird `uebernommen` (`task` = Herkunft); `classified(id, prev)`
 * hält den Stand davor für Rückgängig fest. Vorschläge, die nur Punkte aus `later` (Nachlauf) tragen,
 * kommen bei der Höchstzahl nach den übrigen. Ein Vorschlag mit Datenschutz-Treffer macht seine
 * Punkte `unklar`: Sie bleiben sichtbar, statt jede Nacht erneut vorgeschlagen zu werden.
 */
export function admitTasks({
  proposals, offered, places, state, rules, max, runId, now, note = () => {},
  openIds = new Set(), later = new Set(), classified = () => {},
}) {
  const byId = new Map(places.map((p) => [p.id, p]));
  const seen = new Set();
  const claimed = new Set();
  const points = [];
  let admitted = 0;
  let denied = 0;
  let ignored = 0;
  let overCap = 0;
  const pointsOf = (raw, herkunft) => {
    const ids = [herkunft, ...(Array.isArray(raw?.punkte) ? raw.punkte : []).map(String)];
    return [...new Set(ids)].filter((id) => openIds.has(id) && !claimed.has(id) && !['uebernommen', 'erledigt', 'hinfaellig', 'laeuft'].includes(state.openItem(id)?.status));
  };
  const all = Array.isArray(proposals) ? proposals : [];
  const isLater = (raw) => {
    const ids = [String(raw?.herkunft ?? ''), ...(Array.isArray(raw?.punkte) ? raw.punkte : []).map(String)].filter((id) => openIds.has(id));
    return ids.length > 0 && ids.every((id) => later.has(id));
  };
  // Stabil: neue Punkte zuerst, der Nachlauf füllt den Rest der Höchstzahl.
  const ordered = [...all.filter((r) => !isLater(r)), ...all.filter(isLater)];
  for (const raw of ordered) {
    const herkunft = String(raw?.herkunft ?? '');
    const skip = (why) => {
      ignored += 1;
      note(`Aufgabe ignoriert (${why})`);
    };
    if (!offered.has(herkunft)) { skip('Herkunft nicht im Paket'); continue; }
    if (seen.has(herkunft)) { skip(`Herkunft ${herkunft} doppelt`); continue; }
    if (state.task(herkunft)) { skip(`zu ${herkunft} gibt es schon eine`); continue; }
    const title = oneLine(raw?.titel, MAX_TITLE);
    if (!title) { skip(`ohne Titel, Herkunft ${herkunft}`); continue; }
    seen.add(herkunft);
    const mine = pointsOf(raw, herkunft);
    if (openIds.has(herkunft) && !mine.length) { skip(`Punkte zu ${herkunft} schon eingeordnet`); continue; }
    const body = block(raw?.beschreibung, MAX_DESCRIPTION);
    if (deniedTerm(`${title}\n${body}`, rules) || hasSecret(`${title}\n${body}`)) {
      denied += 1;
      note(`Aufgabe zu ${herkunft} nicht angelegt: Datenschutz- oder Secret-Treffer`);
      for (const id of mine) {
        claimed.add(id);
        classified(id, state.classifyOpen(id, { status: 'offen', einordnung: 'unklar', by: 'Aufgabe wegen Datenschutz- oder Secret-Treffer nicht angelegt' }));
      }
      continue;
    }
    if (admitted >= max) {
      overCap += 1;
      skip(`über der Höchstzahl von ${max} je Nacht, Herkunft ${herkunft}`);
      continue;
    }
    const ort = String(raw?.ort ?? '').trim();
    const place = ort ? byId.get(ort) : null;
    if (ort && !place) note(`Unbekannter Ort für die Aufgabe zu ${herkunft}: Inbox`);
    const covered = mine.length > 1 ? `\n\nAus ${mine.length} offenen Punkten zusammengefasst.` : '';
    const description = [body, `---\nVom Traum angelegt (Lauf ${runId}), Herkunft \`${herkunft}\`.${covered}`].filter(Boolean).join('\n\n');
    state.queueTask({
      herkunft, runId, title, description, punkte: mine,
      location: place ? { kind: place.kind, id: place.id } : null,
      clientRef: clientRefFor(herkunft, state.taskGen(herkunft)),
      queuedAt: now().toISOString(),
    });
    for (const id of mine) {
      claimed.add(id);
      points.push(id);
      classified(id, state.classifyOpen(id, { status: 'uebernommen', einordnung: 'aufgabe', task: herkunft, by: null }));
    }
    admitted += 1;
  }
  return { admitted, denied, ignored, overCap, points };
}

/**
 * Wartendes anlegen. Beim ersten Fehler aufhören: Zunder ist dann meist ganz weg, der Rest wartet
 * auf die nächste Nacht. Liefert `{ created: [{ title, ref, url }], waiting, error }`.
 */
export async function flushTasks({ zunder, state, now }) {
  const created = [];
  let error = null;
  for (const t of state.pendingTasks()) {
    try {
      const r = await zunder.createTask({ title: t.title, description: t.description, location: t.location, clientRef: t.clientRef });
      if (r.deleted) {
        state.updateTask(t.herkunft, { status: 'geloescht', id: r.id, ref: r.ref, url: r.url, error: null });
        continue;
      }
      const task = r.task ?? (await zunder.getTask(r.id));
      state.updateTask(t.herkunft, { status: 'angelegt', id: r.id, ref: r.ref, url: r.url, updatedAt: task?.updated_at ?? null, createdAt: now().toISOString(), error: null });
      state.setOpenRef?.(t.punkte, r.ref ?? null);
      created.push({ title: t.title, ref: r.ref, url: r.url });
    } catch (err) {
      error = oneLine(err.message, 300) || 'unbekannter Fehler';
      state.updateTask(t.herkunft, { error });
      break;
    }
  }
  return { created, waiting: state.pendingTasks().length, error };
}

/**
 * Aufgaben eines Laufs zurücknehmen: noch wartende vergessen, angelegte auf `dropped`, sofern
 * `updated_at` noch der Stand beim Anlegen ist. Geänderte und nicht erreichbare bleiben (mit Grund).
 * Liefert `{ dropped, forgotten, kept: [{ ref, title, reason }] }`.
 */
export async function undoRunTasks({ zunder, state, runId }) {
  const out = { dropped: 0, forgotten: 0, kept: [] };
  for (const t of state.tasksOfRun(runId)) {
    const label = { ref: t.ref ?? null, title: t.title };
    if (t.status === 'wartet' || t.status === 'geloescht') {
      state.forgetTask(t.herkunft);
      out.forgotten += 1;
      continue;
    }
    if (t.status !== 'angelegt') continue;
    if (!zunder) { out.kept.push({ ...label, reason: 'Zunder nicht eingerichtet' }); continue; }
    try {
      const now = await zunder.getTask(t.id);
      if (!now) {
        state.forgetTask(t.herkunft);
        out.forgotten += 1;
        continue;
      }
      if (now.status === 'dropped') {
        state.forgetTask(t.herkunft);
        out.dropped += 1;
        continue;
      }
      if (!t.updatedAt || now.updated_at !== t.updatedAt) {
        out.kept.push({ ...label, reason: 'seit dem Traum geändert' });
        continue;
      }
      await zunder.setStatus(t.id, 'dropped');
      state.forgetTask(t.herkunft);
      out.dropped += 1;
    } catch (err) {
      // Inzwischen gelöscht: nichts mehr zurückzunehmen.
      if (/nicht gefunden|not found/i.test(err.message)) {
        state.forgetTask(t.herkunft);
        out.forgotten += 1;
        continue;
      }
      out.kept.push({ ...label, reason: `Zunder: ${oneLine(err.message, 200)}` });
    }
  }
  return out;
}

/** Titel für den Bericht: eine Zeile, ohne Zeichen, die einen Markdown-Link aufbrechen. */
export const linkTitle = (title) => oneLine(title, MAX_TITLE).replace(/[[\]()]/g, '');
