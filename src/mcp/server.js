import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { readNote, MAX_RESULT_CHARS } from './read.js';
import { hybridSearch } from '../semantic/search.js';
import { posix } from 'node:path';
import { moveNote } from './move.js';

const ok = (data) => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  structuredContent: data,
});

const fail = (message) => ({
  content: [{ type: 'text', text: message }],
  isError: true,
});

/** requestInfo.headers ist je nach Aufrufweg ein Headers-Objekt oder ein einfaches Objekt. */
function readHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) ?? '';
  return headers[name] ?? headers[name.toLowerCase()] ?? '';
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const EDITS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const READ_SCOPE_MISSING = 'Für diese Aktion fehlt die Berechtigung "vault:read". Der Connector muss in Claude neu verbunden werden.';
const EDIT_SCOPE_MISSING = 'Für diese Aktion fehlt die Berechtigung "vault:edit". Der Connector muss in Claude neu verbunden werden.';

/** Ein Dienst von /zustand für vault_stats: ohne Anzeigedetails, Teile ebenso. */
const serviceForStats = ({ id, name, state, summary = null, lastOkAt, lastErrorAt, lastError, items }) => ({
  id,
  name,
  state,
  summary,
  lastOkAt,
  lastErrorAt,
  lastError,
  ...(items ? { items: items.map(serviceForStats) } : {}),
});

