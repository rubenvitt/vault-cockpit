import { readFileSync } from 'node:fs';
import { maskSecrets } from './mask.js';
import { writePrivate } from '../cockpit/settings.js';
import { describeWeek, weekOf } from '../cockpit/week.js';
import { shadowItems } from '../sync/shadow-report.js';

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

/**
 * Merkzettel für einen Dienst ohne eigenen Status: letzter Erfolg, letzter
 * Fehler mit Text und ob der jüngste Versuch scheiterte. Nur im Speicher.
 */
export function createRunLog({ now = Date.now } = {}) {
  let s = { okAt: null, errorAt: null, error: null, failing: false };
  return {
    ok() {
      s.okAt = now();
      s.failing = false;
    },
    fail(err) {
      s.errorAt = now();
      s.error = String(err?.message ?? err ?? 'unbekannter Fehler');
      s.failing = true;
    },
    reset() {
      s = { okAt: null, errorAt: null, error: null, failing: false };
    },
    snapshot: () => ({ lastOkAt: iso(s.okAt), lastErrorAt: iso(s.errorAt), lastError: s.error, failing: s.failing }),
  };
}

/** Ab so langer Stille gilt ein Sync-Gerät als „unbekannt“. */
const DEVICE_QUIET_MS = 7 * 86_400_000;
/** „obsidian-plugin/0.3.0“ → „Plugin 0.3.0“. */
const clientName = (client) => {
  const m = /^obsidian-plugin\/(.+)$/.exec(client ?? '');
  return m ? `Plugin ${m[1]}` : (client ?? null);
};

const SYNC_STATE = {
  synced: ['ok', 'synchron'],
  syncing: ['ok', 'gleicht ab'],
  connecting: ['ok', 'verbindet'],
  starting: ['ok', 'startet'],
  disconnected: ['error', 'Verbindung zum Server getrennt'],
  error: ['error', 'meldet einen Fehler'],
  stale: ['error', 'Sidecar meldet sich nicht mehr'],
  stopped: ['error', 'Sync-Client gestoppt'],
  unknown: ['unknown', 'Zustand unbekannt'],
  disabled: ['off', 'aus'],
};

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};
const latest = (...times) => times.filter(Boolean).sort().at(-1) ?? null;
/** Zustand einer Liste von Teilen: Fehler schlägt alles, sonst ok, wenn eins lief. */
const worst = (items) => (items.some((i) => i.state === 'error') ? 'error' : items.some((i) => i.state === 'ok') ? 'ok' : 'unknown');

