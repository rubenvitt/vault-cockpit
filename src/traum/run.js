import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { localDate, zonedParts } from '../cockpit/week.js';
import { createAgentLock } from '../lesen/agent-lock.js';
import { startLoopback } from '../lesen/einpflanzen.js';
import { logStep, logTool } from '../lesen/worklog.js';
import { parseNote } from '../vault/markdown.js';
import { collectInput, renderPackage } from './collect.js';
import { guardTraumEditor } from './guard.js';
import { lintConflictsAndDrafts, runMycel, runMycelScan } from './mycel.js';
import { DEFAULT_MAX_TASKS, admitTasks, flushTasks, renderTaskSection, undoRunTasks, zunderPlaces } from './aufgaben.js';
import { applyEinordnung, digestEinordnung, findCandidates } from './einordnung.js';
import { deniedTerm, fold, parsePolicy } from './policy.js';
import { renderLegacy, renderReport } from './report.js';

/**
 * Der nächtliche Traum-Lauf (VCP-156): Eingang sammeln (src/traum/collect.js),
 * ein `claude -p`-Agent über einen eigenen MCP-Loopback mit dem Wächter-Editor
 * (src/traum/guard.js, Vorher-Stände über src/traum/snapshot.js), danach
 * deterministische Nacharbeit: Datenschutz-Scan und Secret-Scan (`mycel.py scan`) mit
 * Rücksetzen je Datei, `updated`, Versiegeln, Wasserstände, Altbestand, Log, `mycel.py index`, Bericht.
 *
 * Bricht der Lauf im Prozess ab (Zeitlimit, CLI-Fehler, Ausnahme), laufen
 * Datenschutz-Scan, `updated` und Versiegeln trotzdem, damit er rückgängig zu
 * machen ist; scheitert einer dieser Schritte, bleibt er unversiegelt. Ein
 * Neustart mitten im Lauf versiegelt nie. In beiden Fällen rückt der Wasserstand
 * nur für die per Policy verworfenen Arbeitseinträge vor, und der Bericht nennt den Abbruch.
 *
 * Zunder-Aufgaben (VCP-172, src/traum/aufgaben.js): Ist `traum.tasks` an, darf der Agent unter
 * `aufgaben` vorschlagen; Laterne prüft und legt nach dem Lauf an, auch Wartendes früherer Nächte.
 */

const SKILL = parseNote(readFileSync(new URL('./skills/wiki-traum/SKILL.md', import.meta.url), 'utf8')).body.trim();
const POLICY_PATH = '_System/traum-policy.md';
// Journal, Policy, Berichte, Skills: nichts unter _System/ ist für den Agenten lesbar.
const SYSTEM_DIR = '_System/';
const DIR = '_System/traeume';
const LEGACY = 'altbestand-offen';
const IDEA = /^00-inbox\/Ideen\/[^/]+\.md$/;
const RUN_ID = /^\d{4}-\d{2}-\d{2}-\d{4}$/;
const MAX_IDEAS = 2;
// Kein vault_graph: Termin- und Aufgaben-Knoten ohne `path` kämen am denyPaths-Filter vorbei.
const READ_TOOLS = ['vault_read', 'vault_search', 'vault_links', 'vault_list', 'vault_similar'];
const EDIT_TOOLS = ['vault_edit', 'vault_append', 'vault_set_frontmatter', 'vault_create'];
const HIDDEN = '(ausgeblendet: Datenschutz-Treffer)';
const OPEN_HIDDEN = '(Inhalt ausgeblendet: Datenschutz)';
const BLOCKED = 'Vorheriger Lauf ist noch nicht vollständig zurückgesetzt';
const noAccess = (n) => `Traum braucht Claude-Zugang (CLAUDE_CODE_OAUTH_TOKEN) – ${n} Einträge warten`;
const ARTEN = ['bestaetigt', 'ergaenzt', 'neu', 'befoerdert', 'zusammengelegt', 'verblasst', 'widerspruch_geloest', 'prozedur'];

const SYSTEM = [
  'Du pflegst nachts das persönliche Wissenswiki „Mycel“ in einem Obsidian-Vault (der „Traum“). Dein Auftrag ist der folgende Skill wiki-traum.',
  '',
  SKILL,
  '',
  '## Im Cockpit',
  '',
  `- Lesen: ${READ_TOOLS.join(', ')}. Schreiben: ${EDIT_TOOLS.join(', ')}. Vor jeder Änderung die Seite mit vault_read lesen.`,
  '- vault_edit ändert nur den Text unterhalb des Frontmatters; Frontmatter nur über vault_set_frontmatter (Listen wie `relations` und `sources` immer mit allen bisherigen Einträgen).',
  '- vault_create legt eine neue Seite an: folder (wiki/concepts, wiki/synthesis oder wiki/procedures), name ohne .md, content mit vollständigem Frontmatter.',
  '- Am Ende lieferst du das verlangte JSON und nichts sonst.',
].join('\n');

const PROMPT = 'Auf stdin steht das Paket dieser Nacht (<traum>). Arbeite es ab, wie im Skill beschrieben, und antworte danach mit dem verlangten JSON.';

const obj = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties });
const str = { type: 'string' };
const SCHEMA = obj(['zusammenfassung', 'aenderungen', 'verarbeitet', 'verworfen', 'offen_erledigt', 'ideen'], {
  zusammenfassung: str,
  aenderungen: { type: 'array', items: obj(['path', 'art', 'grund'], { path: str, art: { type: 'string', enum: ARTEN }, grund: str }) },
  verarbeitet: { type: 'array', items: str },
  verworfen: { type: 'array', items: obj(['id', 'grund'], { id: str, grund: str }) },
  offen_erledigt: { type: 'array', items: obj(['id', 'durch'], { id: str, durch: str }) },
  ideen: { type: 'array', items: obj(['path', 'grund'], { path: str, grund: str }) },
});
/**
 * Mit Zunder-Aufgaben (nur wenn `traum.tasks` an ist): `ort` ist eine ID aus dem Paket oder leer (Inbox),
 * `punkte` weitere offene Punkte derselben Aufgabe. `einordnung` je offenem Punkt (VCP-173):
 * `aufgabe` ist leer oder die Kennung einer im Paket genannten Zunder-Aufgabe.
 */