export function createVaultMcpHandler({
  index,
  capture,
  editor,
  // Session-Journal (src/journal/journal.js); ohne gibt es kein vault_journal.
  journal = null,
  policy,
  sync = null,
  semantic: semanticOrGetter = null,
  graph = null,
  zunderStatus = null,
  // Zustand der Hintergrunddienste (src/health/collect.js), wie auf /zustand.
  health = null,
  verifyToken,
  captureFolder = 'inbox',
  layoutHint = null,
  // false: vertrauliche Ordner bleiben zu, auch wenn ein Aufruf sie verlangt (Agent des Cockpits, src/lesen/einpflanzen.js).
  allowSensitive = true,
  // Dokumente (src/dokumente/service.js); ohne gibt es keine dokument_*-Werkzeuge (etwa beim Agenten des Cockpits).
  documents = null,
  // true: Werkzeug vault_create (Traum-Agent, src/traum/guard.js); der übergebene editor prüft Ordner und Inhalt.
  allowCreate = false,
  // Pfad-Präfixe, die kein Lesewerkzeug zeigt, etwa ['_System/journal/'] für den Traum-Agenten.
  denyPaths = [],
}) {
  const sensitive = (v) => allowSensitive && v === true;
  // Groß/klein egal, `./`, `//` und `..` normalisiert; ein Ordner ohne Schrägstrich am Ende zählt mit.
  const deniedPrefixes = denyPaths.map((d) => d.toLowerCase());
  const isDenied = (p) => {
    if (!deniedPrefixes.length || p == null) return false;
    const norm = `${posix.normalize(String(p).replace(/\\/g, '/')).replace(/^(\.\/|\/)+/, '').replace(/\/+$/, '')}/`.toLowerCase();
    return deniedPrefixes.some((d) => norm.startsWith(d));
  };
  const deniedFail = (p) => fail(`"${p}" ist für diesen Zugang gesperrt.`);
  const allowedRows = (rows) => (deniedPrefixes.length ? rows.filter((r) => !isDenied(r.path)) : rows);
  return createMcpHandler((ctx) => {
    // Index oder Funktion, die den aktuellen liefert (Einstellungen → Embeddings); pro Request neu.
    const semantic = typeof semanticOrGetter === 'function' ? semanticOrGetter() : semanticOrGetter;
    // Die Factory läuft pro Request. Der Principal kommt aus dem Bearer-Token
    // des jeweiligen Requests, nicht aus geteiltem Zustand.
    const auth = readHeader(ctx?.requestInfo?.headers, 'authorization');
    const principal = auth.startsWith('Bearer ') ? verifyToken(auth.slice(7)) : null;
    const scopes = principal?.scopes ?? [];
    const server = new McpServer({ name: 'vault-cockpit', version: '1.0.0' });

    /** Gemeinsamer Rahmen der Lesewerkzeuge: ohne vault:read kein Zugriff. */
    const read = (run) => async (args) => (scopes.includes('vault:read') ? run(args) : fail(READ_SCOPE_MISSING));

    server.registerTool(
      'vault_search',
      {
        title: 'Vault durchsuchen',
        description:
          'Durchsucht den Obsidian-Vault des Nutzers und liefert die besten Treffer mit Textausschnitt. ' +
          'Das ist der Einstiegspunkt für fast jede Frage an den Vault — erst suchen, dann die interessanten Notizen mit vault_read lesen. ' +
          'Standard ist die hybride Suche: Volltext, inhaltliche Ähnlichkeit (Embeddings, findet auch andere Formulierungen) und Nachbarschaft im Link-Graphen, ' +
          'zusammengeführt zu einer Rangliste; "streams" zeigt je Treffer, welche davon ihn gefunden haben. ' +
          'mode "text" ist die reine Volltextsuche (alle Begriffe müssen vorkommen), mode "semantic" sucht nur nach Bedeutung. ' +
          'Standardmäßig werden nur eigene Notizen durchsucht; importierte Readwise-Artikel bleiben außen vor, weil sie den Bestand sonst dominieren.',
        inputSchema: {
          query: z.string().describe('Suchbegriffe oder eine Frage in natürlicher Sprache. Deutsche Umlaute werden toleriert.'),
          mode: z.enum(['hybrid', 'text', 'semantic']).optional()
            .describe('hybrid (Standard): Volltext + Bedeutung + Graph. text: nur Volltext, Wörter UND-verknüpft. semantic: nur Bedeutung.'),
          tag: z.string().optional().describe('Nur Notizen mit diesem Tag, ohne Raute, z.B. "projekt-x".'),
          folder: z.string().optional().describe('Nur unterhalb dieses Ordners, z.B. "wiki/concepts" oder "projects".'),
          type: z.string().optional().describe('Nur Notizen mit diesem Frontmatter-type, z.B. "concept", "entity", "daily-note".'),
          include_readwise: z.boolean().optional().describe('Importierte Readwise-Artikel mitdurchsuchen (nur Volltext, sie haben keine Embeddings). Standard: false.'),
          include_sensitive: z.boolean().optional()
            .describe('Vertrauliche Ordner einbeziehen (in den Treffern am Feld sensitivity erkennbar). Standard: false. Nur auf ausdrücklichen Wunsch setzen.'),
          limit: z.number().int().min(1).max(50).optional().describe('Anzahl der Treffer, Standard 10.'),
          offset: z.number().int().min(0).optional().describe('Versatz zum Blättern in den Treffern.'),
        },
        annotations: READ_ONLY,
      },
      read(async (args) => {
        if (isDenied(args.folder)) return deniedFail(args.folder);
        const filters = {
          include: args.include_readwise ? ['core', 'readwise'] : ['core'],
          includeSensitive: sensitive(args.include_sensitive),
          tag: args.tag ?? null,
          folder: args.folder ?? null,
          type: args.type ?? null,
          limit: args.limit ?? 10,
          offset: args.offset ?? 0,
        };
        const mode = args.mode ?? 'hybrid';
        if (mode === 'text') {
          const res = index.search(args.query, filters);
          return ok({
            mode,
            total: res.total,
            has_more: res.hasMore,
            results: allowedRows(res.results).map((r) => ({
              path: r.path,
              title: r.title,
              type: r.type,
              status: r.status,
              updated: r.updated,
              sensitivity: r.sensitivity,
              snippet: r.snippet,
            })),
          });
        }
        const res = await hybridSearch({ index, semantic, query: args.query, mode, ...filters });
        return ok({
          mode,
          total: res.total,
          has_more: res.hasMore,
          ...(res.degraded ? { degraded: res.degraded } : {}),
          results: allowedRows(res.results),
        });
      }),
    );

    server.registerTool(
      'vault_similar',
      {
        title: 'Ähnliche Notizen',
        description:
          'Findet Notizen, die einer Notiz inhaltlich ähneln (Embeddings), und markiert, ob sie bereits verlinkt sind. ' +
          'Treffer mit "linked": false sind Kandidaten für neue Querverbindungen.',
        inputSchema: {
          path: z.string().describe('Pfad der Notiz relativ zur Vault-Wurzel.'),
          unlinked_only: z.boolean().optional().describe('Nur Notizen, die noch nicht in eine der beiden Richtungen verlinkt sind. Standard: false.'),
          include_sensitive: z.boolean().optional().describe('Vertrauliche Ordner einbeziehen. Standard: false.'),
          limit: z.number().int().min(1).max(50).optional().describe('Anzahl der Treffer, Standard 10.'),
        },
        annotations: READ_ONLY,
      },
      read(async (args) => {
        if (isDenied(args.path)) return deniedFail(args.path);
        if (!semantic) return fail('Die semantische Suche ist auf dem Server nicht eingerichtet (Laterne → Einstellungen → Embeddings).');
        const allowed = index.filterPaths({ includeSensitive: sensitive(args.include_sensitive) });
        if (!allowed.has(args.path)) return fail(`Notiz "${args.path}" wurde nicht gefunden.`);
        const limit = args.limit ?? 10;
        const linked = new Set([...index.outgoingLinks(args.path), ...index.backlinks(args.path)].map((n) => n.path));
        const hits = semantic.similarTo(args.path, { limit: limit + (args.unlinked_only ? linked.size : 0), allow: (p) => allowed.has(p) && !isDenied(p) });
        if (!hits) return fail(`Für "${args.path}" gibt es noch keine Embeddings. Der Abgleich läuft im Hintergrund, Stand in vault_stats.`);
        const picked = hits.filter((h) => !args.unlinked_only || !linked.has(h.path)).slice(0, limit);
        const meta = index.describe(picked.map((h) => h.path));
        return ok({
          path: args.path,
          results: picked.map((h) => ({
            path: h.path,
            title: meta.get(h.path)?.title ?? meta.get(h.path)?.basename ?? h.path,
            type: meta.get(h.path)?.type ?? null,
            similarity: Math.round(h.score * 1000) / 1000,
            linked: linked.has(h.path),
          })),
        });
      }),
    );

    server.registerTool(
      'vault_graph',
      {
        title: 'Graph um eine Notiz',
        description:
          'Liefert den Graphen rund um eine Notiz: verlinkte Notizen (Kante "link", gerichtet), inhaltlich ähnliche, aber nicht verlinkte ' +
          'Notizen (Kante "semantic" mit Ähnlichkeit), Zunder-Aufgaben aus Links in der Notiz und ihren Nachbarn (Kante "task", mit Status) ' +
          'und bei Tagesnotizen die Termine des Tages (Kante "event"). Für Fragen wie „womit hängt das zusammen?“.',
        inputSchema: {
          path: z.string().describe('Pfad der Notiz relativ zur Vault-Wurzel.'),
          depth: z.number().int().min(1).max(2).optional().describe('Wie viele Link-Schritte vom Zentrum aus, Standard 1.'),
          similar: z.number().int().min(0).max(20).optional().describe('Höchstzahl semantischer Kanten, Standard 8, 0 schaltet sie ab.'),
          include_sensitive: z.boolean().optional().describe('Vertrauliche Ordner einbeziehen. Standard: false.'),
        },
        annotations: READ_ONLY,
      },
      read(async (args) => {
        if (isDenied(args.path)) return deniedFail(args.path);
        if (!graph) return fail('Der Graph ist auf dem Server nicht eingerichtet.');
        const g = await graph.around(args.path, {
          depth: args.depth ?? 1,
          similar: args.similar ?? 8,
          includeSensitive: sensitive(args.include_sensitive),
        });
        if (!g) return fail(`Notiz "${args.path}" wurde nicht gefunden.`);
        if (!deniedPrefixes.length) return ok(g);
        const nodes = g.nodes.filter((n) => !isDenied(n.path));
        const ids = new Set(nodes.map((n) => n.id));
        return ok({ ...g, nodes, edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) });
      }),
    );

    server.registerTool(
      'vault_read',
      {
        title: 'Notiz lesen',
        description:
          'Liest eine Notiz vollständig, inklusive Frontmatter und Tags. Der Pfad stammt aus vault_search, vault_list oder vault_links. ' +
          `Sehr lange Notizen werden bei ${MAX_RESULT_CHARS} Zeichen abgeschnitten — dann "truncated": true und mit "offset" weiterlesen.`,
        inputSchema: {
          path: z.string().describe('Pfad relativ zur Vault-Wurzel, z.B. "wiki/concepts/contract-first.md".'),
          offset: z.number().int().min(0).optional().describe('Zeichenversatz, um bei gekürzten Notizen weiterzulesen.'),
          allow_sensitive: z.boolean().optional().describe('Nötig, um eine Notiz aus einem vertraulichen Ordner zu lesen. Standard: false.'),
        },
        annotations: READ_ONLY,
      },
      read(async (args) => {
        if (isDenied(args.path)) return deniedFail(args.path);
        const note = readNote(index, args.path, {
          offset: args.offset ?? 0,
          allowSensitive: sensitive(args.allow_sensitive),
        });
        if (!note) {
          return fail(
            `Notiz "${args.path}" wurde nicht gefunden. Entweder gibt es sie nicht, sie liegt in einem vertraulichen Ordner ` +
              '(dann allow_sensitive: true setzen) oder der Pfad ist falsch geschrieben. Mit vault_search den korrekten Pfad ermitteln.',
          );
        }
        return ok(note);
      }),
    );

    server.registerTool(
      'vault_list',
      {
        title: 'Ordner auflisten',
        description:
          'Listet Notizen unterhalb eines Ordners auf, um sich im Vault zu orientieren. Ohne Angabe wird die oberste Ebene gezeigt.' +
          (layoutHint ? ` ${layoutHint}` : ''),
        inputSchema: {
          folder: z.string().optional().describe('Ordnerpfad, z.B. "wiki/entities". Leer lassen für die Wurzel.'),
          limit: z.number().int().min(1).max(200).optional().describe('Maximale Anzahl Einträge, Standard 100.'),
        },
        annotations: READ_ONLY,
      },
      read(async (args) => {
        if (isDenied(args.folder)) return deniedFail(args.folder);
        // shortcut: gefiltert wird nach dem Limit, eine Liste kann also kürzer ausfallen; reicht für den Traum-Agenten.
        return ok({ folder: args.folder ?? '', entries: allowedRows(index.listFolder(args.folder ?? '', { limit: args.limit ?? 100 })) });
      }),
    );

    server.registerTool(
      'vault_links',
      {
        title: 'Verknüpfungen einer Notiz',
        description:
          'Zeigt, welche Notizen auf eine Notiz verweisen (Backlinks) und wohin sie selbst verlinkt. ' +
          'Nützlich, um Zusammenhänge im Wiki zu erschließen, statt nur einzelne Notizen zu lesen.',
        inputSchema: { path: z.string().describe('Pfad der Notiz relativ zur Vault-Wurzel.') },
        annotations: READ_ONLY,
      },
      read(async (args) => {
        if (isDenied(args.path)) return deniedFail(args.path);
        if (!index.getNote(args.path)) return fail(`Notiz "${args.path}" wurde nicht gefunden.`);
        return ok({ path: args.path, backlinks: allowedRows(index.backlinks(args.path)), outgoing: allowedRows(index.outgoingLinks(args.path)) });
      }),
    );

    server.registerTool(
      'vault_stats',
      {
        title: 'Vault-Überblick',
        description:
          'Kennzahlen des Vaults: Anzahl Notizen je Klasse, Tags, Verlinkungsgrad. Gut zur ersten Orientierung. ' +
          'Dazu der Zustand des Syncs (läuft, letzter Abgleich, letzter Fehler; beim eigenen Sync unter sync.devices je Gerät zuletzt gesehen, letzter Abgleich und Plugin-Version), wann der Index zuletzt aktualisiert wurde, der Stand der Embeddings ' +
          'und ob Zunder angebunden ist (Quelle des Zugangs: Einstellungen oder Umgebung). Unter services stehen alle Hintergrunddienste ' +
          '(Sync, Index, Embeddings, Mail-Abruf, Zunder-Brücke, Feuer-Notiz, Zunder-Zugang, Kalender, Feeds) mit Zustand, letztem Erfolg und ' +
          'letztem Fehler, genau wie auf der Seite /zustand.',
        inputSchema: {},
        annotations: READ_ONLY,
      },
      read(async () => {
        const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
        return ok({
          ...index.stats(),
          index: { lastBuiltAt: iso(index.lastBuiltAt?.()), lastChangedAt: iso(index.lastChangedAt?.()) },
          sync: sync?.status() ?? { adapter: 'none', state: 'disabled' },
          semantic: semantic?.status() ?? { state: 'disabled' },
          zunder: zunderStatus?.() ?? { state: 'disabled' },
          ...(health ? { services: health.services().map(serviceForStats) } : {}),
        });
      }),
    );

    server.registerTool(
      'vault_capture',
      {
        title: 'Notiz in den Posteingang legen',
        description:
          `Legt eine NEUE Notiz im Quick-Capture-Posteingang des Vaults ab (${captureFolder}/). ` +
          'Bestehende Notizen werden dabei nie verändert; der Nutzer arbeitet den Posteingang später selbst ab. ' +
          'Für Ideen, Erkenntnisse und Merkposten, die aus einem Gespräch heraus im Vault landen sollen.',
        inputSchema: {
          title: z.string().describe('Kurzer, sprechender Titel. Keine Schrägstriche, wird Teil des Dateinamens.'),
          text: z.string().describe('Der Inhalt der Notiz als Markdown.'),
          tags: z.array(z.string()).optional().describe('Zusätzliche Tags ohne Raute. "quick-capture" wird automatisch gesetzt.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async (args) => {
        if (!scopes.includes('vault:capture')) {
          return fail('Für diese Aktion fehlt die Berechtigung "vault:capture". Der Connector muss in Claude neu verbunden werden.');
        }
        try {
          return ok(capture.write({ title: args.title, text: args.text, tags: args.tags ?? [] }));
        } catch (err) {
          return fail(`Die Notiz konnte nicht angelegt werden: ${err.message}`);
        }
      },
    );

    /** Gemeinsamer Rahmen der Bearbeitungswerkzeuge: Scope prüfen, Fehler verständlich melden. */
    const edit = (run, failure = 'Die Notiz wurde nicht geändert') => async (args) => {
      if (!scopes.includes('vault:edit')) return fail(EDIT_SCOPE_MISSING);
      try {
        return ok(run(args));
      } catch (err) {
        const message = err.code === 'EROFS' || err.code === 'EACCES'
          ? 'der Vault ist auf dem Server schreibgeschützt eingebunden'
          : err.message;
        return fail(`${failure}: ${message}`);
      }
    };

    server.registerTool(
      'vault_edit',
      {
        title: 'Textstelle in einer Notiz ersetzen',
        description:
          'Ersetzt eine exakte Textstelle in einer bestehenden Notiz. Vorher die Notiz mit vault_read lesen und old_text ' +
          'zeichengenau übernehmen, inklusive Einrückung und Zeilenumbrüchen. old_text muss eindeutig sein — sonst mehr ' +
          'umgebenden Text mitnehmen. Zum Löschen new_text leer lassen. Vertrauliche Ordner und Readwise-Importe sind gesperrt.',
        inputSchema: {
          path: z.string().describe('Pfad relativ zur Vault-Wurzel, z.B. "projects/Alpha.md".'),
          old_text: z.string().describe('Der zu ersetzende Text, exakt wie in der Notiz.'),
          new_text: z.string().describe('Der neue Text. Leer, um old_text zu löschen.'),
          replace_all: z.boolean().optional().describe('Alle Vorkommen ersetzen statt eines eindeutigen. Standard: false.'),
        },
        annotations: EDITS,
      },
      edit((args) =>
        editor.replace({ path: args.path, oldText: args.old_text, newText: args.new_text, replaceAll: args.replace_all === true }),
      ),
    );

    server.registerTool(
      'vault_append',
      {
        title: 'Text an eine Notiz anhängen',
        description:
          'Fügt Text am Ende einer bestehenden Notiz ein oder am Ende des Abschnitts unter einer Überschrift. ' +
          'Der Text kommt direkt hinter die letzte nicht-leere Zeile, sodass Listen nahtlos weiterlaufen; ' +
          'für einen neuen Absatz den Text mit einer Leerzeile beginnen.',
        inputSchema: {
          path: z.string().describe('Pfad relativ zur Vault-Wurzel.'),
          text: z.string().describe('Der anzuhängende Markdown-Text.'),
          heading: z.string().optional()
            .describe('Überschrift, unter deren Abschnitt eingefügt wird, z.B. "Aufgaben" oder "## Aufgaben". Ohne Angabe: Ende der Notiz.'),
        },
        annotations: EDITS,
      },
      edit((args) => editor.append({ path: args.path, text: args.text, heading: args.heading ?? null })),
    );

    if (allowCreate) {
      server.registerTool(
        'vault_create',
        {
          title: 'Neue Notiz anlegen',
          description:
            'Legt eine neue Notiz in einem Ordner an. Eine vorhandene Notiz wird nie überschrieben. ' +
            'content ist der vollständige Markdown-Text inklusive Frontmatter.',
          inputSchema: {
            folder: z.string().describe('Zielordner relativ zur Vault-Wurzel, z.B. "wiki/concepts".'),
            name: z.string().describe('Dateiname ohne Ordner, z.B. "Backpressure"; ".md" wird ergänzt.'),
            content: z.string().describe('Inhalt der Notiz als Markdown, mit Frontmatter.'),
          },
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        },
        edit((args) => editor.create({ folder: args.folder, name: args.name, content: args.content }), 'Die Notiz wurde nicht angelegt'),
      );
    }

    if (journal) {
      server.registerTool(
        'vault_journal',
        {
          title: 'Eintrag ins Session-Journal schreiben',
          description:
            'Hängt einen Arbeitsblock dieser Session an das Tagesjournal an (_System/journal/<sphäre>/<tag>.md), im Format ' +
            'des lokalen Journal-Mods; fehlt die Tagesdatei, wird sie angelegt. Gedacht für den Skill /journal-save. Inhalt nach ' +
            'dessen Regeln: Tätigkeiten statt Implementierungsdetails, keine Personen- oder Kundennamen, keine Zugangsdaten. ' +
            'to weglassen = jetzt. Derselbe Eintrag (gleiche Session, gleiche Endzeit) wird nicht doppelt geschrieben.',
          inputSchema: {
            titel: z.string().describe('Kurztitel, höchstens 60 Zeichen.'),
            sphaere: z.enum(['privat', 'arbeit']).describe('arbeit bei Beruflichem (Arbeitgeber, Kunden, Kollegen, Vorträge), sonst privat.'),
            projekt: z.string().describe('Projekt- oder Repo-Name.'),
            kontext: z.string().describe('Ein Satz: worum es ging.'),
            punkte: z.array(z.string()).describe('2 bis 4 Stichpunkte: was getan, was erreicht.'),
            erkenntnis: z.string().optional().describe('Ein übertragbares Learning fürs Wiki, sonst weglassen.'),
            offen: z.string().optional().describe('Was liegen blieb, sonst weglassen.'),
            from: z.string().describe('Beginn des Blocks, RFC 3339 mit Offset.'),
            to: z.string().optional().describe('Ende des Blocks, RFC 3339; weglassen = jetzt.'),
            session: z.string().describe('Kennung der Session, im Gespräch gleichbleibend, z.B. "chat-k3f9".'),
            kind: z.enum(['auto', 'manual', 'final']).optional().describe('manual (Standard) für /journal, final zum Abschluss.'),
            source: z.enum(['code-web', 'chat']).optional().describe('Standard chat.'),
          },
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        },
        edit((args) => journal.write(args), 'Der Journal-Eintrag wurde nicht geschrieben'),
      );
    }

    server.registerTool(
      'vault_set_frontmatter',
      {
        title: 'Frontmatter-Felder setzen',
        description:
          'Setzt oder entfernt einzelne Frontmatter-Felder einer bestehenden Notiz (z.B. status, tags, type). ' +
          'Nicht genannte Felder bleiben unverändert. Ein Wert ersetzt das Feld vollständig — um einen Tag zu ergänzen, ' +
          'die komplette neue Tag-Liste angeben. null entfernt das Feld.',
        inputSchema: {
          path: z.string().describe('Pfad relativ zur Vault-Wurzel.'),
          set: z
            .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]))
            .describe('Felder und neue Werte, z.B. {"status": "done", "tags": ["projekt", "ai"], "draft": null}.'),
        },
        annotations: EDITS,
      },
      edit((args) => editor.setFrontmatter({ path: args.path, set: args.set })),
    );

    server.registerTool(
      'vault_move',
      {
        title: 'Notiz in einen Ordner verschieben',
        description:
          'Verschiebt eine bestehende Notiz in einen anderen Ordner, auf Wunsch unter neuem Dateinamen. ' +
          `Gedacht vor allem zum Aufräumen des Posteingangs (${captureFolder}/): Notiz mit vault_read lesen, passenden Ordner mit ` +
          'vault_list oder vault_search finden, dann ablegen, z.B. "inbox/2026-10-18 - Idee.md" nach "projects/Alpha" oder ' +
          '"areas/Haushalt" (mit name z.B. "Idee Wärmepumpe"). Bestehende Ordner bevorzugen; ein fehlender wird angelegt (new_folder: true). ' +
          'Eine vorhandene Notiz am Ziel wird nie überschrieben. Vertrauliche und ausgeschlossene Ordner sind als Quelle und Ziel gesperrt, ' +
          'Readwise-Importe ebenso. Die Antwort nennt alten und neuen Pfad. Wikilinks, die danach ins Leere zeigen (Links per Pfad wie ' +
          '[[inbox/Idee]] und beim Umbenennen auch per Name), schreibt update_links: true gleich um (links_updated); ohne stehen sie in ' +
          'links_to_update und sind mit vault_edit anzupassen. Vertrauliche Notizen werden nie angefasst.',
        inputSchema: {
          path: z.string().describe('Pfad der Notiz relativ zur Vault-Wurzel, z.B. "inbox/2026-10-18 - Idee.md".'),
          folder: z.string().describe('Zielordner relativ zur Vault-Wurzel, ohne Dateinamen, z.B. "projects/Alpha" oder "wiki/concepts".'),
          name: z.string().optional()
            .describe('Neuer Dateiname, z.B. "Idee Wärmepumpe"; ".md" wird ergänzt. Ohne Angabe bleibt der Dateiname.'),
          update_links: z.boolean().optional()
            .describe('true: eingehende Wikilinks, die sonst ins Leere zeigen, in den verweisenden Notizen gleich umschreiben. Standard false.'),
        },
        annotations: EDITS,
      },
      edit((args) => moveNote({ index, editor, policy }, { path: args.path, folder: args.folder, name: args.name ?? null, update_links: args.update_links === true }), 'Die Notiz wurde nicht verschoben'),
    );

    if (documents) registerDocumentTools(server, documents, scopes);

    return server;
  });
}

