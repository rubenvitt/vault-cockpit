'use strict';

/*
 * Cockpit Sync (VCP-121): Obsidian-Plugin, das den Vault über `/sync/v1` mit
 * dem Cockpit abgleicht, auf Desktop und Mobil. Nur Vault-API, requestUrl und
 * WebCrypto, kein Node. Bewusst eine einzige Datei ohne Build-Schritt; die
 * Sync-Logik (createSyncEngine, createApi) hängt nicht an Obsidian und wird
 * unter Node getestet (test/obsidian-plugin.test.js).
 *
 * Ablauf eines Abgleichs: holen, schicken, noch einmal holen.
 * - Holen: Änderungen seit `cursor` (beim ersten Mal der ganze Stand). Was
 *   lokal unverändert ist, wird übernommen bzw. gelöscht (in den
 *   Obsidian-Papierkorb). Ist eine Datei auf beiden Seiten geändert, bleibt
 *   sie fürs Schicken liegen.
 * - Schicken: jede lokal geänderte Datei mit der zuletzt bekannten Fassung als
 *   Basis. Konflikte löst der Server (VCP-122: zusammenführen oder
 *   Konfliktkopie); weicht sein Ergebnis ab, wird es geholt. Lokal gelöschte
 *   Dateien werden auf dem Server gelöscht, außer sie wurden dort inzwischen
 *   geändert (dann kommen sie zurück).
 *
 * Gemerkt wird je Datei die Fassung des Servers (Hash) und Größe und mtime
 * der lokalen Datei dazu; so muss nur neu gehasht werden, was sich geändert hat.
 *
 * Ausschlussliste (VCP-139): Der Server schickt in `state` und `changes` die
 * Muster aus Einstellungen → Sync mit (`exclude`). Was sie treffen, schickt
 * das Plugin nicht, holt es nicht und vergleicht es nicht; vorhandene Kopien
 * bleiben liegen. Ändert sich die Liste, gleicht es einmal komplett ab.
 *
 * Modus „Nur vergleichen“ (Schattenbetrieb, VCP-133, Standard): Solange noch
 * Obsidian Sync abgleicht, schreibt das Plugin nichts, weder lokal noch im
 * Cockpit. Es vergleicht den lokalen Vault mit dem Stand im Cockpit und meldet
 * die Abweichungen (createCompare), die das Cockpit unter Zustand zeigt.
 */

let obsidian = null;
try {
  obsidian = require('obsidian');
} catch {
  // Unter Node (Tests) gibt es nur die Sync-Logik.
}

const isHidden = (path) => path.split('/').some((part) => part.startsWith('.'));

/*
 * Ausschlussmuster wie `.gitignore`, vereinfacht. Kopie von
 * src/sync/exclude.js (dort beschrieben); test/sync-exclude.test.js hält
 * beide gleich.
 */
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