const SCHEMA_TASKS = {
  ...SCHEMA,
  required: [...SCHEMA.required, 'aufgaben', 'einordnung'],
  properties: {
    ...SCHEMA.properties,
    aufgaben: { type: 'array', items: obj(['herkunft', 'punkte', 'titel', 'beschreibung', 'ort'], { herkunft: str, punkte: { type: 'array', items: str }, titel: str, beschreibung: str, ort: str }) },
    einordnung: { type: 'array', items: obj(['id', 'art', 'beleg', 'aufgabe'], { id: str, art: { type: 'string', enum: ['aufgabe', 'laeuft', 'erledigt', 'hinfaellig', 'unklar'] }, beleg: str, aufgabe: str }) },
  },
};

/** Vorkommen je Deny-Begriff (nicht überlappend), gefaltet wie in deniedTerm. */
const termCounts = (text, rules) => {
  const hay = fold(text);
  return Object.fromEntries(rules.terms.map((t) => [t, hay.split(fold(t)).length - 1]));
};
const list = (v) => (Array.isArray(v) ? v : []);
const oneLine = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** Fremdtext (Agent, Fehlermeldung) mit Deny-Begriff fällt ganz weg. */
const mask = (text, rules, max = 600) => (deniedTerm(text, rules) ? HIDDEN : oneLine(text, max));
/** Fehlertext für den Bericht: mit Regeln maskiert, ohne Regeln nur gekürzt. */
const maskError = (msg, rules) => (rules ? mask(msg, rules, 500) : oneLine(msg, 500)) || 'unbekannter Fehler';
/** Dateiname im Bericht; ohne Regeln (Policy nicht lesbar) nie im Klartext. */
const hideName = (p, rules) => (!rules || deniedTerm(p, rules) ? 'Name ausgeblendet' : p);
/**
 * Offener Punkt aus `privat/` mit Deny-Begriff: Zeile und Datum bleiben, der Text nicht.
 * Die Nummer aus der ID hält gleiche Platzhalter eines Tages auseinander (renderLegacy prüft auf Doppel).
 * Immer ein neues Objekt: die Punkte sind Referenzen in den Traum-Zustand.
 */
const openItem = (o, rules) => (!rules || deniedTerm(o.text, rules)
  ? { ...o, text: `${OPEN_HIDDEN} · Nr. ${createHash('sha256').update(String(o.id)).digest('hex').slice(0, 6)}` }
  : o);

/** Log-Zusatz: Datenschutz- und Secret-Rücksetzer getrennt gezählt. */
function resetNote(stats) {
  const secrets = stats.secretZurueckgesetzt?.length ?? 0;
  const deny = stats.zurueckgesetzt.length - secrets;
  const parts = [deny && `${deny} wegen Datenschutz`, secrets && `${secrets} wegen Secrets`].filter(Boolean);
  return parts.length ? `, ${parts.join(', ')} zurückgesetzt` : '';
}

/** Bericht rendern; vorher läuft jeder Pfad und jeder offene Punkt durch die Maskierung. */
function renderMasked({ result, stats, ...rest }, rules) {
  const hide = (items) => items?.map((x) => ({ ...x, path: hideName(x.path, rules) }));
  return renderReport({
    ...rest,
    result: result && { ...result, aenderungen: hide(result.aenderungen), ideen: hide(result.ideen) },
    stats: {
      ...stats,
      zurueckgesetzt: (stats.zurueckgesetzt ?? []).map((p) => hideName(p, rules)),
      secretZurueckgesetzt: (stats.secretZurueckgesetzt ?? []).map((p) => hideName(p, rules)),
      openDue: (stats.openDue ?? []).map((o) => openItem(o, rules)),
      unclear: (stats.unclear ?? []).map((o) => ({ ...openItem(o, rules), by: o.by && mask(o.by, rules, 200) })),
    },
  });
}

/**
 * - `snapshots`, `state`: src/traum/snapshot.js und src/traum/state.js.
 * - `editor`: der rohe Editor (Bericht, `updated`); der Agent bekommt nur den Wächter darum.
 * - `mcp(opts)` → MCP-Handler (createVaultMcpHandler); die Sperren für den Agenten setzt dieser Lauf in `opts`.
 * - `search(query, opts)` → `[{ path, title, score }]`; `log(entry)` hängt an `wiki/log.md` an.
 * - `lint(vaultPath)`, `mycel(args)`, `scan(paths)` (Pfade mit Secret-Treffer): mycel.py (src/traum/mycel.js), in Tests Fakes.
 * - `agentLock`: dieselbe Sperre wie beim Einpflanzen.
 * - `settings.get().traum`: `quota`, `maxPages`, `conflicts`, `tasks`, `maxTasks`, bei jedem Lauf frisch gelesen.
 * - `zunder()` → Zunder-Client (src/capture/zunder.js) oder null; nur Laterne schreibt dort, nie der Agent.
 */
