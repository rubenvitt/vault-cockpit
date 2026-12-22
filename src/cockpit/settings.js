import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { ELEVENLABS_VOICE, ELEVENLABS_MODEL, ELEVENLABS_GUEST_VOICE } from '../lesen/tts.js';
import { EPISODE_LANGUAGES, DEFAULT_EPISODE_LANGUAGE } from '../lesen/languages.js';
import { JEV_DEFAULT_MODEL, JEV_ALIASES } from '../lesen/jev.js';

/**
 * Einstellungen des Web-Cockpits, gepflegt auf der Seite `/einstellungen` und
 * als JSON unter `/data` abgelegt (Datei nur für den Dienst lesbar, weil sie
 * Kalender-Passwörter und den Zunder-Token enthält).
 *
 * Leere Felder bedeuten „Standard“: Sie fallen auf die Umgebungsvariablen
 * zurück, mit denen ältere Deployments eingerichtet wurden (`COCKPIT_TZ`,
 * `OBSIDIAN_VAULT_NAME`, `CAPTURE_FOLDER`, `ZUNDER_*`, `MAIL_*`, `EMBED_*`,
 * `TTS_PROVIDER`, `ELEVENLABS_*`),
 * sonst auf feste Standardwerte. Im Deployment muss dafür nichts stehen.
 * Alles hier wirkt ohne Neustart: Wochenansicht, `!`-Capture, Brücke, Mail,
 * Embeddings und Graph lesen den Stand bei jedem Aufruf bzw. bauen sich nach
 * dem Speichern neu auf (`onChange`). Auch die Dauer der Web-Sitzung und ihre
 * Generation („Überall abmelden“) stehen hier, siehe `src/web/sessions.js`.
 */

/**
 * Ungültige Eingabe. `field`: Name des Formularfelds, an dem es liegt (wie in
 * `fromForm`, src/web/http.js, z. B. `tz` oder `cal.0.url`), sonst null.
 */
export class SettingsError extends Error {
  constructor(message, field = null) {
    super(message);
    this.field = field;
  }
}

export const MAX_CALENDARS = 20;
const KINDS = ['ical', 'caldav'];
/** Wer bei „Unterwegs hören“ vorliest: das Gerät oder ElevenLabs über den Server. */
export const TTS_PROVIDERS = ['geraet', 'elevenlabs'];
/** Wer den Vault-Ordner abgleicht (src/sync/): Obsidian Headless im Sidecar, der eigene Sync (VCP-13) oder keiner. */
export const SYNC_ADAPTERS = ['obsidian-headless', 'cockpit', 'none'];

/** Termine mit diesen Titeln blendet das Cockpit aus, solange nichts anderes eingestellt ist. */
export const DEFAULT_HIDDEN_EVENTS = ['Blockiert'];

const EMPTY = {
  tz: null,
  vaultName: null,
  inboxFolder: null,
  zunder: { url: null, token: null },
  bridge: { enabled: null, tag: null },
  flameNote: { enabled: null },
  readingNotes: { folder: null, trashDays: null },
  sync: { adapter: null, shadow: null },
  mail: { token: null, senders: [], mailbox: null, doneMailbox: null, pollMinutes: null },
  embed: { url: null, model: null },
  tts: { provider: null, key: null, voice: null, model: null },
  episodes: { host: null, guest: null, model: null, language: null },
  ingest: { nightly: null, hour: null, model: null, limit: null, agent: null },
  traum: { nightly: null, hour: null, model: null, quota: null, maxPages: null, conflicts: null },
  sheet: { enabled: null, planHour: null, reviewHour: null, model: null, notesFolder: null, lichtungUrl: null, lichtungToken: null, flameCalendar: null },
  jev: { key: null, model: null },
  calendars: [],
  hiddenEvents: null,
  areaOrder: [],
  session: { idleDays: null, maxDays: null, generation: 0 },
};

/** Schlüssel eines Bereichsnamens für Vergleiche: ohne Leerzeichen am Rand, Groß-/Kleinschreibung egal. */
export const areaKey = (name) => String(name ?? '').trim().toLocaleLowerCase('de');

/**
 * Vergleich für Bereichsnamen nach der Einstellung „Reihenfolge der Bereiche“
 * (`areaOrder`): Genannte Bereiche stehen in dieser Reihenfolge vorn, alle
 * übrigen alphabetisch dahinter. Ohne Liste bleibt es beim Alphabet.
 */