function compileOne(raw) {
  let p = String(raw).trim().normalize('NFC');
  const dirOnly = p.endsWith('/');
  p = p.replace(/\/+$/, '').replace(/^\.\//, '');
  const anchored = p.includes('/');
  p = p.replace(/^\/+/, '');
  if (!p) return null;
  const re = globToRegex(p);
  return (parts, isDir) => {
    const last = isDir || !dirOnly ? parts.length : parts.length - 1;
    for (let n = 1; n <= last; n += 1) {
      if (anchored ? re.test(parts.slice(0, n).join('/')) : re.test(parts[n - 1])) return true;
    }
    return false;
  };
}

/** `(path, isDir = false) → bool` für eine Musterliste. */
function compileExclude(patterns) {
  const tests = (patterns ?? []).map(compileOne).filter(Boolean);
  if (!tests.length) return () => false;
  return (path, isDir = false) => {
    const parts = String(path).normalize('NFC').split('/');
    return tests.some((t) => t(parts, isDir));
  };
}

const sameList = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

async function sha256(data) {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

class SyncHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Lesen, Schreiben oder Löschen einer einzelnen Datei im lokalen Vault ist gescheitert. */
class FileError extends Error {
  constructor(path, cause) {
    super(cause?.message || String(cause));
    this.path = path;
    this.cause = cause;
  }
}

/** Zeichen, die Windows und Android in Dateinamen nicht erlauben (VCP-137). */
const UNPORTABLE = /[:*?"<>|\\]/;

/**
 * Protokoll-Client. `request(method, path, params, body)` liefert
 * `{status, headers, body: ArrayBuffer}`; die Kopfzeilen in Kleinbuchstaben.
 */
function createApi(request) {
  const text = (r) => new TextDecoder().decode(r.body);
  const json = (r) => {
    try {
      return JSON.parse(text(r));
    } catch {
      return {};
    }
  };
  const check = (r) => {
    if (r.status === 200) return r;
    if (r.status === 401) throw new SyncHttpError(401, 'Token ungültig oder ohne Recht „Sync“');
    if (r.status === 503) throw new SyncHttpError(503, 'Eigener Sync ist im Cockpit aus (Einstellungen → Sync)');
    throw new SyncHttpError(r.status, json(r).error || `HTTP ${r.status}`);
  };
  return {
    async state() {
      return json(check(await request('GET', '/sync/v1/state')));
    },
    async changes(since) {
      return json(check(await request('GET', '/sync/v1/changes', { since: String(since) })));
    },
    /** Long-Polling: kehrt zurück, sobald der Server über `since` hinaus ist, spätestens nach `wait` s. */
    async waitForChanges(since, wait) {
      return json(check(await request('GET', '/sync/v1/changes', { since: String(since), limit: '1', wait: String(wait) })));
    },
    /** Inhalt und Fassung einer Datei, oder null, wenn es sie nicht (mehr) gibt. */
    async get(path) {
      const r = await request('GET', '/sync/v1/file', { path });
      if (r.status === 404) return null;
      check(r);
      return { data: r.body, hash: r.headers['x-sync-hash'], mtime: Number(r.headers['x-sync-mtime']) || null };
    },
    async put(path, data, base, mtime) {
      const params = { path, base: base || '' };
      if (mtime) params.mtime = String(Math.floor(mtime));
      const r = await request('POST', '/sync/v1/file', params, data);
      if (r.status === 401 || r.status === 503) check(r);
      return { status: r.status, body: json(r) };
    },
    /** Vergleichsbericht im Schattenbetrieb. */
    async report(body) {
      const data = new TextEncoder().encode(JSON.stringify(body)).buffer;
      return json(check(await request('POST', '/sync/v1/report', {}, data)));
    },
    async del(path, base) {
      const r = await request('POST', '/sync/v1/delete', { path, base: base || '' });
      if (r.status === 401 || r.status === 503) check(r);
      return { status: r.status, body: json(r) };
    },
  };
}

/**
 * Sync-Logik. `fs` ist der lokale Vault:
 * `list() → [{path, size, mtime}]`, `stat(path) → {size, mtime} | null`,
 * `read(path) → ArrayBuffer`, `write(path, data, mtime)`, `remove(path)`.
 * `state` (`{cursor, files, pending}`) wird fortgeschrieben und mit `save` gesichert.
 *
 * Scheitert eine einzelne Datei lokal (VCP-137, etwa ein Name, den das System
 * nicht erlaubt), landet sie in `problems` und der Abgleich geht weiter. Eine
 * Änderung des Servers, die sich nicht anwenden ließ, bleibt in `pending` und
 * wird bei jedem Abgleich erneut versucht; als bekannt gemerkt wird sie erst,
 * wenn sie lokal angekommen ist, damit das Schicken sie nicht für lokal
 * gelöscht hält.
 */
function createSyncEngine({ fs: vault, api, state, save = async () => {}, log = () => {} }) {
  if (!state.files) state.files = {};
  if (!state.pending) state.pending = {};
  if (state.cursor === undefined) state.cursor = null;
  if (!Array.isArray(state.exclude)) state.exclude = [];
  let excluded = compileExclude(state.exclude);
  // Versteckt oder ausgeschlossen: gehört nicht zum Abgleich.
  const skip = (path) => isHidden(path) || excluded(path);
  const useExclude = (list) => {
    state.exclude = Array.isArray(list) ? list : [];
    excluded = compileExclude(state.exclude);
  };
  let stats;

  // Fehler einer einzelnen Datei als FileError kenntlich machen; Fehler des Servers bleiben, wie sie sind.
  const fs = { list: () => vault.list() };
  for (const op of ['stat', 'read', 'write', 'remove']) {
    fs[op] = async (path, ...args) => {
      try {
        return await vault[op](path, ...args);
      } catch (e) {
        throw new FileError(path, e);
      }
    };
  }

  /** Führt `fn` für eine Datei aus; scheitert sie lokal, steht das in `problems` und es geht weiter. */
  async function each(path, fn) {
    try {
      await fn();
      return true;
    } catch (e) {
      if (!(e instanceof FileError)) throw e;
      const problem = `${path}: ${e.message}`;
      // Holen läuft zweimal je Abgleich: dieselbe Datei nur einmal melden.
      if (!stats.problems.includes(problem)) stats.problems.push(problem);
      log(`Sync: ${path} übersprungen: ${e.message}`);
      return false;
    }
  }

  /** Eine Änderung des Servers anwenden; was lokal scheitert, wird beim nächsten Mal erneut versucht. */
  async function apply(entry) {
    if (await each(entry.path, () => applyRemote(entry))) delete state.pending[entry.path];
    else state.pending[entry.path] = entry.hash;
  }

  const remember = (path, hash, st) => {
    state.files[path] = { hash, size: st.size, mtime: st.mtime };
  };

  /** Lokaler Stand mit Hash; gehasht wird nur, wenn sich Größe oder mtime geändert haben. */
  async function local(path) {
    const st = await fs.stat(path);
    if (!st) return null;
    const known = state.files[path];
    if (known && known.size === st.size && known.mtime === st.mtime) return { ...st, hash: known.hash };
    const data = await fs.read(path);
    return { ...st, hash: await sha256(data), data };
  }

  /**
   * Holt die Fassung des Servers. `expect` ist der Hash, den die lokale Datei
   * haben muss, damit sie überschrieben werden darf (null = darf nicht existieren,
   * undefined = egal); sonst bleibt sie fürs Schicken liegen.
   */
  async function download(path, expect) {
    const unchanged = async () => expect === undefined || ((await local(path))?.hash ?? null) === expect;
    if (!(await unchanged())) return false;
    const got = await api.get(path);
    // Während des Holens lokal geändert: nicht überschreiben, das nächste Schicken nimmt es mit.
    if (!got || !(await unchanged())) return false;
    await fs.write(path, got.data, got.mtime);
    remember(path, got.hash, await fs.stat(path));
    stats.down += 1;
    return true;
  }

  async function removeLocal(path) {
    await fs.remove(path);
    delete state.files[path];
    stats.removed += 1;
  }

  async function applyRemote({ path, hash }) {
    if (skip(path)) return;
    const known = state.files[path];
    if (known && known.hash === hash) return;
    const mine = await local(path);
    if (hash === null) {
      if (!mine) delete state.files[path];
      else if (known && mine.hash === known.hash) await removeLocal(path);
      // Sonst lokal geändert: Ändern gewinnt, das Schicken stellt sie wieder her.
      return;
    }
    // Lokal gelöscht und dort geändert: Ändern gewinnt.
    if (!mine) return void (await download(path, null));
    if (mine.hash === hash) return remember(path, hash, mine);
    if (known && mine.hash === known.hash) return void (await download(path, known.hash));
    // Auf beiden Seiten geändert: das Schicken lässt den Server zusammenführen.
  }

  // Im Schattenbetrieb schreibt das Cockpit nicht: dann auch hier nichts holen oder löschen.
  const guard = (page) => {
    if (page.readOnly) throw new SyncHttpError(403, 'Das Cockpit ist im Schattenbetrieb: im Plugin „Nur vergleichen“ wählen');
  };

  async function pull() {
    if (state.cursor === null) {
      // Erster Abgleich (oder neuer Server): alles vergleichen, nichts vorausgesetzt.
      const snap = await api.state();
      guard(snap);
      useExclude(snap.exclude);
      state.files = {};
      state.pending = {};
      for (const entry of snap.files) await apply(entry);
      state.cursor = snap.cursor;
      return;
    }
    for (const [path, hash] of Object.entries(state.pending)) await apply({ path, hash });
    for (;;) {
      const page = await api.changes(state.cursor);
      guard(page);
      if (page.cursor < state.cursor) {
        // Der Server zählt neu (Journal neu aufgebaut): einmal komplett abgleichen.
        log('Sync: Server-Stand ist neu, gleiche komplett ab');
        state.cursor = null;
        return pull();
      }
      if (!sameList(page.exclude, state.exclude)) {
        // Neue Ausschlussliste: einmal komplett abgleichen, damit wieder Erlaubtes ankommt.
        log('Sync: Ausschlussliste geändert, gleiche komplett ab');
        state.cursor = null;
        return pull();
      }
      for (const entry of page.changes) await apply(entry);
      state.cursor = page.cursor;
      if (!page.more) return;
    }
  }

  async function push() {
    const seen = new Set();
    for (const f of await fs.list()) {
      if (skip(f.path)) continue;
      seen.add(f.path);
      const known = state.files[f.path];
      if (known && known.size === f.size && known.mtime === f.mtime) continue;
      await each(f.path, async () => {
        const mine = await local(f.path);
        if (!mine) return;
        if (known && mine.hash === known.hash) return remember(f.path, mine.hash, mine);
        await upload(f.path, mine);
      });
    }
    for (const path of Object.keys(state.files)) {
      if (seen.has(path)) continue;
      if (skip(path)) {
        // Inzwischen ausgeschlossen: vergessen, nicht auf dem Server löschen.
        delete state.files[path];
        continue;
      }
      await each(path, async () => {
        if (await fs.stat(path)) return;
        const res = await api.del(path, state.files[path].hash);
        if (res.status !== 200) {
          stats.problems.push(`${path}: ${res.body.error || `HTTP ${res.status}`}`);
          return;
        }
        if (res.body.entry?.hash) {
          // Auf dem Server inzwischen geändert: die Datei kommt zurück.
          await download(path, null);
        } else {
          delete state.files[path];
          stats.up += 1;
        }
      });
    }
  }

  async function upload(path, mine) {
    const data = mine.data ?? (await fs.read(path));
    const res = await api.put(path, data, state.files[path]?.hash ?? null, mine.mtime);
    if (res.status !== 200) {
      // 409 heißt: gerade geändert, beim nächsten Mal wieder. 413/400/case: bleibt lokal.
      if (res.status !== 409 || res.body.error === 'case') stats.problems.push(`${path}: ${res.body.error || `HTTP ${res.status}`}`);
      return;
    }
    const { entry, resolution } = res.body;
    stats.up += 1;
    // Geht hoch, kommt aber auf manchen Geräten nicht an: einmal beim Hochladen sagen.
    if (!state.files[path] && UNPORTABLE.test(path)) {
      stats.problems.push(`${path}: Name enthält Zeichen, die Windows und Android nicht erlauben (: * ? " < > | \\)`);
    }
    if (resolution === 'copy') stats.conflicts.push(res.body.copy.path);
    if (entry.hash === mine.hash) remember(path, entry.hash, mine);
    // Zusammengeführt oder Server behält seine Fassung (die eigene liegt als Kopie dort).
    else await download(path, mine.hash);
  }

  return {
    /** Ein voller Abgleich; liefert, was passiert ist. */
    async sync() {
      stats = { down: 0, up: 0, removed: 0, conflicts: [], problems: [] };
      try {
        await pull();
        await push();
        await pull();
      } finally {
        await save();
      }
      return stats;
    },
  };
}

/**
 * Nur vergleichen (Schattenbetrieb): lokaler Vault gegen den Stand im
 * Cockpit, ohne etwas zu schreiben. `state` merkt sich Hashes (`hashes`) und
 * seit wann jede Abweichung besteht (`since`); der Bericht geht ans Cockpit.
 */
function createCompare({ fs, api, state, save = async () => {}, now = () => Date.now() }) {
  if (!state.hashes) state.hashes = {};
  if (!state.since) state.since = {};
  return {
    async compare() {
      const snap = await api.state();
      const excluded = compileExclude(snap.exclude);
      const skip = (path) => isHidden(path) || excluded(path);
      const remote = new Map(snap.files.filter((f) => !skip(f.path)).map((f) => [f.path, f.hash]));
      const local = new Map();
      for (const f of await fs.list()) {
        if (skip(f.path)) continue;
        const known = state.hashes[f.path];
        if (known && known.size === f.size && known.mtime === f.mtime) {
          local.set(f.path, known.hash);
          continue;
        }
        const st = await fs.stat(f.path);
        if (!st) continue;
        const hash = await sha256(await fs.read(f.path));
        state.hashes[f.path] = { hash, size: st.size, mtime: st.mtime };
        local.set(f.path, hash);
      }
      for (const path of Object.keys(state.hashes)) if (!local.has(path)) delete state.hashes[path];

      const t = now();
      const diffs = [];
      for (const path of new Set([...local.keys(), ...remote.keys()])) {
        const l = local.get(path);
        const r = remote.get(path);
        if (l === r) continue;
        const kind = r === undefined ? 'only_local' : l === undefined ? 'only_server' : 'different';
        const key = `${kind}:${path}`;
        diffs.push({ path, kind, since: state.since[key] ?? t });
      }
      state.since = Object.fromEntries(diffs.map((d) => [`${d.kind}:${d.path}`, d.since]));
      diffs.sort((a, b) => a.path.localeCompare(b.path));
      // Mehr nimmt das Cockpit nicht an; dann stimmt ohnehin Grundsätzliches nicht.
      // `truncated` sagt ihm, dass Fehlendes deshalb nicht aufgelöst ist.
      await api.report({ compared: local.size, diffs: diffs.slice(0, 2000), truncated: diffs.length > 2000 });
      await save();
      return { compared: local.size, diffs };
    },
  };
}

/**
 * Cockpit-Adresse prüfen (VCP-125): Der Vault geht nur per TLS über die Leitung.
 * Erlaubt ist https, http nur für den eigenen Rechner (Tests, lokale Entwicklung).
 * Gibt die Basis ohne Schrägstrich am Ende zurück, sonst wirft es mit deutscher Meldung.
 */
function syncBase(url) {
  let parsed;
  try {
    parsed = new URL(String(url ?? '').trim());
  } catch {
    throw new Error('Cockpit-URL ist keine gültige Adresse');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new Error('Cockpit-URL muss mit https:// beginnen, der Sync überträgt den Vault nur verschlüsselt');
  }
  return parsed.href.replace(/[?#].*$/, '').replace(/\/+$/, '');
}

module.exports = { createSyncEngine, createCompare, createApi, sha256, SyncHttpError, FileError, isHidden, syncBase, compileExclude };

if (obsidian) {
  const { Plugin, PluginSettingTab, Setting, Notice, Modal, Platform, requestUrl, debounce, setIcon } = obsidian;

  // Erst vergleichen (neben Obsidian Sync), synchronisieren erst nach dem Umstieg.
  const DEFAULTS = { url: '', token: '', mode: 'compare', intervalMinutes: 5, state: { cursor: null, files: {} }, compare: { hashes: {}, since: {} } };
  const GRACE_MS = 10 * 60_000;

  /** Lokaler Vault über die Adapter-API (sieht auch Anhänge, schreibt Bytes). */
  const vaultFs = (app) => {
    const adapter = app.vault.adapter;
    return {
      list: async () => app.vault.getFiles().map((f) => ({ path: f.path, size: f.stat.size, mtime: f.stat.mtime })),
      async stat(path) {
        const st = await adapter.stat(path);
        return st && st.type === 'file' ? { size: st.size, mtime: st.mtime } : null;
      },
      read: (path) => adapter.readBinary(path),
      async write(path, data, mtime) {
        const dir = path.split('/').slice(0, -1).join('/');
        if (dir && !(await adapter.exists(dir))) await adapter.mkdir(dir);
        await adapter.writeBinary(path, data, mtime ? { mtime } : undefined);
      },
      async remove(path) {
        const file = app.vault.getAbstractFileByPath(path);
        if (file) await app.vault.trash(file, false);
        else if (await adapter.exists(path)) await adapter.trashLocal(path);
      },
    };
  };

  module.exports = class CockpitSyncPlugin extends Plugin {
    async onload() {
      this.settings = Object.assign({}, DEFAULTS, await this.loadData());
      this.running = null;
      this.again = false;
      this.last = null;

      this.statusEl = this.addStatusBarItem();
      this.ribbon = this.addRibbonIcon('refresh-cw', 'Cockpit Sync: jetzt abgleichen', () => this.syncNow(true));
      this.addCommand({ id: 'sync-now', name: 'Jetzt abgleichen', callback: () => this.syncNow(true) });
      this.addCommand({ id: 'show-diffs', name: 'Abweichungen anzeigen', callback: () => this.showDiffs() });
      this.addSettingTab(new CockpitSyncSettings(this.app, this));
      // Einrichtungslink aus dem Cockpit (Einstellungen → Sync-Geräte, VCP-123):
      // obsidian://cockpit-sync?url=…&token=…&name=… setzt Adresse und Token, erst nach Rückfrage.
      this.registerObsidianProtocolHandler('cockpit-sync', (params) => this.setupFromLink(params));
      this.show('bereit');

      const soon = debounce(() => this.syncNow(), 5000, true);
      this.app.workspace.onLayoutReady(() => {
        this.syncNow();
        // Nach Änderungen nur synchronisieren; beim Vergleichen läuft Obsidian Sync ohnehin noch hinterher.
        for (const name of ['create', 'modify', 'delete', 'rename']) this.registerEvent(this.app.vault.on(name, () => this.settings.mode === 'sync' && soon()));
      });
      this.restartInterval();
      // Mobil: beim Zurückkommen in die App.
      this.registerDomEvent(document, 'visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        // iOS kann eine offene Anfrage beim Einfrieren hängen lassen: alte Schleife aufgeben, nach dem Abgleich startet eine neue.
        this.watchGen = (this.watchGen ?? 0) + 1;
        this.watching = false;
        this.syncNow();
      });
    }

    onunload() {
      this.unloaded = true;
    }

    /**
     * Echtzeit im Vordergrund: Long-Polling auf `changes`, bei jeder Änderung auf
     * dem Server ein Abgleich. Endet im Hintergrund, beim Vergleichen und beim Entladen.
     */
    async watch() {
      if (this.watching) return;
      this.watching = true;
      const gen = (this.watchGen = (this.watchGen ?? 0) + 1);
      const api = createApi((...a) => this.request(...a));
      const pause = (ms) => new Promise((r) => window.setTimeout(r, ms));
      try {
        while (gen === this.watchGen && !this.unloaded && this.settings.mode === 'sync' && this.settings.state.cursor !== null && document.visibilityState === 'visible') {
          const since = this.settings.state.cursor;
          const t0 = Date.now();
          try {
            const page = await api.waitForChanges(since, 25);
            if (page.changes.length || page.cursor !== since) {
              await this.syncNow();
              // Abgleich kam nicht voran (Fehler): nicht im Takt der Antworten wiederholen.
              if (this.settings.state.cursor === since) await pause(10_000);
            }
            // Server ohne Long-Polling antwortet sofort: nicht im Kreis fragen.
            else if (Date.now() - t0 < 1000) await pause(60_000);
          } catch {
            await pause(10_000);
          }
        }
      } finally {
        if (gen === this.watchGen) this.watching = false;
      }
    }

    restartInterval() {
      if (this.timer) window.clearInterval(this.timer);
      const minutes = Number(this.settings.intervalMinutes) || 0;
      this.timer = minutes > 0 ? this.registerInterval(window.setInterval(() => this.syncNow(), minutes * 60_000)) : null;
    }

    show(text, error = false) {
      this.statusEl.setText(`Cockpit Sync: ${text}`);
      this.statusEl.toggleClass('mod-warning', error);
      this.ribbon.setAttribute('aria-label', `Cockpit Sync: ${text}`);
    }

    /** Schattenbetrieb: vergleichen und berichten, nichts schreiben. */
    async compareNow(manual) {
      const r = await createCompare({
        fs: vaultFs(this.app),
        api: createApi((...a) => this.request(...a)),
        state: this.settings.compare,
        save: () => this.saveSettings(),
      }).compare();
      this.last = new Date();
      this.diffs = r.diffs;
      const problems = r.diffs.filter((d) => Date.now() - d.since > GRACE_MS).length;
      const time = this.last.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      this.show(
        problems ? `Vergleich ${time}, ${problems} Abweichung(en)` : `Vergleich ✓ ${time}${r.diffs.length ? ` (${r.diffs.length} frisch)` : ''}`,
        problems > 0,
      );
      if (manual) new Notice(`Cockpit Sync: ${r.compared} Dateien verglichen, ${r.diffs.length} Abweichung(en)`);
    }

    showDiffs() {
      const list = this.diffs ?? [];
      const label = { only_local: 'nur hier', only_server: 'nur im Cockpit', different: 'verschieden' };
      if (!list.length) return new Notice('Cockpit Sync: keine Abweichungen beim letzten Vergleich');
      const lines = list.slice(0, 20).map((d) => `${d.path} (${label[d.kind]}, seit ${Math.round((Date.now() - d.since) / 60_000)} min)`);
      new Notice(`Cockpit Sync, Abweichungen:\n${lines.join('\n')}${list.length > 20 ? `\n… und ${list.length - 20} weitere (Cockpit → Zustand)` : ''}`, 20000);
    }

    async saveSettings() {
      await this.saveData(this.settings);
    }

    /** Neue Cockpit-Adresse; bei einem anderen Server gleicht das Plugin beim nächsten Mal komplett ab. */
    setServer(raw) {
      const url = String(raw ?? '').trim();
      const s = this.settings;
      if (url.replace(/\/+$/, '') !== s.url.replace(/\/+$/, '')) {
        s.state = { cursor: null, files: {} };
        s.compare = { hashes: {}, since: {} };
      }
      s.url = url;
    }

    /**
     * Einrichtungslink: Adresse und Token übernehmen, aber nur nach Rückfrage,
     * denn ein fremder Link könnte den Vault sonst an einen anderen Server hängen.
     * Den Modus lässt er, wie er ist.
     */
    setupFromLink(params) {
      const token = String(params.token ?? '').trim();
      let url;
      try {
        url = syncBase(params.url);
      } catch (err) {
        return new Notice(`Cockpit Sync: Einrichtungslink nicht übernommen. ${err.message}`);
      }
      if (!token.startsWith('vct_')) return new Notice('Cockpit Sync: Der Einrichtungslink ist unvollständig.');
      const name = String(params.name ?? '').trim();
      const modal = new Modal(this.app);
      modal.titleEl.setText('Cockpit Sync einrichten');
      modal.contentEl.createEl('p', { text: `Diesen Vault mit ${url} abgleichen${name ? ` als Gerät „${name}“` : ''}?` });
      if (this.settings.url && this.settings.url.replace(/\/+$/, '') !== url.replace(/\/+$/, '')) {
        modal.contentEl.createEl('p', { text: `Bisher eingetragen: ${this.settings.url}. Beim nächsten Abgleich vergleicht das Plugin alles neu.` });
      }
      modal.contentEl.createEl('p', { text: `Modus bleibt: ${this.settings.mode === 'sync' ? 'Synchronisieren' : 'Nur vergleichen'}.` });
      new Setting(modal.contentEl)
        .addButton((b) => b.setButtonText('Abbrechen').onClick(() => modal.close()))
        .addButton((b) =>
          b
            .setButtonText('Übernehmen')
            .setCta()
            .onClick(async () => {
              this.setServer(url);
              this.settings.token = token;
              await this.saveSettings();
              modal.close();
              new Notice('Cockpit Sync: eingerichtet, gleiche ab …');
              this.syncNow(true);
            }),
        );
      modal.open();
    }

    request(method, path, params = {}, body) {
      const base = syncBase(this.settings.url);
      return requestUrl({
        url: `${base}${path}?${new URLSearchParams(params)}`,
        method,
        headers: { authorization: `Bearer ${this.settings.token}`, 'x-sync-client': `obsidian-plugin/${this.manifest.version}` },
        body,
        contentType: body ? 'application/octet-stream' : undefined,
        throw: false,
      }).then((r) => ({
        status: r.status,
        headers: Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
        body: r.arrayBuffer,
      }));
    }

    /** Ein Abgleich zur Zeit; was währenddessen ausgelöst wird, läuft danach einmal. */
    async syncNow(manual = false) {
      if (!this.settings.url || !this.settings.token) {
        this.show('nicht eingerichtet', true);
        if (manual) new Notice('Cockpit Sync: Cockpit-URL und Token in den Einstellungen eintragen');
        return;
      }
      try {
        syncBase(this.settings.url);
      } catch (err) {
        this.show('nur https', true);
        if (manual) new Notice(`Cockpit Sync: ${err.message}`);
        return;
      }
      if (this.running) {
        this.again = true;
        return this.running;
      }
      this.running = (async () => {
        do {
          this.again = false;
          this.show(this.settings.mode === 'sync' ? 'gleicht ab …' : 'vergleicht …');
          try {
            if (this.settings.mode !== 'sync') {
              await this.compareNow(manual);
              continue;
            }
            const engine = createSyncEngine({
              fs: vaultFs(this.app),
              api: createApi((...a) => this.request(...a)),
              state: this.settings.state,
              save: () => this.saveSettings(),
              log: (m) => console.log(m),
            });
            const s = await engine.sync();
            this.last = new Date();
            const time = this.last.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            this.show(s.problems.length ? `${time}, ${s.problems.length} Problem(e)` : `✓ ${time}`, s.problems.length > 0);
            if (s.conflicts.length) new Notice(`Cockpit Sync: Konflikt, deine Fassung liegt als Kopie daneben:\n${s.conflicts.join('\n')}`, 15000);
            if (s.problems.length) console.warn('Cockpit Sync:', s.problems);
            if (manual) new Notice(`Cockpit Sync: ${s.down} geholt, ${s.up} geschickt, ${s.removed} gelöscht`);
          } catch (err) {
            this.show(Platform.isMobile ? 'offline?' : `Fehler: ${err.message}`, true);
            if (manual || err.status === 401) new Notice(`Cockpit Sync: ${err.message}`);
            this.again = false;
          }
        } while (this.again);
      })();
      try {
        await this.running;
      } finally {
        this.running = null;
      }
      // Nach jedem Abgleich (Start, Zurückkommen, Intervall, von Hand) läuft das Long-Polling, falls noch nicht.
      if (this.settings.mode === 'sync' && this.settings.state.cursor !== null) this.watch();
    }
  };

  class CockpitSyncSettings extends PluginSettingTab {
    constructor(app, plugin) {
      super(app, plugin);
      this.plugin = plugin;
    }

    display() {
      const { containerEl } = this;
      const s = this.plugin.settings;
      containerEl.empty();
      new Setting(containerEl)
        .setName('Cockpit-URL')
        .setDesc('Adresse des Vault-Cockpits, z. B. https://vault.example.org. Nur https, der Vault geht nie unverschlüsselt über die Leitung.')
        .addText((t) =>
          t.setPlaceholder('https://…').setValue(s.url).onChange(async (v) => {
            this.plugin.setServer(v);
            await this.plugin.saveSettings();
          }),
        );
      new Setting(containerEl)
        .setName('Geräte-Token')
        .setDesc('Im Cockpit unter Einstellungen → Sync-Geräte ein Gerät anlegen; dessen Link oder QR-Code trägt URL und Token hier ein.')
        .addText((t) => {
          t.inputEl.type = 'password';
          t.setValue(s.token).onChange(async (v) => {
            s.token = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('Modus')
        .setDesc('„Nur vergleichen“, solange noch Obsidian Sync läuft: schreibt nichts und meldet Abweichungen ans Cockpit (Zustand → Sync). „Synchronisieren“ erst nach dem Umstieg.')
        .addDropdown((d) =>
          d
            .addOption('compare', 'Nur vergleichen (neben Obsidian Sync)')
            .addOption('sync', 'Synchronisieren')
            .setValue(s.mode)
            .onChange(async (v) => {
              s.mode = v;
              // Beim Wechsel aufs Synchronisieren einmal komplett abgleichen.
              if (v === 'sync') s.state = { cursor: null, files: {} };
              await this.plugin.saveSettings();
            }),
        );
      new Setting(containerEl)
        .setName('Abgleich alle … Minuten')
        .setDesc('Zusätzlich gleicht das Plugin beim Start, nach Änderungen und beim Zurückkommen in die App ab; solange die App offen ist, kommen Änderungen anderer Geräte sofort (Long-Polling). 0 = nur dann.')
        .addText((t) =>
          t.setValue(String(s.intervalMinutes)).onChange(async (v) => {
            s.intervalMinutes = Math.max(0, Number.parseInt(v, 10) || 0);
            await this.plugin.saveSettings();
            this.plugin.restartInterval();
          }),
        );
      new Setting(containerEl)
        .setName('Jetzt abgleichen')
        .setDesc(this.plugin.last ? `Zuletzt: ${this.plugin.last.toLocaleString()}` : 'Noch kein Abgleich in dieser Sitzung.')
        .addButton((b) => {
          setIcon(b.buttonEl, 'refresh-cw');
          b.onClick(() => this.plugin.syncNow(true));
        });
    }
  }
}
