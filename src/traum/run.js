import { randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { localDate, zonedParts } from '../cockpit/week.js';
import { createAgentLock } from '../lesen/agent-lock.js';
import { startLoopback } from '../lesen/einpflanzen.js';
import { logStep, logTool } from '../lesen/worklog.js';
import { parseNote } from '../vault/markdown.js';
import { collectInput, renderPackage } from './collect.js';
import { guardTraumEditor } from './guard.js';
import { lintConflictsAndDrafts, runMycel } from './mycel.js';
import { deniedTerm, parsePolicy } from './policy.js';
import { renderLegacy, renderReport } from './report.js';

/**
 * Der nächtliche Traum-Lauf (VCP-156): Eingang sammeln (src/traum/collect.js),
 * ein `claude -p`-Agent über einen eigenen MCP-Loopback mit dem Wächter-Editor
 * (src/traum/guard.js, Vorher-Stände über src/traum/snapshot.js), danach
 * deterministische Nacharbeit: Datenschutz-Scan mit Rücksetzen je Datei,
 * `updated`, Versiegeln, Wasserstände, Altbestand, Log, `mycel.py index`, Bericht.
 *
 * Bricht der Lauf im Prozess ab (Zeitlimit, CLI-Fehler, Ausnahme), laufen
 * Datenschutz-Scan, `updated` und Versiegeln trotzdem, damit er rückgängig zu
 * machen ist; scheitert einer dieser Schritte, bleibt er unversiegelt. Ein
 * Neustart mitten im Lauf versiegelt nie. In beiden Fällen rückt der Wasserstand
 * nur für die per Policy verworfenen Arbeitseinträge vor, und der Bericht nennt den Abbruch.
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
const READ_TOOLS = ['vault_read', 'vault_search', 'vault_links', 'vault_list', 'vault_similar', 'vault_graph'];
const EDIT_TOOLS = ['vault_edit', 'vault_append', 'vault_set_frontmatter', 'vault_create'];
const HIDDEN = '(ausgeblendet: Datenschutz-Treffer)';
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

// Vergleichsform wie deniedTerm in policy.js: NFC, klein, ß=ss, Leerraum gefaltet.
const fold = (s) => String(s ?? '').normalize('NFC').toLowerCase().replace(/ß/g, 'ss').replace(/\s+/g, ' ');
/** Vorkommen je Deny-Begriff (nicht überlappend). */
const termCounts = (text, rules) => {
  const hay = fold(text);
  return Object.fromEntries(rules.terms.map((t) => [t, hay.split(fold(t)).length - 1]));
};
const list = (v) => (Array.isArray(v) ? v : []);
const oneLine = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * - `snapshots`, `state`: src/traum/snapshot.js und src/traum/state.js.
 * - `editor`: der rohe Editor (Bericht, `updated`); der Agent bekommt nur den Wächter darum.
 * - `mcp(opts)` → MCP-Handler (createVaultMcpHandler); die Sperren für den Agenten setzt dieser Lauf in `opts`.
 * - `search(query, opts)` → `[{ path, title, score }]`; `log(entry)` hängt an `wiki/log.md` an.
 * - `lint(vaultPath)`, `mycel(args)`: mycel.py (src/traum/mycel.js), in Tests Fakes.
 * - `agentLock`: dieselbe Sperre wie beim Einpflanzen.
 * - `settings.get().traum`: `quota`, `maxPages`, `conflicts`, bei jedem Lauf frisch gelesen.
 */
export function createTraum({
  vaultPath, dataDir, index, search, editor, claude, mcp, settings, log = () => {}, snapshots, state,
  lint = lintConflictsAndDrafts, mycel = (args) => runMycel(args, { vaultPath }), agentLock = createAgentLock(),
  now = () => new Date(), logger = console,
}) {
  const vaultReal = realpathSync(vaultPath);
  const markerFile = join(dataDir, 'laeuft.json');
  const worklogFile = (runId) => join(dataDir, 'worklog', `${runId}.json`);
  const live = new Map();
  let current = null;
  let currentId = null;

  // Zurückgesetzte Datei, deren Name selbst einen Deny-Begriff trägt: im Bericht ohne Namen.
  let lastRules = null;
  const hideName = (p) => (lastRules && deniedTerm(p, lastRules) ? 'Name ausgeblendet' : p);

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
    lastRules = parsePolicy(text);
    return lastRules;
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

  async function callAgent({ pkg, guarded, steps }) {
    const token = randomBytes(32).toString('base64url');
    const principal = { subject: 'cockpit-traum', scopes: ['vault:read', 'vault:edit'], expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    // Die Sperren stehen hier, nicht beim Aufrufer: kein Journal, keine vertraulichen Ordner, keine Dokumente, kein Capture.
    const handler = mcp({
      editor: guarded, verifyToken: (t) => (t === token ? principal : null),
      allowCreate: true, allowSensitive: false, denyPaths: [SYSTEM_DIR], journal: null, documents: null, capture: null,
    });
    const server = await startLoopback(handler, token, logger);
    try {
      return await claude.agent({
        system: SYSTEM, prompt: PROMPT, input: renderPackage(pkg), schema: SCHEMA,
        mcp: { name: 'vault', url: server.url, token }, tools: [...READ_TOOLS, ...EDIT_TOOLS],
        onTool: (name, args) => logTool(steps, name, args, now()),
      });
    } finally {
      await server.close();
    }
  }

  /** Agent-Ergebnis gegen Paket und tatsächlich geänderte Dateien filtern; Freitext mit Deny-Begriff fällt weg. */
  function digest(out, pkg, kept, steps, rules) {
    const clean = (text) => (deniedTerm(text, rules) ? HIDDEN : oneLine(text, 600));
    const byId = new Map(pkg.entries.map((e) => [e.id, e]));
    const unknown = [];
    const known = (id) => byId.has(id) || (unknown.push(id), false);
    const processed = [...new Set(list(out?.verarbeitet).map(String))].filter(known);
    const rejected = list(out?.verworfen).filter((v) => known(String(v?.id)));
    if (unknown.length) logStep(steps, `Unbekannte Eintrags-IDs ignoriert: ${unknown.join(', ')}`, now());
    const allIdeas = list(out?.ideen).filter((i) => IDEA.test(String(i?.path)) && kept.has(i.path));
    const ideen = allIdeas.slice(0, MAX_IDEAS);
    const aenderungen = list(out?.aenderungen).filter((c) => kept.has(c?.path));
    // Was geändert, aber nicht (oder über der Höchstzahl) genannt wurde, steht trotzdem im Bericht.
    const named = new Set([...aenderungen, ...ideen].map((c) => c.path));
    const over = new Set(allIdeas.slice(MAX_IDEAS).map((i) => i.path));
    for (const p of kept) {
      if (!named.has(p)) aenderungen.push({ path: p, art: 'geändert', grund: over.has(p) ? `Idee über der Höchstzahl von ${MAX_IDEAS} je Nacht` : 'vom Agenten nicht genannt' });
    }
    const scrub = (items) => items.map((x) => ({ ...x, grund: clean(x.grund) }));
    return {
      done: [...processed, ...rejected.map((v) => String(v.id))].map((id) => byId.get(id)),
      result: { zusammenfassung: clean(out?.zusammenfassung), aenderungen: scrub(aenderungen), verworfen: scrub(rejected), offen_erledigt: [], ideen: scrub(ideen) },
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
    const marker = { runId, day, touched: [], baseline: {} };
    const stats = { zurueckgesetzt: [], openDue: [] };
    let pkg = null;
    let guarded = null;
    let report = null;
    let failed = null;
    let result = null;
    let openDue = [];
    let sealed = false;
    try {
      writeJson(markerFile, marker);
      logStep(steps, `Traum ${runId} startet`, now());
      const rules = loadRules();
      pkg = await collectInput({
        vaultPath, index, search, state, rules, today: day, quota: cfg.quota ?? 40, includeConflicts: cfg.conflicts === true,
        // Nur Paare: Blockbefunde ohne Gegenseite kann der Agent nicht entscheiden.
        lint: async (vp) => {
          const r = await lint(vp);
          return { ...r, conflicts: list(r?.conflicts).filter((c) => c.other != null), drafts: list(r?.drafts) };
        },
      });
      Object.assign(stats, pkg.stats, { drafts: pkg.drafts.length });
      openDue = pkg.openDue;
      const quiet = !pkg.entries.length && !pkg.drafts.length && !pkg.conflicts.length && !pkg.ideas.length;
      let done = [];
      let resolvable = [];
      if (quiet) {
        logStep(steps, 'Ruhige Nacht: nichts für den Agenten', now());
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
          index, vaultPath, runId, snapshots: recording, maxPages: cfg.maxPages ?? 30,
          onWrite: (p) => {
            if (!marker.touched.includes(p)) marker.touched.push(p);
            writeJson(markerFile, marker);
          },
        });
        let out = null;
        // Von Agent bis Versiegeln unter der Sperre: kein Einpflanzen schreibt dazwischen in die Seiten dieses Laufs.
        await agentLock.run(async () => {
          let agentError = null;
          try {
            out = await callAgent({ pkg, guarded, steps });
          } catch (err) {
            agentError = err;
          }
          // Sicherheitsschritte auch nach einem Abbruch: Scan, updated, Versiegeln.
          // Scheitert einer davon, bleibt der Lauf unversiegelt (nie später nachholen).
          const { reset, errors } = denyScan(rules, runId, [...guarded.touched], marker.baseline, steps);
          stats.zurueckgesetzt = reset;
          if (errors.length) throw new Error([agentError?.message, ...errors].filter(Boolean).join('; '));
          for (const p of guarded.touched) {
            if (reset.includes(p) || !p.startsWith('wiki/')) continue; // Ideen bekommen kein Frontmatter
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
        ({ done, result } = digest(out, pkg, kept, steps, rules));
        resolvable = list(out?.offen_erledigt);
      }

      // Festschreiben, erst nach dem Versiegeln.
      for (const o of resolvable) {
        if (state.resolveOpen(String(o?.id), String(o?.durch ?? ''))) result.offen_erledigt.push(o);
        else logStep(steps, `Unbekannter offener Punkt ignoriert: ${oneLine(o?.id, 120)}`, now());
      }
      const resolved = new Set((result?.offen_erledigt ?? []).map((o) => String(o.id)));
      state.markDone([...done, ...pkg.denied]);
      const legacy = pkg.legacyOpen.filter((o) => !resolved.has(o.id));
      stats.legacyAdded = legacy.length ? appendLegacy(legacy) : 0;
      if (pkg.legacyOpen.length) state.markLegacyEmitted(pkg.legacyOpen.map((o) => o.id));
      openDue = openDue.filter((o) => !resolved.has(o.id));
      stats.openDue = openDue;

      if (result) {
        const pages = result.aenderungen.length + result.ideen.length;
        try {
          log([
            `## [${day}] traum (cockpit) | ${oneLine(result.zusammenfassung, 200) || 'ohne Zusammenfassung'}`,
            `- Lauf: ${runId}`,
            `- Seiten: ${pages} geändert${stats.zurueckgesetzt.length ? `, ${stats.zurueckgesetzt.length} wegen Datenschutz zurückgesetzt` : ''}`,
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
      failed = oneLine(err.message, 500) || 'unbekannter Fehler';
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

    try {
      report = writeReport(day, renderReport({ runId, day, result, stats: { ...stats, zurueckgesetzt: stats.zurueckgesetzt.map(hideName) }, failed, undo: sealed }));
      logStep(steps, `Bericht ${report}`, now());
      if (!failed) {
        for (const o of openDue) state.reportedOpen(o.id);
        state.setLastRun(t.toISOString());
      }
    } catch (err) {
      logger.error?.(`Traum ${runId}: Bericht nicht geschrieben: ${err.message}`);
      failed ??= `Bericht nicht geschrieben: ${err.message}`;
    }
    try {
      writeJson(worklogFile(runId), steps);
      live.delete(runId);
      rmSync(markerFile, { force: true });
    } catch (err) {
      logger.warn?.(`Traum: Worklog nicht gespeichert: ${err.message}`);
    }
    return { ok: true, runId, report, failed };
  }

  /** Nach einem Neustart mitten im Lauf: Datenschutz-Scan nachholen, Abbruch berichten, nie versiegeln. */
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
    const sealed = snapshots.list().find((r) => r.runId === m.runId)?.sealedAt;
    if (!sealed && m.touched?.length) {
      try {
        const { reset, errors } = denyScan(loadRules(), m.runId, m.touched, m.baseline, steps);
        stats.zurueckgesetzt = reset;
        reasons.push(...errors);
      } catch (err) {
        reasons.push(`Datenschutz-Prüfung nicht möglich: ${err.message}`);
      }
    }
    const kept = list(m.touched).filter((p) => !stats.zurueckgesetzt.includes(p));
    writeReport(m.day, renderReport({ runId: m.runId, day: m.day, result: abortedResult(kept), stats: { zurueckgesetzt: stats.zurueckgesetzt.map(hideName) }, failed: reasons.join('; '), undo: false }));
    logger.warn?.(`Traum ${m.runId}: ${reasons.join('; ')}`);
    rmSync(markerFile, { force: true });
  }

  try {
    recover();
  } catch (err) {
    logger.error?.(`Traum: Wiederherstellung nach Neustart fehlgeschlagen: ${err.message}`);
  }

  function runNow() {
    if (current) return Promise.resolve({ ok: false, reason: 'Traum läuft schon' });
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

  return {
    /** Von der nächtlichen Uhr; lehnt nie ab (Fehler landen im Bericht oder im Log). */
    nightly: () => runNow(),
    runNow,
    status: () => ({ running: Boolean(current), current: currentId, lastRun: state.lastRun(), runs: snapshots.list() }),
    undo(runId) {
      if (current) throw new Error('Der Traum läuft gerade; Rückgängig bitte danach');
      return snapshots.restore(runId);
    },
    worklog(runId) {
      if (!RUN_ID.test(String(runId))) return null;
      if (live.has(runId)) return live.get(runId);
      try {
        return JSON.parse(readFileSync(worklogFile(runId), 'utf8'));
      } catch {
        return null;
      }
    },
    SYSTEM,
    SCHEMA,
  };
}