const DOC_ID = z.string().describe('ID des Uploads aus dokument_eingang (32 Hex-Zeichen).');

/**
 * Dokumente (VCP-154): alle Werkzeuge unter vault:edit, auch die lesenden,
 * weil der Eingang vertrauliche Unterlagen im Klartext enthält.
 */
function registerDocumentTools(server, documents, scopes) {
  const guarded = (run, failure) => async (args) => {
    if (!scopes.includes('vault:edit')) return fail(EDIT_SCOPE_MISSING);
    try {
      return await run(args);
    } catch (err) {
      return fail(`${failure}: ${err.message}`);
    }
  };

  server.registerTool(
    'dokument_eingang',
    {
      title: 'Dokumente im Eingang',
      description:
        'Listet hochgeladene Dokumente (Verträge, Versicherungen, Gehaltsnachweise, Bescheide …), die noch einsortiert werden müssen: ' +
        'id, Name, Typ, Größe, Alter in Tagen und wann sie automatisch gelöscht werden (nach 14 Tagen). keyring sagt, ob der ' +
        'Schlüsselbund eingerichtet ist; ohne ihn lässt sich nichts einsortieren (Hinweis an den Nutzer: unter /dokumente einen Passkey einrichten). ' +
        'Ablauf: dokument_eingang → dokument_lesen → passenden Ordner mit vault_list suchen → dokument_einsortieren. ' +
        'Fragen zu bereits einsortierten Dokumenten beantworten die Notizen: vault_search mit type "dokument".',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    guarded(async () => ok(documents.inbox()), 'Der Eingang ist nicht lesbar'),
  );

  server.registerTool(
    'dokument_lesen',
    {
      title: 'Dokument aus dem Eingang lesen',
      description:
        'Liefert den Inhalt eines Uploads aus dem Eingang: bei PDFs und Textdateien den Text (lange Dokumente in Stücken: ' +
        'mit "offset" = "next" weiterlesen, bis next null ist), bei JPEG/PNG/WebP das Bild selbst. Gescannte PDFs ohne Textebene ' +
        'und HEIC-Bilder liefern nur einen Hinweis; dann den Nutzer nach den Kerninfos fragen. Danach mit dokument_einsortieren ablegen.',
      inputSchema: {
        id: DOC_ID,
        offset: z.number().int().min(0).optional().describe('Zeichenversatz zum Weiterlesen (Wert von "next").'),
      },
      annotations: READ_ONLY,
    },
    guarded(async (args) => {
      const r = await documents.read(args.id, { offset: args.offset ?? 0 });
      if (!r.image) return ok(r);
      const { image, ...meta } = r;
      return {
        content: [
          { type: 'image', data: image.data, mimeType: image.mimeType },
          { type: 'text', text: JSON.stringify(meta, null, 2) },
        ],
        structuredContent: meta,
      };
    }, 'Das Dokument ist nicht lesbar'),
  );

  server.registerTool(
    'dokument_einsortieren',
    {
      title: 'Dokument einsortieren',
      description:
        'Sortiert ein gelesenes Dokument ein: Das Original wird mit dem Schlüssel des Nutzers verschlüsselt (danach kann es nur noch ' +
        'Ruben in Laterne mit seinem Passkey öffnen), es entsteht eine Notiz mit type "dokument" im gewählten Ordner, und jede Frist wird ' +
        'eine Zunder-Aufgabe. Ordner: vorher mit vault_list den passenden Lebensbereich finden und dort den Unterordner "Dokumente" nehmen ' +
        '(z. B. "<Bereich>/Dokumente"); er wird bei Bedarf angelegt. Vertrauliche und Readwise-Ordner sind gesperrt. ' +
        'summary: die Kerninfos als knappe Fakten in Markdown (Stichpunkte), so konkret, dass spätere Fragen allein aus der Notiz ' +
        'beantwortet werden können: Beträge, Daten, Laufzeiten, Kündigungsfristen, Grenzen wie Kilometer pro Jahr, Vertragsnummern, ' +
        'Ansprechpartner, Sonderregeln. Keine Vermutungen. fields: wenige flache Eckdaten fürs Frontmatter (z. B. vertragspartner, ' +
        'gueltig_ab, gueltig_bis, betrag_monat). deadlines: echte Fristen (Kündigung, Ablauf, jährliche Prüfung) mit lead_days als ' +
        'Vorlauf, damit die Aufgabe rechtzeitig fällig ist (z. B. 30 Tage vor einer Kündigungsfrist); repeat für wiederkehrende. ' +
        'Ersetzt das Dokument ein älteres (neuer Gehaltsnachweis, Nachtrag), replaces auf die alte Notiz setzen. ' +
        'Die Antwort nennt Notizpfad, angelegte Aufgaben und Hinweise (warnings), etwa wenn Zunder nicht erreichbar war.',
      inputSchema: {
        id: DOC_ID,
        title: z.string().describe('Sprechender Titel, z. B. "Leasingvertrag Dienstwagen"; wird auch Dateiname.'),
        folder: z.string().describe('Zielordner relativ zur Vault-Wurzel, z. B. "<Lebensbereich>/Dokumente".'),
        category: z.string().describe('Art des Dokuments, kurz und klein, z. B. "vertrag", "versicherung", "gehalt", "bescheid", "rechnung".'),
        area: z.string().optional().describe('Lebensbereich, z. B. "Arbeitnehmer"; steht im Frontmatter und legt die Zunder-Aufgaben in den gleichnamigen Bereich.'),
        fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
          .describe('Flache Eckdaten fürs Frontmatter; Schlüssel nur a–z, 0–9 und _ (z. B. {"vertragspartner": "ALD", "km_pro_jahr": 25000}).'),
        summary: z.string().describe('Kerninfos als Markdown-Stichpunkte mit konkreten Zahlen, Daten und Regeln.'),
        deadlines: z.array(z.object({
          date: z.string().describe('Datum der Frist, JJJJ-MM-TT.'),
          title: z.string().describe('Was fällig ist, z. B. "Kündigungsfrist Leasing".'),
          lead_days: z.number().int().min(0).max(365).optional().describe('Vorlauf in Tagen: die Aufgabe ist so viele Tage vorher fällig. Standard 0.'),
          repeat: z.enum(['jaehrlich', 'monatlich']).optional().describe('Für wiederkehrende Fristen.'),
        })).max(20).optional().describe('Fristen; jede wird eine Zunder-Aufgabe.'),
        tags: z.array(z.string()).optional().describe('Weitere Tags ohne Raute; "dokument" kommt immer dazu.'),
        replaces: z.string().optional().describe('Notiz, die dieses Dokument ablöst, z. B. "[[Gehaltsnachweis 2025-11]]".'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    guarded(async (args) => {
      const { id, ...input } = args;
      return ok(await documents.file(id, input));
    }, 'Das Dokument wurde nicht einsortiert'),
  );

  server.registerTool(
    'dokument_verwerfen',
    {
      title: 'Dokument verwerfen',
      description: 'Löscht einen Upload aus dem Eingang, ohne ihn abzulegen (Fehlupload, Duplikat). Nur auf Wunsch des Nutzers.',
      inputSchema: { id: DOC_ID },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guarded(async (args) => ok(documents.discard(args.id)), 'Der Upload wurde nicht verworfen'),
  );

  server.registerTool(
    'dokument_fristen',
    {
      title: 'Fristen aus Dokumenten',
      description:
        'Kommende Fristen aus allen Dokument-Notizen (type "dokument"), nach Datum sortiert, ab heute; wiederkehrende mit ihrem ' +
        'nächsten Termin. Mit until nur bis zu diesem Datum. Je Frist: Datum, Titel, Zunder-Aufgabe, Notizpfad und Dokument.',
      inputSchema: {
        until: z.string().optional().describe('Letztes Datum (einschließlich), JJJJ-MM-TT, z. B. für „was steht in den nächsten 3 Monaten an“.'),
      },
      annotations: READ_ONLY,
    },
    guarded(async (args) => ok(documents.deadlines({ until: args.until ?? null })), 'Die Fristen sind nicht lesbar'),
  );
}