/** Gemerkter Stand aus `file`; fehlt sie oder ist sie kaputt, ein leerer. */
function loadRemembered(file) {
  if (!file) return {};
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

/**
 * Zustand der Hintergrunddienste für die Seite „Zustand“, den Hinweis in der
 * Kopfzeile und `/health`.
 *
 * Erhoben wird nichts doppelt: Sync, Index und Embeddings liefern dieselben
 * `status()`-Daten wie `vault_stats`, Mail-Abruf, Zunder-Brücke und Kalender
 * merken sich ihren letzten Lauf selbst, der Zunder-Zugang über einen
 * Merkzettel am Client (`zunderAccess`, gefüllt bei jedem Aufruf an Zunder).
 * `services()` liest nur diesen Stand und fragt nichts im Netz ab; `check()`
 * prüft vorher Zunder und Kalender einmal frisch.
 *
 * Mit `file` überstehen letzter Erfolg und letzter Fehler je Dienst einen
 * Neustart: Bis zum ersten Lauf danach ist der Zustand `unknown`, die Zeiten
 * stehen aber da. Die Datei schreibt `services()`, sobald sich etwas ändert.
 *
 * Je Dienst: `state` (`ok` läuft, `error` Fehler, `off` aus, `unknown` noch
 * kein Lauf), ein kurzer Satz, letzter Erfolg und letzter Fehler mit Text,
 * Kennzahlen (`facts`) und bei Kalender und Brücke die einzelnen Teile
 * (`items`). Fehlertexte sind maskiert (siehe mask.js): Gegenstellen spiegeln
 * gern Adressen mit Geheimnis oder Tokens zurück.
 */
export function createHealth({
  settings,
  sync = null,
  index = null,
  semantic = () => null,
  mail = () => null,
  bridge = null,
  zunder = () => null,
  zunderAccess = null,
  calendars = null,
  flameNote = null,
  // Feeds des Lesestapels (src/lesen/feeds.js): liefert den Dienst fertig, je Feed ein Teil.
  feeds = null,
  // Vorsortieren des Feed-Eingangs (src/lesen/jev.js): liefert den Dienst fertig.
  triage = null,
  // Lesestapel → Vault (src/lesen/vault-export.js, `health`): liefert den Dienst fertig.
  readingExport = null,
  // Session-Journal → r-worktime (src/journal/worktime.js): liefert den Dienst fertig.
  worktime = null,
  // Datei unter /data, die letzten Erfolg und letzten Fehler je Dienst über einen Neustart rettet (VCP-60).
  file = null,
  now = () => Date.now(),
  logger = console,
}) {
  const remembered = loadRemembered(file);
  let lastSaved = JSON.stringify(remembered);

  /**
   * Was ein Dienst seit dem Start noch nicht weiß (letzter Erfolg, letzter
   * Fehler), aus der Datei ergänzen, und Neues dort festhalten. Abgeschaltete
   * Dienste bleiben, wie sie sind. Fehlertexte sind schon maskiert.
   */
  function remember(s) {
    const items = s.items?.map(remember);
    if (s.state === 'off') return items ? { ...s, items } : s;
    const prev = remembered[s.id] ?? {};
    const filled = {
      ...s,
      lastOkAt: s.lastOkAt ?? prev.lastOkAt ?? null,
      lastErrorAt: s.lastErrorAt ?? prev.lastErrorAt ?? null,
      lastError: s.lastErrorAt || s.lastError ? s.lastError : (prev.lastError ?? null),
      ...(items ? { items } : {}),
    };
    remembered[s.id] = { lastOkAt: filled.lastOkAt, lastErrorAt: filled.lastErrorAt, lastError: filled.lastError };
    return filled;
  }

  function persist() {
    if (!file) return;
    const text = JSON.stringify(remembered);
    if (text === lastSaved) return;
    try {
      writePrivate(file, `${JSON.stringify(remembered, null, 2)}\n`);
      lastSaved = text;
    } catch (err) {
      logger.warn?.(`Zustand: ${file} nicht geschrieben — ${err.message}`);
    }
  }

  function secrets() {
    const s = settings.get();
    const d = settings.defaults?.() ?? {};
    const stored = settings.stored?.() ?? {};
    return [
      s.zunder?.token,
      d.zunderToken,
      stored.zunder?.token,
      s.mail?.token,
      d.mailToken,
      stored.mail?.token,
      s.jev?.key,
      ...s.calendars.flatMap((c) => [c.password, c.url]),
    ];
  }

  /**
   * Geräte des eigenen Syncs (VCP-123), nur wenn er selbst abgleicht (im
   * Schattenbetrieb zeigen die Vergleiche die Geräte). Ein Gerät, das sich
   * über eine Woche nicht gemeldet hat, ist `unknown`: kein Fehler, das
   * iPad liegt vielleicht nur in der Schublade.
   */
  function deviceItems(devices, t) {
    return devices.map((d) => {
      const seen = d.seenAt ? Date.parse(d.seenAt) : null;
      const quiet = !seen || t - seen > DEVICE_QUIET_MS;
      const client = clientName(d.client);
      return {
        id: `sync-device-${d.id}`,
        name: `Gerät ${d.name ?? d.id}`,
        state: quiet ? 'unknown' : 'ok',
        summary: [client, !seen ? 'noch nie verbunden' : quiet ? 'seit über einer Woche nicht gesehen' : null].filter(Boolean).join(', ') || null,
        lastOkAt: d.lastSyncAt ?? null,
        lastErrorAt: null,
        lastError: null,
      };
    });
  }

  function syncService() {
    const s = sync?.status() ?? { adapter: 'none', state: 'disabled' };
    const [ownState, summary] = SYNC_STATE[s.state] ?? ['unknown', s.state];
    const stale = s.state === 'stale';
    // Vergleichsberichte der Geräte (Schattenbetrieb, VCP-133); dauerhafte Abweichungen sind eine Störung.
    const shadow = s.shadow ? shadowItems(s.shadow, now()) : null;
    const state = shadow?.some((i) => i.state === 'error') ? 'error' : ownState;
    const devices = s.adapter === 'cockpit' && Array.isArray(s.devices) ? deviceItems(s.devices, now()) : null;
    const items = shadow || devices ? [...(devices ?? []), ...(shadow ?? [])] : null;
    return {
      id: 'sync',
      name: 'Sync',
      state,
      ...(items ? { items } : {}),
      ...(shadow ? { links: [{ href: '/zustand/sync-bericht.md', label: 'Abweichungsbericht (Markdown)' }, { href: '/zustand/sync-bericht.json', label: 'JSON' }] } : {}),
      summary: s.state === 'unknown' && s.reason ? s.reason : summary,
      lastOkAt: s.lastSyncAt ?? null,
      // Ohne eigenen Fehlertext gilt beim Stillstand das letzte Lebenszeichen.
      lastErrorAt: stale && !s.lastError ? (s.heartbeatAt ?? null) : (s.lastError?.at ?? null),
      lastError: stale && !s.lastError ? s.reason : (s.lastError?.message ?? null),
      facts: s.state === 'disabled' ? [] : [
        { label: 'Letzter Abgleich', at: s.lastSyncAt ?? null },
        ...(s.heartbeatAt ? [{ label: 'Letztes Lebenszeichen', at: s.heartbeatAt }] : []),
        { label: 'Dateibeobachtung', value: s.watching ? 'an' : 'aus, nur periodischer Neuaufbau' },
        ...(s.clientVersion ? [{ label: 'Client', value: s.clientVersion }] : []),
        ...(devices ? [{ label: 'Geräte', value: String(devices.length) }] : []),
      ],
    };
  }

  function indexService() {
    const stats = index.stats();
    const built = iso(index.lastBuiltAt?.());
    const err = index.lastError?.() ?? null;
    return {
      id: 'index',
      name: 'Index',
      state: err?.failing ? 'error' : built ? 'ok' : 'unknown',
      summary: err?.failing ? 'Aufbau fehlgeschlagen' : `${stats.total} Notizen`,
      lastOkAt: built,
      lastErrorAt: iso(err?.at),
      lastError: err?.message ?? null,
      facts: [
        { label: 'Notizen', value: `${stats.total}, davon ${stats.byClass?.core ?? 0} eigene` },
        { label: 'Letzter Aufbau', at: built },
        { label: 'Letzte Änderung', at: iso(index.lastChangedAt?.()) },
      ],
    };
  }

  function embedService() {
    const cfg = settings.get().embed;
    const base = { id: 'embeddings', name: 'Embeddings' };
    if (!cfg) return { ...base, state: 'off', summary: 'aus, nur Volltextsuche', facts: [] };
    const sem = semantic();
    if (!sem) return { ...base, state: 'unknown', summary: 'startet', facts: [{ label: 'Modell', value: cfg.model }] };
    const st = sem.status();
    const total = index?.embeddablePaths ? index.embeddablePaths().length : null;
    const pct = total ? Math.min(100, Math.round((st.notes / total) * 100)) : null;
    const state = st.state === 'error' ? 'error' : st.state === 'running' || st.lastRunAt ? 'ok' : 'unknown';
    const summary =
      st.state === 'error'
        ? 'Embedding-Server antwortet nicht wie erwartet'
        : st.state === 'running'
          ? `bettet ein${st.pending ? `, ${st.pending} ausstehend` : ''}`
          : st.lastRunAt
            ? pct === 100 ? 'vollständig' : `${pct ?? '?'} % eingebettet`
            : 'wartet auf den ersten Abgleich';
    return {
      ...base,
      state,
      summary,
      lastOkAt: st.lastRunAt,
      lastErrorAt: st.lastErrorAt,
      lastError: st.lastError,
      facts: [
        { label: 'Modell', value: st.model ?? cfg.model },
        { label: 'Fortschritt', value: total != null ? `${st.notes} von ${total} Notizen${pct != null ? ` (${pct} %)` : ''}, ${st.chunks} Abschnitte` : `${st.notes} Notizen` },
        ...(st.pending ? [{ label: 'Ausstehend', value: String(st.pending) }] : []),
        ...(hostOf(cfg.url) ? [{ label: 'Server', value: hostOf(cfg.url) }] : []),
      ],
    };
  }

  function mailService() {
    const cfg = settings.get().mail;
    const base = { id: 'mail', name: 'Mail-Abruf' };
    if (!cfg) {
      const token = settings.stored?.().mail?.token ?? settings.defaults?.().mailToken;
      return { ...base, state: 'off', summary: token ? 'aus: es fehlen freigegebene Absender' : 'nicht eingerichtet', facts: [] };
    }
    const m = mail();
    const state = !m ? 'unknown' : m.state === 'error' ? 'error' : m.state === 'ok' ? 'ok' : 'unknown';
    return {
      ...base,
      state,
      summary: !m ? 'startet' : m.state === 'error' ? 'Abruf fehlgeschlagen' : m.state === 'ok' ? `holt „${cfg.mailbox}“ ab` : 'erster Abruf läuft',
      lastOkAt: m?.lastOkAt ?? null,
      lastErrorAt: m?.lastErrorAt ?? null,
      lastError: m?.lastError ?? null,
      facts: [
        { label: 'Ordner', value: `${cfg.mailbox} → ${cfg.doneMailbox}` },
        { label: 'Abstand', value: `alle ${cfg.pollMinutes} min` },
        ...(m?.lastPollAt ? [{ label: 'Letzter Abruf', at: m.lastPollAt }, { label: 'Zuletzt verarbeitet', value: String(m.lastProcessed ?? 0) }] : []),
      ],
    };
  }

  function bridgeService() {
    const base = { id: 'bridge', name: 'Zunder-Brücke' };
    if (!bridge || !bridge.enabled()) return { ...base, state: 'off', summary: 'aus', facts: [] };
    if (!bridge.active()) return { ...base, state: 'off', summary: 'ruht, kein Zunder-Zugang', facts: [{ label: 'Tag', value: `#${bridge.tag}` }] };
    const st = bridge.status();
    const item = (id, name, r) => ({
      id,
      name,
      state: r.failing ? 'error' : r.okAt ? 'ok' : 'unknown',
      summary: r.failing || r.okAt ? null : 'noch kein Lauf',
      lastOkAt: r.okAt,
      lastErrorAt: r.errorAt,
      lastError: r.error,
    });
    const items = [item('bridge-transfer', 'Neue Checkboxen → Zunder', st.transfer), item('bridge-sync', 'Abgleich erledigt/verworfen (beide Richtungen)', st.sync)];
    const state = worst(items);
    const failed = items.filter((i) => i.state === 'error');
    const last = [...items].filter((i) => i.lastErrorAt).sort((a, b) => a.lastErrorAt.localeCompare(b.lastErrorAt)).at(-1);
    return {
      ...base,
      state,
      summary: failed.length ? `Fehler: ${failed.map((i) => i.name).join(', ')}` : state === 'ok' ? `überträgt #${bridge.tag}` : 'wartet auf den ersten Lauf',
      lastOkAt: latest(st.transfer.okAt, st.sync.okAt),
      lastErrorAt: last?.lastErrorAt ?? null,
      lastError: last?.lastError ?? null,
      facts: [{ label: 'Tag', value: `#${bridge.tag}` }],
      items,
    };
  }

  /** Flammen in der Feuer-Notiz (VCP-52): Fehler, wenn der letzte Lauf scheiterte. */
  function flameNoteService() {
    const base = { id: 'flame-note', name: 'Feuer-Notiz' };
    if (!settings.get().flameNote?.enabled) return { ...base, state: 'off', summary: 'aus', facts: [] };
    const st = flameNote.status();
    const failing = Boolean(st.lastError && st.lastError.at === st.lastRun);
    const state = failing ? 'error' : st.lastOkAt ? 'ok' : 'unknown';
    return {
      ...base,
      state,
      summary: failing ? 'Flammen nicht eingetragen' : st.lastOkAt ? 'trägt die Flammen der Woche ein' : 'wartet auf den ersten Lauf',
      lastOkAt: st.lastOkAt,
      lastErrorAt: st.lastError?.at ?? null,
      lastError: st.lastError?.message ?? null,
      facts: st.lastWrite ? [{ label: 'Zuletzt geschrieben', value: `${st.lastWrite.path} (${st.lastWrite.week})` }] : [],
    };
  }

  function zunderService() {
    const z = settings.get().zunder;
    const base = { id: 'zunder', name: 'Zunder-Zugang' };
    if (!z) return { ...base, state: 'off', summary: 'nicht eingerichtet', facts: [] };
    const a = zunderAccess?.snapshot() ?? { lastOkAt: null, lastErrorAt: null, lastError: null, failing: false };
    const rejected = a.failing && /HTTP 40[13]\b/.test(a.lastError ?? '');
    return {
      ...base,
      state: a.failing ? 'error' : a.lastOkAt ? 'ok' : 'unknown',
      summary: rejected ? 'Zunder lehnt den Token ab' : a.failing ? 'Zunder nicht erreichbar' : a.lastOkAt ? 'angenommen' : 'noch nicht geprüft',
      lastOkAt: a.lastOkAt,
      lastErrorAt: a.lastErrorAt,
      lastError: a.lastError,
      facts: [
        ...(hostOf(z.url) ? [{ label: 'Adresse', value: hostOf(z.url) }] : []),
        { label: 'Quelle', value: z.source === 'einstellungen' ? 'Einstellungen' : 'Umgebung' },
      ],
    };
  }

  function calendarService() {
    const base = { id: 'calendars', name: 'Kalender' };
    const list = settings.get().calendars;
    if (!list.length || !calendars) return { ...base, state: 'off', summary: 'keine Kalender', facts: [] };
    const items = (calendars.status?.() ?? []).map((c, i) => ({
      id: `calendar-${c.id ?? i}`,
      name: c.name,
      state: c.failing ? 'error' : c.lastOkAt ? 'ok' : 'unknown',
      summary: c.failing ? null : c.lastOkAt ? `${c.count} ${c.count === 1 ? 'Termin' : 'Termine'} im letzten Abruf` : 'noch nicht abgerufen',
      lastOkAt: c.lastOkAt,
      lastErrorAt: c.lastErrorAt,
      lastError: c.lastError,
    }));
    const failed = items.filter((i) => i.state === 'error');
    const last = [...items].filter((i) => i.state === 'error' && i.lastErrorAt).sort((a, b) => a.lastErrorAt.localeCompare(b.lastErrorAt)).at(-1);
    return {
      ...base,
      state: worst(items),
      summary: failed.length ? `${failed.length} von ${items.length} nicht erreichbar` : `${items.length} Kalender`,
      lastOkAt: latest(...items.map((i) => i.lastOkAt)),
      lastErrorAt: last?.lastErrorAt ?? null,
      lastError: last ? `${last.name}: ${last.lastError}` : null,
      facts: [],
      items,
    };
  }

  /** Alle Dienste mit maskierten Fehlertexten, ohne Netzabfrage. */
  function services() {
    const hidden = secrets();
    const clean = (s) => ({
      lastOkAt: null,
      lastErrorAt: null,
      lastError: null,
      ...s,
      ...(s.lastError ? { lastError: maskSecrets(s.lastError, { secrets: hidden }) } : {}),
      ...(s.summary ? { summary: maskSecrets(s.summary, { secrets: hidden, max: 200 }) } : {}),
      ...(s.items ? { items: s.items.map(clean) } : {}),
    });
    const list = [syncService(), ...(index ? [indexService()] : []), embedService(), mailService(), bridgeService(), ...(flameNote ? [flameNoteService()] : []), zunderService(), calendarService(), ...(feeds ? [feeds()] : []), ...(triage ? [triage()] : []), ...(readingExport ? [readingExport()] : []), ...(worktime ? [worktime()] : [])]
      .map(clean)
      .map(remember);
    persist();
    return list;
  }

  return {
    services,

    /** Dienste mit Fehler, knapp für die Kopfzeile. */
    failing: () => services().filter((s) => s.state === 'error').map(({ id, name }) => ({ id, name })),

    /** Für `/health`: steht irgendwo ein Fehler? Ohne Details. */
    degraded() {
      try {
        return services().some((s) => s.state === 'error');
      } catch {
        return true;
      }
    },

    /** Zunder und Kalender einmal frisch prüfen, dann `services()`. */
    async check() {
      const { tz, zunder: z, calendars: list } = settings.get();
      const jobs = [];
      const client = z ? zunder() : null;
      // Leichteste Abfrage; der Merkzettel am Client hält das Ergebnis fest.
      if (client?.listStructure) jobs.push(client.listStructure());
      if (calendars?.check && list.length) {
        const week = describeWeek(weekOf(new Date(now()), tz), tz);
        jobs.push(calendars.check(week.start, week.end));
      }
      await Promise.allSettled(jobs);
      return services();
    },
  };
}