export function areaSorter(order = []) {
  const rank = new Map();
  for (const name of order ?? []) {
    const key = areaKey(name);
    if (key && !rank.has(key)) rank.set(key, rank.size);
  }
  return (a, b) => {
    const ra = rank.get(areaKey(a)) ?? Infinity;
    const rb = rank.get(areaKey(b)) ?? Infinity;
    return ra < rb ? -1 : ra > rb ? 1 : String(a).localeCompare(String(b), 'de');
  };
}

/**
 * Zeilen der sortierbaren Liste „Reihenfolge der Bereiche“ (VCP-147): erst die
 * gespeicherte Rangfolge (in Zunders Schreibweise; `gone`, wenn Zunder den
 * Bereich nicht mehr kennt), dann die übrigen Zunder-Bereiche alphabetisch
 * (`ranked: false`), genau in der Reihenfolge, die `areaSorter` ergibt.
 */
export function areaOrderRows(order = [], names = []) {
  const known = new Map();
  for (const name of names) {
    const key = areaKey(name);
    if (key && !known.has(key)) known.set(key, String(name).trim());
  }
  const rows = [];
  const seen = new Set();
  for (const name of order ?? []) {
    const key = areaKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push({ name: known.get(key) ?? String(name).trim(), ranked: true, gone: !known.has(key) });
  }
  const rest = [...known].filter(([key]) => !seen.has(key)).map(([, name]) => name);
  rest.sort((a, b) => a.localeCompare(b, 'de'));
  return [...rows, ...rest.map((name) => ({ name, ranked: false, gone: false }))];
}

/** Knöpfe der Liste: `<Zeile>:<Richtung>` bzw. `alphabetisch`. */
const AREA_MOVES = new Set(['hoch', 'runter', 'oben', 'unten', 'weg']);

/**
 * Neue Rangfolge aus der Liste der Einstellungsseite: `items` in der gezeigten
 * Reihenfolge, `move` der gedrückte Knopf (`3:hoch`, `3:unten`, `3:weg`,
 * `alphabetisch`). Ein Schwanz aus bisher nicht eingereihten Bereichen, der
 * ohnehin alphabetisch steht, wird nicht gespeichert: Er ergibt dieselbe
 * Reihenfolge, und später neue Bereiche reihen sich weiter alphabetisch ein,
 * statt hinter einer zufällig vollständigen Liste zu landen.
 */
export function reorderAreas(items, move = null, previous = []) {
  if (move === 'alphabetisch') return [];
  const list = items.map((name) => String(name ?? '').trim()).filter(Boolean);
  const [at, dir] = String(move ?? '').split(':');
  const i = Number(at);
  if (AREA_MOVES.has(dir) && Number.isInteger(i) && i >= 0 && i < list.length) {
    const [name] = list.splice(i, 1);
    const to = { hoch: Math.max(0, i - 1), runter: Math.min(list.length, i + 1), oben: 0, unten: list.length, weg: -1 }[dir];
    if (to >= 0) list.splice(to, 0, name);
  }
  const ranked = new Set((previous ?? []).map(areaKey));
  let end = list.length;
  while (end > 0 && !ranked.has(areaKey(list[end - 1])) && (end === list.length || list[end - 1].localeCompare(list[end], 'de') <= 0)) end--;
  return list.slice(0, end);
}

const SENDER = /^(?:[^@\s]+@|@)[^@\s]+\.[^@\s]+$/;
const TAG = /^[\p{L}\p{N}_/-]{1,50}$/u;
const VOICE_ID = /^[A-Za-z0-9]{1,64}$/;
const MODEL_ID = /^[\w.-]{1,64}$/;

function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const text = (v, max, what, field = null) => {
  const s = String(v ?? '').trim();
  if (s.length > max) throw new SettingsError(`${what} ist zu lang (höchstens ${max} Zeichen)`, field);
  return s || null;
};

function httpUrl(v, what, { webcal = false, field = null } = {}) {
  const s = text(v, 2000, what, field);
  if (!s) return null;
  let u;
  try {
    u = new URL(webcal ? s.replace(/^webcal:/i, 'https:') : s);
  } catch {
    throw new SettingsError(`${what} ist keine gültige Adresse`, field);
  }
  if (!['https:', 'http:'].includes(u.protocol)) throw new SettingsError(`${what} muss mit https:// beginnen`, field);
  return u.href;
}