export function createTraum({
  vaultPath, dataDir, index, search, editor, claude, mcp, settings, log = () => {}, snapshots, state,
  lint = lintConflictsAndDrafts, mycel = (args) => runMycel(args, { vaultPath }), scan = (paths) => runMycelScan(paths, { vaultPath }),
  agentLock = createAgentLock(), zunder = () => null,
  now = () => new Date(), logger = console,
}) {
  const vaultReal = realpathSync(vaultPath);
  const markerFile = join(dataDir, 'laeuft.json');
  const worklogFile = (runId) => join(dataDir, 'worklog', `${runId}.json`);
  // Was der Lauf festgeschrieben hat (Einträge mit Hash, erledigte Offen-Punkte): Rückgängig setzt es zurück.
  const runStateFile = (runId) => join(dataDir, 'runs-state', `${runId}.json`);
  const live = new Map();
  let current = null;
  let currentId = null;

  const writeJson = (file, data) => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file);
  };

  function loadRules() {
    let text;
    try {
      text = readFileSync(join(vaultPath, POLICY_PATH), 'utf8');
    } catch {
      throw new Error(`Traum-Policy ${POLICY_PATH} fehlt oder ist nicht lesbar – Lauf abgebrochen`);
    }
    return parsePolicy(text);
  }

  /** Lauf-ID JJJJ-MM-TT-HHMM in der Zeitzone; belegt (gleiche Minute) → nächste Minute. */
  function freeRunId(t, tz) {
    const p = zonedParts(t, tz);
    const taken = new Set(snapshots.list().map((r) => r.runId));
    let hhmm = p.hour * 100 + p.minute;
    let id;
    do id = `${localDate(t, tz)}-${String(hhmm++).padStart(4, '0')}`;
    while (taken.has(id) || existsSync(worklogFile(id)));
    return id;
  }

  // Pfad zählt mit: auch ein Dateiname kann einen Deny-Begriff tragen. null = Datei fehlt.
  const fileText = (p) => {
    const abs = join(vaultPath, p);
    return existsSync(abs) ? `${p}\n${readFileSync(abs, 'utf8')}` : null;
  };

  /**
   * Datenschutz-Scan: zurück auf den Vorher-Stand nur, wenn ein Deny-Begriff jetzt öfter
   * vorkommt als vorher (`baseline[p]`, Zählung je Begriff; fehlt sie, gilt 0).
   * So lösen Begriffe, die schon vor dem Lauf auf der Seite standen, nichts aus.
   */
  function denyScan(rules, runId, paths, baseline, steps) {
    const reset = [];
    const errors = [];
    for (const p of paths) {
      try {
        const text = fileText(p);
        if (text === null) continue;
        const after = termCounts(text, rules);
        const before = baseline?.[p] ?? {};
        if (!rules.terms.some((t) => after[t] > (before[t] ?? 0))) continue;
        snapshots.revertFile(runId, p);
        reset.push(p);
        logStep(steps, `Datenschutz-Treffer, zurückgesetzt: ${p}`, now());
      } catch (err) {
        errors.push(`Zurücksetzen von ${p} fehlgeschlagen: ${err.message}`);
      }
    }
    return { reset, errors };
  }

  /**
   * Secret-Scan (`mycel.py scan`) nach dem Deny-Scan: Treffer-Dateien zurück auf den Vorher-Stand.
   * Läuft der Scan nicht, nur eine Warnung (`stats.secretScanFailed`); die harte Grenze bleibt der Deny-Scan.
   * Der Treffertext kommt nie hierher, nur der Pfad.
   */
  async function secretScan(runId, paths, steps, stats) {
    const reset = [];
    const errors = [];
    let hits;
    try {
      hits = new Set(await scan(paths));
    } catch (err) {
      stats.secretScanFailed = true;
      logger.warn?.(`Traum: Secret-Scan nicht gelaufen: ${oneLine(err.message, 200)}`);
      logStep(steps, `Secret-Scan nicht gelaufen, die Seiten sind nur auf Deny-Begriffe geprüft: ${oneLine(err.message, 200)}`, now());
      return { reset, errors };
    }
    for (const p of paths) {
      if (!hits.has(p)) continue;
      try {
        snapshots.revertFile(runId, p);
        reset.push(p);
        logStep(steps, `Secret-Treffer, zurückgesetzt: ${p}`, now());
      } catch (err) {
        errors.push(`Zurücksetzen von ${p} fehlgeschlagen: ${err.message}`);
      }
    }
    return { reset, errors };
  }

  /** Neuer Bericht unter `_System/traeume/`; ein vorhandener wird nie überschrieben (dann `-2`, `-3` …). */
  function writeReport(day, content) {
    for (let n = 1; n <= 100; n += 1) {
      const name = n === 1 ? day : `${day}-${n}`;
      if (existsSync(join(vaultPath, DIR, `${name}.md`))) continue;
      try {
        return editor.create({ folder: DIR, name, content }).path;
      } catch (err) {
        if (!/gibt es schon/.test(err.message)) throw err;
      }
    }
    throw new Error(`Kein freier Name für den Traum-Bericht vom ${day}`);
  }

  /** Altbestand: neue Punkte nur hinten anhängen, nie die Datei neu schreiben (Ruben hakt dort ab). */
  function appendLegacy(items) {
    const rel = `${DIR}/${LEGACY}.md`;
    const abs = join(vaultPath, rel);
    if (!existsSync(abs)) {
      editor.create({ folder: DIR, name: LEGACY, content: renderLegacy(items, '') });
      return items.length;
    }
    if (!realpathSync(dirname(abs)).startsWith(vaultReal + sep)) throw new Error(`${rel} zeigt aus dem Vault heraus`);
    let fd;
    try {
      fd = openSync(abs, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW);
    } catch (err) {
      if (err.code === 'ELOOP') throw new Error(`${rel} ist ein Symlink; dorthin schreibt der Traum nicht`);
      throw err;
    }
    let added = '';
    try {
      const existing = readFileSync(fd, 'utf8');
      added = renderLegacy(items, existing).slice(existing.length);
      if (added) writeSync(fd, added);
    } finally {
      closeSync(fd);
    }
    try {
      index.refresh?.(rel);
    } catch {
      /* der nächste Indexlauf holt es nach */
    }
    return (added.match(/^- \[ \] /gm) ?? []).length;
  }

  async function callAgent({ pkg, guarded, steps, tasks }) {
    const token = randomBytes(32).toString('base64url');
    const principal = { subject: 'cockpit-traum', scopes: ['vault:read', 'vault:edit'], expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    // Die Sperren stehen hier, nicht beim Aufrufer: kein Journal, keine vertraulichen Ordner, keine Dokumente, kein Capture.
    const handler = mcp({
      editor: guarded, verifyToken: (t) => (t === token ? principal : null),
      allowCreate: true, allowSensitive: false, denyPaths: [SYSTEM_DIR], journal: null, documents: null, capture: null, graph: null,
    });
    const server = await startLoopback(handler, token, logger);
    try {
      // Der Abschnitt zu Zunder-Aufgaben steht nur im Paket, wenn sie erlaubt sind.
      const input = tasks ? renderPackage(pkg).replace(/\n<\/traum>$/, () => `\n${renderTaskSection(tasks).join('\n').trimStart()}\n</traum>`) : renderPackage(pkg);
      return await claude.agent({
        system: SYSTEM, prompt: PROMPT, input, schema: tasks ? SCHEMA_TASKS : SCHEMA,
        mcp: { name: 'vault', url: server.url, token }, tools: [...READ_TOOLS, ...EDIT_TOOLS],
        onTool: (name, args) => logTool(steps, name, args, now()),
      });
    } finally {
      await server.close();
    }
  }

  /** Agent-Ergebnis gegen Paket und tatsächlich geänderte Dateien filtern; Freitext mit Deny-Begriff fällt weg. */
  function digest(out, pkg, kept, steps, rules) {
    const byId = new Map(pkg.entries.map((e) => [e.id, e]));
    const unknown = [];
    const known = (id) => byId.has(id) || (unknown.push(id), false);
    const processed = [...new Set(list(out?.verarbeitet).map(String))].filter(known);
    const rejected = list(out?.verworfen).filter((v) => known(String(v?.id)));
    if (unknown.length) logStep(steps, `Unbekannte Eintrags-IDs ignoriert: ${unknown.join(', ')}`, now());
    const allIdeas = list(out?.ideen).filter((i) => IDEA.test(String(i?.path)) && kept.has(i.path));
    const ideen = allIdeas.slice(0, MAX_IDEAS);
    const aenderungen = list(out?.aenderungen).filter((c) => kept.has(c?.path) && ARTEN.includes(c?.art));
    // Was geändert, aber nicht (oder über der Höchstzahl) genannt wurde, steht trotzdem im Bericht.
    const named = new Set([...aenderungen, ...ideen].map((c) => c.path));
    const over = new Set(allIdeas.slice(MAX_IDEAS).map((i) => i.path));
    for (const p of kept) {
      if (!named.has(p)) aenderungen.push({ path: p, art: 'geändert', grund: over.has(p) ? `Idee über der Höchstzahl von ${MAX_IDEAS} je Nacht` : 'vom Agenten nicht genannt' });
    }
    // Offene Punkte nur aus dem Paket; `durch` ist Agenten-Text: eine Zeile, gekürzt, maskiert.
    const offered = new Set([...pkg.openActive, ...pkg.openDue, ...pkg.legacyOpen].map((o) => o.id));
    const resolvable = [];
    const seen = new Set();
    for (const o of list(out?.offen_erledigt)) {
      const id = String(o?.id);
      if (seen.has(id)) continue; // doppelte IDs zählen und lösen nur einmal
      seen.add(id);
      if (!offered.has(id)) logStep(steps, `Unbekannter offener Punkt (nicht im Paket) ignoriert: ${mask(id, rules, 120)}`, now());
      else if (typeof o.durch !== 'string') logStep(steps, `Offener Punkt ${id} ohne Text unter „durch“ ignoriert`, now());
      else resolvable.push({ id, durch: mask(o.durch, rules, 200) });
    }
    const scrub = (items) => items.map((x) => ({ ...x, grund: mask(x.grund, rules) }));
    return {
      done: [...processed, ...rejected.map((v) => String(v.id))].map((id) => byId.get(id)),
      resolvable,
      result: { zusammenfassung: mask(out?.zusammenfassung, rules), aenderungen: scrub(aenderungen), verworfen: scrub(rejected), offen_erledigt: [], ideen: scrub(ideen) },
    };
  }

  /** Bericht für einen abgebrochenen Lauf: geänderte Dateien ohne Bewertung. */
  const abortedResult = (paths) => (paths.length
    ? { aenderungen: paths.map((path) => ({ path, art: 'abgebrochen', grund: 'vor dem Abbruch geändert' })) }
    : null);

  async function runOnce() {
    const t = now();
    const s = settings.get();
    const cfg = s.traum ?? {};
    const day = localDate(t, s.tz);
    const runId = freeRunId(t, s.tz);
    currentId = runId;
    const steps = [];
    live.set(runId, steps);
    const marker = { runId, day, startedAt: t.toISOString(), touched: [], baseline: {} };
    const stats = { zurueckgesetzt: [], openDue: [] };
    let pkg = null;
    let guarded = null;
    let report = null;
    let failed = null;
    let result = null;
    let openDue = [];
    let sealed = false;
    let rules = null;
    let waiting = 0;
    let keepMarker = false;
    // Zunder-Aufgaben: nur mit Schalter und eingerichtetem Zunder.
    const taskClient = cfg.tasks === true ? zunder() : null;
    const maxTasks = cfg.maxTasks ?? DEFAULT_MAX_TASKS;
    let tasks = null;
    let proposals = null;
    let einordnung = null;
    try {
      logStep(steps, `Traum ${runId} startet`, now());
      // Zuerst die Regeln: ohne sie kann nur loadRules geworfen haben (eigene Meldung ohne Rohtext).
      rules = loadRules();
      writeJson(markerFile, marker);
      pkg = await collectInput({
        vaultPath, index, search, state, rules, today: day, quota: cfg.quota ?? 40, includeConflicts: cfg.conflicts === true,
        classify: Boolean(taskClient),
        lint: async (vp) => {
          // Ohne Zugang arbeitet kein Agent: mycel.py lint (bis 120 s) wäre umsonst.
          if (!claude.available?.()) return { conflicts: [], drafts: [] };
          let r;
          try {
            r = await lint(vp);
          } catch (err) {
            const msg = maskError(err.message, rules);
            logger.warn?.(`Traum: ${msg}`);
            logStep(steps, `mycel.py lint fehlgeschlagen, heute ohne Entwürfe und Widersprüche: ${msg}`, now());
            return { conflicts: [], drafts: [] };
          }
          // Nur Paare: Blockbefunde ohne Gegenseite kann der Agent nicht entscheiden.
          return { ...r, conflicts: list(r?.conflicts).filter((c) => c.other != null), drafts: list(r?.drafts) };
        },
      });
      Object.assign(stats, pkg.stats, { drafts: pkg.drafts.length });
      openDue = pkg.openDue;
      const quiet = !pkg.entries.length && !pkg.drafts.length && !pkg.conflicts.length && !pkg.ideas.length
        && !pkg.toClassify.length && !pkg.nachlauf.length;
      let done = [];
      let resolvable = [];
      if (quiet) {
        logStep(steps, 'Ruhige Nacht: nichts für den Agenten', now());
      } else if (!claude.available?.()) {
        // Ohne Token kein Lauf (kein begin, kein Versiegeln); das Material bleibt für die nächste Nacht liegen.
        waiting = pkg.entries.length + pkg.drafts.length + pkg.conflicts.length + pkg.ideas.length + pkg.toClassify.length + pkg.nachlauf.length;
        logStep(steps, noAccess(waiting), now());
      } else {
        snapshots.begin(runId);
        // Vor der ersten Änderung je Datei: Deny-Zählung des Vorher-Stands (auch in der Markierung, für den Neustart).
        const recording = {
          ...snapshots,
          before(id, p) {
            if (!Object.hasOwn(marker.baseline, p)) {
              const text = fileText(p);
              marker.baseline[p] = text === null ? {} : termCounts(text, rules);
              writeJson(markerFile, marker);
            }
            return snapshots.before(id, p);
          },
        };
        guarded = guardTraumEditor(editor, {
          index, vaultPath, runId, today: day, snapshots: recording, maxPages: cfg.maxPages ?? 30,
          onWrite: (p) => {
            if (!marker.touched.includes(p)) marker.touched.push(p);
            writeJson(markerFile, marker);
          },
        });
        let out = null;
        if (taskClient) {
          let places = [];
          try {
            places = zunderPlaces(await taskClient.listStructure(), rules);
          } catch (err) {
            logStep(steps, `Zunder-Orte nicht abrufbar, neue Aufgaben gehen in die Inbox: ${maskError(err.message, rules)}`, now());
          }
          tasks = { max: maxTasks, places };
          // Echter Stand vor dem Einordnen (VCP-173): passende Zunder-Aufgaben je Punkt ins Paket.
          const points = [...pkg.toClassify, ...pkg.nachlauf];
          if (points.length) {
            const c = await findCandidates({ zunder: taskClient, points, rules });
            pkg.candidates = c.candidates;
            if (c.error) logStep(steps, `Zunder-Suche abgebrochen, ohne weitere Kandidaten: ${maskError(c.error, rules)}`, now());
          }
        }
        // Von Agent bis Versiegeln unter der Sperre: kein Einpflanzen schreibt dazwischen in die Seiten dieses Laufs.
        await agentLock.run(async () => {
          let agentError = null;
          try {
            out = await callAgent({ pkg, guarded, steps, tasks });
          } catch (err) {
            agentError = err;
          }
          // Sicherheitsschritte auch nach einem Abbruch: Scan, updated, Versiegeln.
          // Scheitert einer davon, bleibt der Lauf unversiegelt (nie später nachholen).
          const { reset, errors } = denyScan(rules, runId, [...guarded.touched], marker.baseline, steps);
          stats.zurueckgesetzt = reset;
          // Zurücksetzen gescheitert: Markierung bleibt, der nächste Start (recover) versucht es erneut.
          if (errors.length) keepMarker = true;
          if (errors.length) {
            stats.secretScanFailed = true; // der Secret-Scan läuft nach einem Abbruch hier nicht mehr
            throw new Error([agentError?.message, ...errors].filter(Boolean).join('; '));
          }
          const secret = await secretScan(runId, [...guarded.touched].filter((p) => !reset.includes(p)), steps, stats);
          stats.zurueckgesetzt = [...reset, ...secret.reset];
          stats.secretZurueckgesetzt = secret.reset;
          if (secret.errors.length) keepMarker = true;
          if (secret.errors.length) throw new Error([agentError?.message, ...secret.errors].filter(Boolean).join('; '));
          for (const p of guarded.touched) {
            if (stats.zurueckgesetzt.includes(p) || !p.startsWith('wiki/')) continue; // Ideen bekommen kein Frontmatter
            try {
              editor.setFrontmatter({ path: p, set: { updated: day } });
            } catch (err) {
              logger.warn?.(`Traum: updated in ${p} nicht gesetzt: ${err.message}`);
              logStep(steps, `updated in ${p} nicht gesetzt: ${err.message}`, now());
            }
          }
          try {
            snapshots.seal(runId);
            sealed = true;
          } catch (err) {
            throw new Error([agentError?.message, `Versiegeln fehlgeschlagen: ${err.message}`].filter(Boolean).join('; '));
          }
          if (agentError) throw agentError;
        });
        const kept = new Set([...guarded.touched].filter((p) => !stats.zurueckgesetzt.includes(p)));
        ({ done, result, resolvable } = digest(out, pkg, kept, steps, rules));
        if (tasks) {
          proposals = list(out?.aufgaben);
          einordnung = list(out?.einordnung);
        }
      }

      // Festschreiben, erst nach dem Versiegeln. Zuerst festhalten, was Rückgängig zurücksetzen soll:
      // scheitert das, bleibt der Wasserstand stehen und die Einträge kommen wieder.
      if (done.length || resolvable.length) {
        writeJson(runStateFile(runId), { entries: done.map(({ id, hash }) => ({ id, hash })), open: resolvable.map((o) => o.id) });
      }
      for (const o of resolvable) {
        if (state.resolveOpen(o.id, o.durch)) result.offen_erledigt.push(o);
        else logStep(steps, `Unbekannter offener Punkt ignoriert: ${o.id}`, now());
      }
      const resolved = new Set((result?.offen_erledigt ?? []).map((o) => String(o.id)));
      state.markDone([...done, ...pkg.denied]);
      if (waiting) {
        // Ohne Zugang kein Abgleich: Altbestand und fällige Punkte warten auf den Lauf mit Agent.
        openDue = [];
      } else {
        const legacy = pkg.legacyOpen.filter((o) => !resolved.has(o.id));
        stats.legacyAdded = legacy.length ? appendLegacy(legacy.map((o) => openItem(o, rules))) : 0;
        if (pkg.legacyOpen.length) state.markLegacyEmitted(pkg.legacyOpen.map((o) => o.id));
        openDue = openDue.filter((o) => !resolved.has(o.id));
      }
      stats.openDue = openDue;

      // Einordnung und Vorschläge erst nach dem Festschreiben; angelegt wird unten, auch nach einem Abbruch.
      if (tasks && (proposals?.length || einordnung?.length || pkg.toClassify.length || pkg.nachlauf.length)) {
        const note = (text) => logStep(steps, text, now());
        const openPkg = [...pkg.openActive, ...pkg.openDue, ...pkg.legacyOpen, ...pkg.toClassify, ...pkg.nachlauf];
        const openIds = new Set(openPkg.map((o) => o.id));
        const prevs = [];
        const classified = (id, prev) => { if (prev) prevs.push({ id, prev }); };
        const refs = new Set(Object.values(pkg.candidates ?? {}).flat().map((c) => c.ref));
        const d = digestEinordnung({
          raw: einordnung, offered: openIds, refs, note, mask: (text) => mask(text, rules, 200),
        });
        const e = applyEinordnung({ items: d.items.filter((it) => !resolved.has(it.id)), state, classified });
        const offered = new Set([...pkg.entries.map((x) => x.id), ...openIds]);
        const r = admitTasks({
          proposals, offered, places: tasks.places, state, rules, max: maxTasks, runId, now, note,
          openIds, later: new Set(pkg.nachlauf.map((o) => o.id)), classified,
        });
        // Aufgabe gewollt, aber kein Platz oder kein Vorschlag: der Punkt bleibt uneingeordnet und kommt wieder.
        const wanted = d.items.filter((it) => it.art === 'aufgabe' && !it.ref && state.openItem(it.id)?.status === 'offen' && !state.openItem(it.id)?.einordnung).length;
        if (prevs.length) {
          try {
            const file = runStateFile(runId);
            const rec = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { entries: [], open: [] };
            writeJson(file, { ...rec, einordnung: prevs });
          } catch (err) {
            logger.warn?.(`Traum: Einordnung von ${runId} nicht für Rückgängig festgehalten: ${err.message}`);
            logStep(steps, `Einordnung nicht für Rückgängig festgehalten: ${maskError(err.message, rules)}`, now());
          }
        }
        stats.tasksDenied = r.denied;
        stats.einordnung = { ...e, uebernommen: r.points.length + d.items.filter((it) => it.ref).length, wartet: wanted, overCap: r.overCap, max: maxTasks };
        logStep(steps, `Zunder-Aufgaben: ${r.admitted} zugelassen, ${r.denied} wegen Datenschutz verworfen, ${r.ignored} ignoriert`, now());
        logStep(steps, `Offene Punkte eingeordnet: ${stats.einordnung.uebernommen} übernommen, ${e.laeuft} laufen, ${e.erledigt} erledigt, ${e.hinfaellig} hinfällig, ${e.unklar} unklar, ${wanted} warten auf eine Aufgabe${d.ignored ? `, ${d.ignored} ignoriert` : ''}`, now());
        // Fällige, die jetzt eingeordnet sind, stehen nicht mehr unter „Seit über 14 Tagen offen“.
        openDue = openDue.filter((o) => { const cur = state.openItem(o.id); return cur?.status === 'offen' && !cur.einordnung; });
        stats.openDue = openDue;
      }
      if (tasks) stats.unclear = state.openItems().filter((o) => o.status === 'offen' && o.einordnung === 'unklar').sort((a, b) => a.day.localeCompare(b.day));

      if (result) {
        const pages = result.aenderungen.length + result.ideen.length;
        try {
          log([
            `## [${day}] traum (cockpit) | ${oneLine(result.zusammenfassung, 200) || 'ohne Zusammenfassung'}`,
            `- Lauf: ${runId}`,
            `- Seiten: ${pages} geändert${resetNote(stats)}`,
            `- Einträge: ${done.length} entschieden, ${pkg.denied.length} per Policy verworfen, Rückstau ${pkg.stats.pendingBacklog}`,
          ].join('\n'));
        } catch (err) {
          logger.warn?.(`Traum: Log nicht geschrieben: ${err.message}`);
          logStep(steps, `Log nicht geschrieben: ${err.message}`, now());
        }
        try {
          await mycel(['index', vaultPath, '--write']);
        } catch (err) {
          logger.warn?.(`Traum: ${err.message}`);
          logStep(steps, err.message, now());
        }
      }
    } catch (err) {
      // Die Meldung kann Text des Agenten oder rohe Pfade tragen: maskiert wie der Freitext.
      failed = maskError(err.message, rules);
      logger.warn?.(`Traum ${runId}: ${failed}`);
      logStep(steps, `Abgebrochen: ${failed}`, now());
      // Policy-Treffer sind entschieden; Agent-Ergebnisse zählen beim Abbruch nicht.
      try {
        if (pkg) state.markDone(pkg.denied);
      } catch (e) {
        logger.warn?.(`Traum: Wasserstand nicht gespeichert: ${e.message}`);
      }
      stats.openDue = [];
      result ??= abortedResult(guarded ? [...guarded.touched].filter((p) => !stats.zurueckgesetzt.includes(p)) : []);
    }

    // Wartende Zunder-Aufgaben anlegen (auch aus früheren Nächten). Zunder weg: der Traum läuft durch, der Bericht nennt es.
    if (taskClient && state.pendingTasks().length) {
      try {
        const f = await flushTasks({ zunder: taskClient, state, now });
        stats.tasks = { created: f.created, waiting: f.waiting, error: f.error && maskError(f.error, rules) };
        for (const c of f.created) logStep(steps, `In Zunder angelegt: ${c.ref ?? c.url}`, now());
        if (f.error) logStep(steps, `Zunder nicht erreichbar, ${f.waiting} Aufgaben warten auf die nächste Nacht: ${stats.tasks.error}`, now());
      } catch (err) {
        logger.warn?.(`Traum: Zunder-Aufgaben nicht angelegt: ${err.message}`);
      }
    }

    try {
      const shown = result ?? (waiting ? { zusammenfassung: noAccess(waiting) } : null);
      report = writeReport(day, renderMasked({ runId, day, result: shown, stats, failed, undo: sealed }, rules));
      logStep(steps, `Bericht ${report}`, now());
      if (!failed) {
        for (const o of openDue) state.reportedOpen(o.id);
        // Ohne Zugang wartet Material; lastRun vorzuschieben ließe Ideen (Änderungen seit lastRun) verfallen.
        if (!waiting) state.setLastRun(t.toISOString());
      }
    } catch (err) {
      logger.error?.(`Traum ${runId}: Bericht nicht geschrieben: ${err.message}`);
      failed ??= `Bericht nicht geschrieben: ${maskError(err.message, rules)}`;
    }
    // Markierung zuerst und für sich: ein Worklog-Fehler darf keine Markierung eines fertigen Laufs liegen lassen.
    if (!keepMarker) {
      try {
        rmSync(markerFile, { force: true });
      } catch (err) {
        logger.warn?.(`Traum: Markierung nicht entfernt: ${err.message}`);
      }
    }
    try {
      writeJson(worklogFile(runId), steps);
      live.delete(runId);
    } catch (err) {
      logger.warn?.(`Traum: Worklog nicht gespeichert: ${err.message}`);
    }
    return { ok: true, runId, report, failed };
  }

  /**
   * Nach einem Neustart mitten im Lauf: Datenschutz-Scan nachholen, Abbruch berichten, nie versiegeln.
   * Fail-closed: ohne lesbare Policy wird jede Datei des Laufs zurückgesetzt. Scheitert ein
   * Zurücksetzen, bleibt die Markierung liegen und der nächste Start versucht es erneut.
   */
  function recover() {
    let m;
    try {
      m = JSON.parse(readFileSync(markerFile, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return;
      m = { runId: 'unbekannt', day: localDate(now(), settings.get().tz), touched: [] };
    }
    const steps = [];
    const stats = { zurueckgesetzt: [] };
    const reasons = ['Lauf durch Neustart abgebrochen'];
    // Auch Dateien mit Vorher-Zählung, aber ohne touched-Eintrag (Abbruch zwischen before und Schreiben).
    const paths = [...new Set([...Object.keys(m.baseline ?? {}), ...list(m.touched)])];
    const listed = snapshots.list().find((r) => r.runId === m.runId);
    const sealed = listed?.sealedAt;
    // Lauf (Vorher-Stände) verworfen, z. B. durch purge: nichts mehr prüfbar, die Markierung darf nicht ewig blockieren.
    let gone = paths.length > 0 && !listed;
    const missing = (msg) => /nicht gefunden/.test(msg);
    let rules = null;
    let retry = false;
    if (paths.length) {
      try {
        rules = loadRules();
      } catch {
        /* unten fail-closed */
      }
    }
    if (!sealed && paths.length && !gone) {
      if (rules) {
        const { reset, errors } = denyScan(rules, m.runId, paths, m.baseline, steps);
        stats.zurueckgesetzt = reset;
        gone = errors.some(missing);
        const real = gone ? errors.filter((e) => !missing(e)) : errors;
        stats.secretScanFailed = true; // recover führt keinen Secret-Scan aus
        reasons.push(...real.map((e) => mask(e, rules, 500)));
        retry = real.length > 0;
      } else {
        reasons.push('Traum-Policy nicht lesbar: alle Dateien des Laufs werden zurückgesetzt');
        for (const p of paths) {
          try {
            if (snapshots.revertFile(m.runId, p) !== 'unchanged') stats.zurueckgesetzt.push(p);
          } catch (err) {
            if (missing(err.message)) gone = true;
            else retry = true;
          }
        }
      }
      if (retry) reasons.push('Nicht alles zurückgesetzt – der nächste Start versucht es erneut');
    }
    const kept = paths.filter((p) => !stats.zurueckgesetzt.includes(p));
    if (gone) reasons.push(`Vorher-Stände von Lauf ${m.runId} nicht mehr vorhanden – ${kept.length} Dateien nicht prüfbar`);
    const content = renderMasked({ runId: m.runId, day: m.day, result: abortedResult(kept), stats, failed: reasons.join('; '), undo: false }, rules);
    // Höchstens ein Bericht je Markierung: Wiederholungen überschreiben den eigenen Wiederherstellungs-Bericht.
    let rel = m.reportPath;
    if (typeof rel === 'string' && rel.startsWith(`${DIR}/`) && !rel.includes('..') && existsSync(join(vaultPath, rel))) {
      writeFileSync(join(vaultPath, rel), content);
      try {
        index.refresh?.(rel);
      } catch {
        /* der nächste Indexlauf holt es nach */
      }
    } else {
      rel = writeReport(m.day, content);
    }
    logger.warn?.(`Traum ${m.runId}: ${reasons.join('; ')}`);
    if (retry) {
      if (rel !== m.reportPath) writeJson(markerFile, { ...m, reportPath: rel });
    } else {
      rmSync(markerFile, { force: true });
    }
  }

  const safeRecover = () => {
    try {
      recover();
    } catch (err) {
      logger.error?.(`Traum: Wiederherstellung nach Neustart fehlgeschlagen: ${err.message}`);
    }
  };
  safeRecover();

  function runNow() {
    if (current) return Promise.resolve({ ok: false, reason: 'Traum läuft schon' });
    // Liegt die Markierung noch (Zurücksetzen gescheitert), erst erneut versuchen; ein neuer Lauf würde sie überschreiben.
    if (existsSync(markerFile)) {
      safeRecover();
      if (existsSync(markerFile)) {
        const reason = BLOCKED;
        logger.warn?.(`Traum: ${reason}`);
        return Promise.resolve({ ok: false, reason });
      }
    }
    current = runOnce()
      .catch((err) => {
        logger.error?.(`Traum: ${err.message}`);
        return { ok: false, reason: err.message };
      })
      .finally(() => {
        current = null;
        currentId = null;
      });
    return current;
  }

  /** `{ since, reason }`, solange eine Markierung neue Läufe sperrt (nicht während eines Laufs), sonst null. */
  function blocked() {
    if (current || !existsSync(markerFile)) return null;
    let since = null;
    try {
      since = JSON.parse(readFileSync(markerFile, 'utf8')).startedAt ?? null;
    } catch {
      /* kaputte Markierung: Zeitstempel der Datei */
    }
    try {
      since ??= statSync(markerFile).mtime.toISOString();
    } catch {
      /* Markierung inzwischen weg */
    }
    return { since, reason: BLOCKED };
  }

  function worklog(runId) {
    if (!RUN_ID.test(String(runId))) return null;
    if (live.has(runId)) return live.get(runId);
    try {
      return JSON.parse(readFileSync(worklogFile(runId), 'utf8'));
    } catch {
      return null;
    }
  }

  /** Fremdtext für die Seite (z. B. Fehlergrund beim Rückgängig): Deny-Treffer oder fehlende Policy → ausgeblendet. */
  function maskText(text) {
    try {
      return mask(text, loadRules(), 500);
    } catch {
      return '(ausgeblendet)';
    }
  }

  /**
   * Wasserstände des Laufs zurück: Einträge, deren Hash noch der des Laufs ist, und von ihm erledigte
   * Offen-Punkte. Danach ist die Aufzeichnung weg, ein zweites Rückgängig setzt nichts mehr zurück.
   * Liefert die Zahl der wieder offenen Einträge, null wenn die Aufzeichnung nicht lesbar ist.
   */
  function reopenRun(runId) {
    const file = runStateFile(runId);
    let rec;
    try {
      rec = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return 0;
      logger.warn?.(`Traum: Wasserstände von ${runId} nicht lesbar: ${err.message}`);
      return null;
    }
    const ids = list(rec.entries).filter((e) => e && state.done(e.id) === e.hash).map((e) => e.id);
    state.unmarkDone(ids);
    state.reopenOpen(list(rec.open));
    state.restoreOpen(list(rec.einordnung));
    rmSync(file, { force: true });
    return ids.length;
  }

  /** Ergebnis des Rückgängig als ein Worklog-Schritt des Laufs; die Flash-Meldung der Seite nennt nur wenige Dateien. */
  function noteUndo(runId, r) {
    if (!RUN_ID.test(String(runId))) return;
    const steps = worklog(runId) ?? [];
    const skipped = r.skipped.map((s) => `${maskName(s.path)} (${maskText(s.reason)})`);
    const reopened = r.reopened === null ? 'Wasserstände nicht lesbar, Einträge bleiben erledigt' : `${r.reopened} Einträge wieder offen`;
    const t = r.tasks;
    const tasks = t && (t.dropped || t.forgotten || t.kept.length)
      ? `; Zunder: ${t.dropped} Aufgaben verworfen, ${t.forgotten} nicht mehr nötig, ${t.kept.length} behalten${t.kept.length ? ` (${t.kept.map((k) => `${k.ref ?? 'ohne Kennung'}: ${maskText(k.reason)}`).join('; ')})` : ''}`
      : '';
    const text = `Rückgängig: ${r.restored.length} wiederhergestellt, ${r.removed.length} entfernt, ${r.skipped.length} übersprungen${skipped.length ? `: ${skipped.join('; ')}` : ''}; ${reopened}${tasks}`;
    steps.push({ at: now().toISOString(), kind: 'schritt', items: [], text });
    try {
      writeJson(worklogFile(runId), steps);
    } catch (err) {
      logger.warn?.(`Traum: Worklog von ${runId} nicht geschrieben: ${err.message}`);
    }
  }

  /** Dateiname für die Seite: Deny-Treffer oder fehlende Policy → ausgeblendet. */
  function maskName(path) {
    try {
      return hideName(path, loadRules());
    } catch {
      return hideName(path, null);
    }
  }

  /** Sperre lösen: nur die Markierung; die Vorher-Stände bleiben. */
  function clearMarker() {
    if (!existsSync(markerFile)) return { cleared: false };
    let runId = null;
    try {
      runId = JSON.parse(readFileSync(markerFile, 'utf8')).runId;
    } catch {
      /* kaputte Markierung: trotzdem lösen */
    }
    rmSync(markerFile, { force: true });
    logger.warn?.(`Traum: Sperre von Hand gelöst${runId ? ` (Lauf ${runId})` : ''}`);
    if (RUN_ID.test(String(runId))) {
      try {
        const steps = JSON.parse(readFileSync(worklogFile(runId), 'utf8'));
        logStep(steps, 'Sperre von Hand gelöst; Vorher-Stände bleiben', now());
        writeJson(worklogFile(runId), steps);
      } catch {
        /* ohne Worklog bleibt die Logzeile oben */
      }
    }
    return { cleared: true, runId };
  }

  return {
    /** Von der nächtlichen Uhr; lehnt nie ab (Fehler landen im Bericht oder im Log). */
    nightly: () => runNow(),
    runNow,
    status: () => ({ running: Boolean(current), current: currentId, lastRun: state.lastRun(), runs: snapshots.list(), blocked: blocked() }),
    /** Unter der Agenten-Sperre: kein Einpflanzen schreibt dazwischen. Danach `mycel.py index` (Fehler nur im Log). */
    async undo(runId) {
      const busy = () => {
        if (current) throw new Error('Der Traum läuft gerade; Rückgängig bitte danach');
      };
      busy();
      return agentLock.run(async () => {
        busy(); // ein Lauf kann gestartet sein, während Rückgängig auf die Sperre wartete
        const result = snapshots.restore(runId);
        // Wie restoredAt: nach einem fehlgeschlagenen Restore nichts wieder öffnen, die Aufzeichnung bleibt für den nächsten Versuch.
        const restoreFailed = result.skipped.some((x) => x.reason.startsWith('Fehler: '));
        result.reopened = restoreFailed ? 0 : reopenRun(runId);
        // Zunder-Aufgaben des Laufs auf dropped, sofern unverändert; nach einem fehlgeschlagenen Restore wie oben nichts.
        result.tasks = { dropped: 0, forgotten: 0, kept: [] };
        if (!restoreFailed) {
          try {
            result.tasks = await undoRunTasks({ zunder: zunder(), state, runId });
          } catch (err) {
            logger.warn?.(`Traum: Zunder-Aufgaben von ${runId} nicht zurückgenommen: ${err.message}`);
          }
        }
        noteUndo(runId, result);
        if (result.restored.length || result.removed.length) {
          try {
            await mycel(['index', vaultPath, '--write']);
          } catch (err) {
            logger.warn?.(`Traum: Index nach Rückgängig nicht neu geschrieben: ${err.message}`);
          }
        }
        return result;
      });
    },
    /**
     * Sperre lösen (Controller-Ruling R30): löscht nur die Markierung, die Vorher-Stände bleiben,
     * Rückgängig geht weiter. Nie während eines Laufs.
     */
    async clearBlock() {
      const busy = () => {
        if (current) throw new Error('Der Traum läuft gerade; die Sperre lässt sich danach lösen');
      };
      busy();
      return agentLock.run(() => {
        busy();
        return clearMarker();
      });
    },
    /** Worklog für die Seite: nur Zeit und Text, Deny-Begriffe maskiert; ohne lesbare Policy nie im Klartext. */
    maskedWorklog(runId) {
      const steps = worklog(runId);
      if (!Array.isArray(steps)) return null;
      let rules = null;
      try {
        rules = loadRules();
      } catch {
        /* fail-closed unten */
      }
      return steps.map((e) => ({ at: e.at, text: rules ? mask(e.text, rules, 4000) : '(ausgeblendet: Policy nicht lesbar)' }));
    },
    /** Vorher und jetzt einer Datei des Laufs für die Seite; nach Rückgängig nur `{ restored: true }`. Wirft nie. */
    changeOf(runId, relPath) {
      let f = null;
      try {
        f = snapshots.fileOf(runId, relPath);
      } catch {
        /* wie unbekannt */
      }
      if (!f) return null;
      if (f.restored) return { restored: true };
      const nowHash = f.now === null ? null : createHash('sha256').update(f.now).digest('hex');
      return { before: f.before, now: f.now, created: !f.existed, changedSince: nowHash !== (f.after ?? null), restored: false };
    },
    /** Pfade des Laufs für die Seite; leer bei unbekanntem Lauf. */
    runPaths: (runId) => snapshots.paths(runId),
    maskName,
    maskText,
    worklog,
    SYSTEM,
    SCHEMA,
    SCHEMA_TASKS,
  };
}