/** Prüft und normalisiert einen vollständigen Einstellungsstand. */
export function validateSettings(input) {
  const tz = text(input.tz, 100, 'Zeitzone', 'tz');
  if (tz && !validZone(tz)) throw new SettingsError(`Unbekannte Zeitzone „${tz}“ (z. B. Europe/Berlin)`, 'tz');

  const inboxFolder = text(input.inboxFolder, 200, 'Inbox-Ordner', 'inboxFolder')?.replace(/^\/+|\/+$/g, '') || null;
  if (inboxFolder && inboxFolder.split('/').some((p) => p === '..' || p === '.')) {
    throw new SettingsError('Inbox-Ordner muss ein Pfad im Vault sein', 'inboxFolder');
  }

  // Ordner der Lesestapel-Notizen (VCP-75); vertraulich oder Readwise prüft der Export.
  const readingFolder = text(input.readingNotes?.folder, 200, 'Lesestapel-Ordner', 'readingNotes.folder')?.replace(/^\/+|\/+$/g, '') || null;
  if (readingFolder && readingFolder.split('/').some((p) => p.startsWith('.') || !p.trim())) {
    throw new SettingsError('Lesestapel-Ordner muss ein Pfad im Vault sein', 'readingNotes.folder');
  }
  // Verworfenes („Weg“ vor dem Lesen) nach so vielen Tagen löschen; 0 = nie.
  const trash = input.readingNotes?.trashDays;
  const trashDays = trash === null || trash === undefined || trash === '' ? null : Number(trash);
  if (trashDays !== null && !(Number.isInteger(trashDays) && trashDays >= 0 && trashDays <= 3650)) {
    throw new SettingsError('Verworfenes aufräumen: ganze Tage zwischen 0 (nie) und 3650', 'readingNotes.trashDays');
  }

  const zunderUrl = httpUrl(input.zunder?.url, 'Zunder-Adresse', { field: 'zunder.url' });
  const zunderToken = text(input.zunder?.token, 500, 'Zunder-Token', 'zunder.token');

  // `null` heißt jeweils „Standard“ (Umgebung oder fester Wert).
  const enabled = input.bridge?.enabled;
  const bridgeTag = text(input.bridge?.tag, 60, 'Brücken-Tag', 'bridge.tag')?.replace(/^#/, '') || null;
  if (bridgeTag && !TAG.test(bridgeTag)) throw new SettingsError(`Brücken-Tag „${bridgeTag}“: nur Buchstaben, Ziffern, _, - und /`, 'bridge.tag');
  const bridge = { enabled: typeof enabled === 'boolean' ? enabled : null, tag: bridgeTag };
  // Flammen in der Feuer-Notiz (VCP-52); `null` = Standard (an).
  const flameNote = { enabled: typeof input.flameNote?.enabled === 'boolean' ? input.flameNote.enabled : null };
  const syncAdapter = input.sync?.adapter ?? null;
  if (syncAdapter !== null && !SYNC_ADAPTERS.includes(syncAdapter)) throw new SettingsError(`Unbekannter Sync „${syncAdapter}“`, 'sync.adapter');
  // Schattenbetrieb (VCP-133): der eigene Sync vergleicht nur, neben Obsidian Sync.
  const syncShadow = typeof input.sync?.shadow === 'boolean' ? input.sync.shadow : null;

  const senders = [...new Set((input.mail?.senders ?? []).map((s) => text(s, 200, 'Absender', 'mail.senders')?.toLowerCase()).filter(Boolean))].slice(0, 50);
  for (const s of senders) {
    if (!SENDER.test(s)) throw new SettingsError(`Absender „${s}“: Adresse oder @domain erwartet`, 'mail.senders');
  }
  const poll = input.mail?.pollMinutes;
  const pollMinutes = poll === null || poll === undefined || poll === '' ? null : Number(poll);
  if (pollMinutes !== null && !(Number.isInteger(pollMinutes) && pollMinutes >= 1 && pollMinutes <= 1440)) {
    throw new SettingsError('Mail-Abruf: Abstand in ganzen Minuten zwischen 1 und 1440', 'mail.pollMinutes');
  }
  const mail = {
    token: text(input.mail?.token, 500, 'Mail-Token', 'mail.token'),
    senders,
    mailbox: text(input.mail?.mailbox, 100, 'Mail-Ordner', 'mail.mailbox'),
    doneMailbox: text(input.mail?.doneMailbox, 100, 'Ablage-Ordner', 'mail.doneMailbox'),
    pollMinutes,
  };

  const embed = { url: httpUrl(input.embed?.url, 'Embedding-Server', { field: 'embed.url' }), model: text(input.embed?.model, 100, 'Embedding-Modell', 'embed.model') };

  // `null` = Standard: ElevenLabs, sobald ein Key da ist, sonst das Gerät.
  const provider = input.tts?.provider ?? null;
  if (provider !== null && !TTS_PROVIDERS.includes(provider)) throw new SettingsError(`Unbekannter Anbieter fürs Vorlesen „${provider}“`, 'tts.provider');
  const voice = text(input.tts?.voice, 64, 'Stimme', 'tts.voice');
  if (voice && !VOICE_ID.test(voice)) throw new SettingsError('Stimme: die Voice-ID aus ElevenLabs (nur Buchstaben und Ziffern)', 'tts.voice');
  const ttsModel = text(input.tts?.model, 64, 'Sprachmodell', 'tts.model');
  if (ttsModel && !MODEL_ID.test(ttsModel)) throw new SettingsError('Sprachmodell: die Model-ID aus ElevenLabs, z. B. eleven_multilingual_v2', 'tts.model');
  const tts = { provider, key: text(input.tts?.key, 200, 'ElevenLabs-API-Key', 'tts.key'), voice, model: ttsModel };

  // Folgen: Stimmen im Podcast, Claude-Modell (Alias wie sonnet oder ein voller Name) und Sprache (`null` = Deutsch).
  const voiceOf = (v, what, field) => {
    const s = text(v, 64, what, field);
    if (s && !VOICE_ID.test(s)) throw new SettingsError(`${what}: die Voice-ID aus ElevenLabs (nur Buchstaben und Ziffern)`, field);
    return s;
  };
  const claudeModel = text(input.episodes?.model, 64, 'Claude-Modell', 'episodes.model');
  if (claudeModel && !MODEL_ID.test(claudeModel)) throw new SettingsError('Claude-Modell: ein Alias wie sonnet oder opus oder ein voller Modellname', 'episodes.model');
  const language = text(input.episodes?.language, 8, 'Sprache', 'episodes.language');
  if (language && !EPISODE_LANGUAGES[language]) throw new SettingsError(`Sprache: ${Object.values(EPISODE_LANGUAGES).join(', ')}`, 'episodes.language');
  const episodes = { host: voiceOf(input.episodes?.host, 'Moderation', 'episodes.host'), guest: voiceOf(input.episodes?.guest, 'Gast', 'episodes.guest'), model: claudeModel, language };

  // Ingest ins Wiki (src/lesen/ingest.js): Nachtlauf, Stunde, Claude-Modell, Höchstzahl je Nacht,
  // Einpflanzen nach dem Übernehmen (src/lesen/einpflanzen.js); `null` = Standard.
  const whole = (v, min, max, what, field) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!(Number.isInteger(n) && n >= min && n <= max)) throw new SettingsError(`${what}: ganze Zahl zwischen ${min} und ${max}`, field);
    return n;
  };
  const ingestModel = text(input.ingest?.model, 64, 'Ingest-Modell', 'ingest.model');
  if (ingestModel && !MODEL_ID.test(ingestModel)) throw new SettingsError('Ingest-Modell: ein Alias wie sonnet oder opus oder ein voller Modellname', 'ingest.model');
  const ingest = {
    nightly: typeof input.ingest?.nightly === 'boolean' ? input.ingest.nightly : null,
    hour: whole(input.ingest?.hour, 0, 23, 'Ingest-Uhrzeit', 'ingest.hour'),
    model: ingestModel,
    limit: whole(input.ingest?.limit, 1, 100, 'Ingest-Höchstzahl je Nacht', 'ingest.limit'),
    agent: typeof input.ingest?.agent === 'boolean' ? input.ingest.agent : null,
  };

  // Traum (VCP-156): nächtlicher Konsolidierungslauf; `conflicts` bleibt bewusst aus, bis Teil A im Image ist.
  const traumModel = text(input.traum?.model, 64, 'Traum-Modell', 'traum.model');
  if (traumModel && !MODEL_ID.test(traumModel)) throw new SettingsError('Traum-Modell: ein Alias wie sonnet oder opus oder ein voller Modellname', 'traum.model');
  const traum = {
    nightly: typeof input.traum?.nightly === 'boolean' ? input.traum.nightly : null,
    hour: whole(input.traum?.hour, 0, 23, 'Traum-Uhrzeit', 'traum.hour'),
    model: traumModel,
    quota: whole(input.traum?.quota, 1, 200, 'Traum-Rückstau je Nacht', 'traum.quota'),
    maxPages: whole(input.traum?.maxPages, 1, 100, 'Traum-Höchstzahl Seiten je Lauf', 'traum.maxPages'),
    conflicts: typeof input.traum?.conflicts === 'boolean' ? input.traum.conflicts : null,
  };

  // Tagesbogen (src/sheet): `lichtung*` und `flameCalendar` nur für Flammen im Kalender.
  const sheetModel = text(input.sheet?.model, 64, 'Bogen-Modell', 'sheet.model');
  if (sheetModel && !MODEL_ID.test(sheetModel)) throw new SettingsError('Bogen-Modell: ein Alias wie sonnet oder opus oder ein voller Modellname', 'sheet.model');
  const notesFolder = text(input.sheet?.notesFolder, 200, 'Ordner der Tagesnotizen', 'sheet.notesFolder')?.replace(/^\/+|\/+$/g, '') || null;
  if (notesFolder && notesFolder.split('/').some((p) => p.startsWith('.') || !p.trim())) throw new SettingsError('Ordner der Tagesnotizen muss ein Pfad im Vault sein', 'sheet.notesFolder');
  const sheet = {
    enabled: typeof input.sheet?.enabled === 'boolean' ? input.sheet.enabled : null,
    planHour: whole(input.sheet?.planHour, 0, 23, 'Uhrzeit der Tagesplanung', 'sheet.planHour'),
    reviewHour: whole(input.sheet?.reviewHour, 0, 23, 'Uhrzeit des Tagesabschlusses', 'sheet.reviewHour'),
    model: sheetModel,
    notesFolder,
    lichtungUrl: httpUrl(input.sheet?.lichtungUrl, 'Lichtung-Adresse', { field: 'sheet.lichtungUrl' }),
    lichtungToken: text(input.sheet?.lichtungToken, 500, 'Lichtung-Token', 'sheet.lichtungToken'),
    flameCalendar: text(input.sheet?.flameCalendar, 100, 'Kalender für Flammen', 'sheet.flameCalendar'),
  };

  // Vorsortieren mit Jev (VCP-136): ohne Key aus. Nur feste Versionen, keine Aliase, die Antworten still verschieben.
  const jevModel = text(input.jev?.model, 64, 'Jev-Version', 'jev.model');
  if (jevModel && (!MODEL_ID.test(jevModel) || JEV_ALIASES.includes(jevModel.toLowerCase()))) throw new SettingsError(`Jev-Version: eine feste Version wie ${JEV_DEFAULT_MODEL}, kein Alias wie jev-latest`, 'jev.model');
  const jev = { key: text(input.jev?.key, 300, 'Jev-API-Key', 'jev.key'), model: jevModel };

  // `formIndex` (aus `fromForm`): Nummer im Formular, damit ein Fehler das richtige Feld `cal.N.…` nennt.
  const calField = (c, i, k) => `cal.${Number.isInteger(c.formIndex) ? c.formIndex : i}.${k}`;
  const calendars = (input.calendars ?? []).map((c, i) => {
    const label = `Kalender ${i + 1}`;
    const name = text(c.name, 80, `Name von ${label}`, calField(c, i, 'name'));
    if (!name) throw new SettingsError(`${label} braucht einen Namen`, calField(c, i, 'name'));
    if (!KINDS.includes(c.kind)) throw new SettingsError(`${name}: Art muss iCal oder CalDAV sein`, calField(c, i, 'kind'));
    const url = httpUrl(c.url, `Adresse von „${name}“`, { webcal: true, field: calField(c, i, 'url') });
    if (!url) throw new SettingsError(`„${name}“ braucht eine Adresse`, calField(c, i, 'url'));
    const username = text(c.username, 200, `Benutzer von „${name}“`, calField(c, i, 'username'));
    const password = text(c.password, 500, `Passwort von „${name}“`, calField(c, i, 'password'));
    if (password && !username) throw new SettingsError(`„${name}“: zum Passwort fehlt der Benutzer`, calField(c, i, 'username'));
    const filter = c.kind === 'caldav' ? (c.filter ?? []).map((f) => String(f).trim()).filter(Boolean).slice(0, 50) : [];
    return { id: typeof c.id === 'string' && /^[\w-]{1,64}$/.test(c.id) ? c.id : randomUUID(), name, kind: c.kind, url, username, password, filter };
  });
  if (calendars.length > MAX_CALENDARS) throw new SettingsError(`Höchstens ${MAX_CALENDARS} Kalender`);
  const names = new Set();
  calendars.forEach((c, i) => {
    if (names.has(c.name.toLowerCase())) throw new SettingsError(`Der Name „${c.name}“ ist doppelt`, calField(input.calendars[i], i, 'name'));
    names.add(c.name.toLowerCase());
  });

  // `null` heißt „Standard“, eine leere Liste blendet nichts aus.
  const hiddenEvents = Array.isArray(input.hiddenEvents)
    ? [...new Set(input.hiddenEvents.map((t) => text(t, 200, 'Ausgeblendeter Termin', 'hiddenEvents')).filter(Boolean))].slice(0, 50)
    : null;

  // Rangfolge der Lebensbereiche für Big Rocks und Planung; leer = alphabetisch. Doppelte (auch in
  // anderer Schreibweise) fallen weg, der erste Platz zählt.
  const seenAreas = new Set();
  const areaOrder = (Array.isArray(input.areaOrder) ? input.areaOrder : [])
    .map((name) => text(name, 100, 'Bereich in der Reihenfolge', 'areaOrder'))
    .filter((name) => name && !seenAreas.has(areaKey(name)) && seenAreas.add(areaKey(name)))
    .slice(0, 100);

  return { tz, vaultName: text(input.vaultName, 200, 'Vault-Name', 'vaultName'), inboxFolder, zunder: { url: zunderUrl, token: zunderToken }, bridge, flameNote, readingNotes: { folder: readingFolder, trashDays }, sync: { adapter: syncAdapter, shadow: syncShadow }, mail, embed, tts, episodes, ingest, traum, sheet, jev, calendars, hiddenEvents, areaOrder, session: validateSession(input.session) };
}

const days = (v, what, field) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!(Number.isInteger(n) && n >= 1 && n <= 365)) throw new SettingsError(`${what}: ganze Tage zwischen 1 und 365`, field);
  return n;
};

/** Sitzungsdauer in Tagen (`null` = Standard) und die Generation, die „Überall abmelden“ hochzählt. */
function validateSession(input) {
  const idleDays = days(input?.idleDays, 'Abmelden nach Inaktivität', 'session.idleDays');
  const maxDays = days(input?.maxDays, 'Längste Sitzung', 'session.maxDays');
  if (idleDays && maxDays && maxDays < idleDays) throw new SettingsError('Die längste Sitzung darf nicht kürzer sein als die Zeit bis zum Abmelden ohne Nutzung', 'session.maxDays');
  const g = input?.generation;
  return { idleDays, maxDays, generation: Number.isInteger(g) && g >= 0 ? g : 0 };
}

export function writePrivate(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * `defaults`: Werte aus der Umgebung, die gelten, solange ein Feld leer ist.
 * Ohne `file` lebt der Stand nur im Speicher (Tests).
 */
export function createSettingsStore({ file = null, defaults = {}, logger = console }) {
  let stored = { ...EMPTY };
  if (file && existsSync(file)) {
    try {
      stored = validateSettings(JSON.parse(readFileSync(file, 'utf8')));
    } catch (err) {
      logger.warn?.(`Einstellungen in ${file} nicht lesbar, starte mit leeren: ${err.message}`);
    }
  }
  let version = 0;
  const listeners = new Set();

  const d = {
    tz: 'Europe/Berlin',
    vaultName: null,
    inboxFolder: 'inbox',
    zunderUrl: null,
    zunderToken: null,
    bridgeEnabled: true,
    bridgeTag: 'zunder',
    flameNoteEnabled: true,
    readingNotesFolder: 'raw',
    syncAdapter: 'obsidian-headless',
    syncShadow: false,
    readingTrashDays: 30,
    mailToken: null,
    mailSenders: [],
    mailbox: 'Vault',
    doneMailbox: 'Archive',
    mailPollMinutes: 5,
    embedUrl: null,
    embedModel: 'bge-m3',
    ttsProvider: null,
    elevenlabsKey: null,
    elevenlabsVoice: ELEVENLABS_VOICE,
    elevenlabsModel: ELEVENLABS_MODEL,
    episodeGuestVoice: ELEVENLABS_GUEST_VOICE,
    episodeModel: 'sonnet',
    episodeLanguage: DEFAULT_EPISODE_LANGUAGE,
    ingestNightly: true,
    ingestHour: 3,
    ingestModel: 'sonnet',
    ingestLimit: 20,
    ingestAgent: true,
    traumNightly: false,
    traumHour: 5,
    traumModel: 'sonnet',
    traumQuota: 40,
    traumMaxPages: 30,
    traumConflicts: false,
    sheetEnabled: false,
    sheetPlanHour: 5,
    sheetReviewHour: 18,
    sheetModel: 'sonnet',
    sheetNotesFolder: 'daily-notes',
    jevModel: JEV_DEFAULT_MODEL,
    sessionIdleDays: 30,
    sessionMaxDays: 90,
    ...defaults,
  };

  return {
    /** Gespeicherter Stand, wie die Einstellungsseite ihn bearbeitet. */
    stored: () => stored,

    /** Die Umgebungswerte, die für leere Felder gelten. */
    defaults: () => d,

    /** Wirksame Einstellungen: gespeichert, sonst Standard. */
    get() {
      const ownZunder = stored.zunder.url && stored.zunder.token;
      const mailToken = stored.mail.token ?? d.mailToken;
      const senders = stored.mail.senders.length ? stored.mail.senders : d.mailSenders;
      const embedUrl = stored.embed.url ?? d.embedUrl;
      const tts = stored.tts ?? EMPTY.tts;
      const ttsKey = tts.key ?? d.elevenlabsKey;
      const ttsProvider = tts.provider ?? d.ttsProvider ?? (ttsKey ? 'elevenlabs' : 'geraet');
      return {
        tz: stored.tz ?? d.tz,
        vaultName: stored.vaultName ?? d.vaultName,
        inboxFolder: stored.inboxFolder ?? d.inboxFolder,
        zunder: ownZunder ? { ...stored.zunder, source: 'einstellungen' } : d.zunderUrl && d.zunderToken ? { url: d.zunderUrl, token: d.zunderToken, source: 'umgebung' } : null,
        // Ohne Zunder-Zugang ruht die Brücke trotzdem; `enabled` sagt nur, ob sie darf.
        bridge: { enabled: stored.bridge.enabled ?? d.bridgeEnabled, tag: stored.bridge.tag ?? d.bridgeTag },
        flameNote: { enabled: stored.flameNote.enabled ?? d.flameNoteEnabled },
        readingNotes: { folder: stored.readingNotes?.folder ?? d.readingNotesFolder, trashDays: stored.readingNotes?.trashDays ?? d.readingTrashDays },
        sync: { adapter: stored.sync?.adapter ?? d.syncAdapter, shadow: stored.sync?.shadow ?? d.syncShadow ?? false },
        // Mail-Abruf nur mit Token und freigegebenen Absendern, damit eine fremde Mail nichts anlegt.
        mail:
          mailToken && senders.length
            ? {
                token: mailToken,
                senders,
                mailbox: stored.mail.mailbox ?? d.mailbox,
                doneMailbox: stored.mail.doneMailbox ?? d.doneMailbox,
                pollMinutes: stored.mail.pollMinutes ?? d.mailPollMinutes,
                source: stored.mail.token ? 'einstellungen' : 'umgebung',
              }
            : null,
        embed: embedUrl ? { url: embedUrl, model: stored.embed.model ?? d.embedModel, source: stored.embed.url ? 'einstellungen' : 'umgebung' } : null,
        // Stimme vom Server nur mit Key; sonst liest das Gerät vor.
        tts:
          ttsProvider === 'elevenlabs' && ttsKey
            ? { provider: 'elevenlabs', key: ttsKey, voice: tts.voice ?? d.elevenlabsVoice, model: tts.model ?? d.elevenlabsModel, source: tts.key ? 'einstellungen' : 'umgebung' }
            : null,
        // Moderation spricht mit der Stimme vom Vorlesen, solange keine eigene gewählt ist.
        episodes: {
          host: stored.episodes?.host ?? tts.voice ?? d.elevenlabsVoice,
          guest: stored.episodes?.guest ?? d.episodeGuestVoice,
          model: stored.episodes?.model ?? d.episodeModel,
          language: stored.episodes?.language ?? d.episodeLanguage,
        },
        // Ingest ins Wiki: Entwürfe nachts um `hour` (Zeitzone oben), höchstens `limit` Dokumente;
        // `agent`: nach dem Übernehmen einpflanzen.
        ingest: {
          nightly: stored.ingest?.nightly ?? d.ingestNightly,
          hour: stored.ingest?.hour ?? d.ingestHour,
          model: stored.ingest?.model ?? d.ingestModel,
          limit: stored.ingest?.limit ?? d.ingestLimit,
          agent: stored.ingest?.agent ?? d.ingestAgent,
        },
        // Traum (VCP-156): nachts um `hour`; `quota` Journal-Einträge Rückstau, `maxPages` Seiten je Lauf.
        traum: {
          nightly: stored.traum?.nightly ?? d.traumNightly,
          hour: stored.traum?.hour ?? d.traumHour,
          model: stored.traum?.model ?? d.traumModel,
          quota: stored.traum?.quota ?? d.traumQuota,
          maxPages: stored.traum?.maxPages ?? d.traumMaxPages,
          conflicts: stored.traum?.conflicts ?? d.traumConflicts,
        },
        // Tagesbogen: Flammen landen nur mit Adresse, Token und Kalender auch in Lichtung.
        sheet: {
          enabled: stored.sheet?.enabled ?? d.sheetEnabled ?? false,
          planHour: stored.sheet?.planHour ?? d.sheetPlanHour ?? 5,
          reviewHour: stored.sheet?.reviewHour ?? d.sheetReviewHour ?? 18,
          model: stored.sheet?.model ?? d.sheetModel ?? 'sonnet',
          notesFolder: stored.sheet?.notesFolder ?? d.sheetNotesFolder ?? 'daily-notes',
          lichtung:
            stored.sheet?.lichtungUrl && stored.sheet.lichtungToken && stored.sheet.flameCalendar
              ? { url: stored.sheet.lichtungUrl, token: stored.sheet.lichtungToken, calendarId: stored.sheet.flameCalendar }
              : null,
        },
        // Vorsortieren des Feed-Eingangs (VCP-136): nur mit eigenem Key, keine Umgebungsvariable.
        jev: stored.jev?.key ? { key: stored.jev.key, model: stored.jev.model ?? d.jevModel, source: 'einstellungen' } : null,
        calendars: stored.calendars,
        hiddenEvents: stored.hiddenEvents ?? DEFAULT_HIDDEN_EVENTS,
        areaOrder: stored.areaOrder ?? [],
        // Ohne Nutzung nie länger als die Obergrenze.
        session: {
          idleDays: Math.min(stored.session.idleDays ?? d.sessionIdleDays, stored.session.maxDays ?? d.sessionMaxDays),
          maxDays: stored.session.maxDays ?? d.sessionMaxDays,
          generation: stored.session.generation,
        },
        version,
      };
    },

    save(input) {
      const next = validateSettings(input);
      if (file) writePrivate(file, `${JSON.stringify(next, null, 2)}\n`);
      stored = next;
      version += 1;
      for (const fn of listeners) {
        try {
          fn();
        } catch (err) {
          logger.warn?.(`Einstellungen: Reaktion auf Änderung fehlgeschlagen: ${err.message}`);
        }
      }
      return next;
    },

    /** Ruft `fn` nach jedem Speichern auf; liefert eine Funktion zum Abmelden. */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * Secret für das Sitzungs-Cookie: aus `SESSION_SECRET`, sonst einmal zufällig
 * erzeugt und unter `/data` abgelegt, damit Sitzungen einen Neustart überleben.
 */
export function loadOrCreateSecret(file, fromEnv = null) {
  if (fromEnv) return fromEnv;
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* noch keins da */
  }
  const secret = randomBytes(48).toString('base64url');
  writePrivate(file, `${secret}\n`);
  return secret;
}
