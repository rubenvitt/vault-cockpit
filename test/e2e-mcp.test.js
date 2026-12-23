import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/http/app.js';
import { createPrincipalCache } from '../src/oauth/principal-cache.js';
import { openIndex, buildIndex } from '../src/vault/index.js';
import { createCapture } from '../src/vault/capture.js';
import { createEditor } from '../src/vault/edit.js';
import { createVaultMcpHandler } from '../src/mcp/server.js';
import { createSnapshots } from '../src/traum/snapshot.js';
import { guardTraumEditor } from '../src/traum/guard.js';
import { createJournal } from '../src/journal/journal.js';
import { toWebRequest, writeWebResponse } from '../src/http/bridge.js';
import { createGraph } from '../src/graph/graph.js';
import { compilePolicy } from '../src/vault/policy.js';
import { createSecretBox } from '../src/cockpit/secret-box.js';
import { createKeyring } from '../src/dokumente/keyring.js';
import { createDocumentStore } from '../src/dokumente/store.js';
import { createDocumentService } from '../src/dokumente/service.js';
import { generateKeyPair, wrapWithPrf, wrapWithRecovery, toB64url, newRecoveryCode } from '../src/dokumente/crypto.js';

const PUBLIC_URL = 'https://mcp.rubeen.dev';
const RESOURCE = `${PUBLIC_URL}/mcp`;

let root, server, base, readToken, captureToken, editToken, principals, index, docStore, zunderCalls, plainHandler, traumHandler;

function issue(scopes, token) {
  principals.put(token, { subject: 'ruben', scopes, aud: RESOURCE, expiresAt: Math.floor(Date.now() / 1000) + 600 });
  return token;
}

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'vault-e2e-'));
  mkdirSync(join(root, 'wiki/concepts'), { recursive: true });
  mkdirSync(join(root, 'inbox'), { recursive: true });
  writeFileSync(join(root, 'wiki/concepts/contract-first.md'),
    '---\ntype: concept\ntags: [ai]\n---\n# Contract First\n\nVertrag vor Prompt.');

  buildIndex({ vaultPath: root, dbPath: ':memory:', persist: (db, vp) => (index = openIndex(db, { vaultPath: vp })) });
  const capture = createCapture({ vaultPath: root });
  principals = createPrincipalCache();
  readToken = issue(['vault:read'], 'token-nur-lesen');
  captureToken = issue(['vault:read', 'vault:capture'], 'token-mit-capture');
  editToken = issue(['vault:read', 'vault:edit'], 'token-mit-edit');
  issue(['vault:capture'], 'token-nur-capture');

  // Dokumente mit echtem Schlüsselbund und Zunder-Attrappe.
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  const rand = (n) => toB64url(crypto.getRandomValues(new Uint8Array(n)));
  const keyring = createKeyring({});
  keyring.setup({
    publicKey: publicJwk,
    wraps: [
      { kind: 'passkey', label: 'Test', credentialId: rand(16), prfSalt: rand(32), ...(await wrapWithPrf(privatePkcs8, crypto.getRandomValues(new Uint8Array(32)))) },
      { kind: 'recovery', ...(await wrapWithRecovery(privatePkcs8, newRecoveryCode())) },
    ],
  });
  docStore = createDocumentStore({ dir: mkdtempSync(join(tmpdir(), 'vault-e2e-dok-')), secretBox: createSecretBox('s'.repeat(40)), keyring });
  zunderCalls = [];
  const fakeZunder = {
    listStructure: async () => [{ id: 'a1', name: 'Finanzen', projects: [] }],
    createTask: async (args) => (zunderCalls.push(args), { id: 't1', ref: 'FIN-1', url: 'https://zunder.example/#/aufgabe/t1' }),
  };
  const editor = createEditor({ vaultPath: root, index });
  const policy = compilePolicy({ sensitive: { 'areas/Gesundheit': 'gesundheit' } });
  const documents = createDocumentService({ store: docStore, keyring, editor, policy, index, zunder: () => fakeZunder, publicUrl: PUBLIC_URL, logger: { warn() {} } });
  plainHandler = createVaultMcpHandler({ index, capture: null, editor, policy, verifyToken: (token) => principals.get(token) });
  traumHandler = createVaultMcpHandler({
    index, capture: null, editor, policy, graph: createGraph({ index, logger: { warn() {} } }),
    verifyToken: (token) => principals.get(token), allowSensitive: false, allowCreate: true, denyPaths: ['_System/journal/'],
  });

  const mcpHttp = createVaultMcpHandler({
    index,
    capture,
    documents,
    editor,
    journal: createJournal({ vaultPath: root, index }),
    policy,
    graph: createGraph({ index, logger: { warn() {} } }),
    health: { services: () => [{ id: 'mail', name: 'Mail-Abruf', state: 'error', summary: 'Abruf fehlgeschlagen', lastOkAt: null, lastErrorAt: '2026-10-18T12:00:00.000Z', lastError: 'HTTP 401', facts: [{ label: 'Ordner', value: 'Vault' }] }] },
    verifyToken: (token) => principals.get(token),
  });

  const app = createApp({
    config: {
      publicUrl: PUBLIC_URL,
      resource: RESOURCE,
      issuer: 'https://id.rubeen.dev',
      supportedScopes: ['vault:read', 'vault:capture'],
      allowedHosts: ['mcp.rubeen.dev'],
      trustProxy: true,
    },
    verifyToken: async (token) => {
      const p = principals.get(token);
      if (!p) throw new Error('Signatur ist ungültig');
      return p;
    },
    mcpHandler: async (req, res, principal, body) => {
      await writeWebResponse(res, await mcpHttp.fetch(toWebRequest(req, body, PUBLIC_URL)));
    },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  rmSync(root, { recursive: true, force: true });
});

let id = 0;
async function rpc(method, params, token = readToken) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'x-forwarded-host': 'mcp.rubeen.dev',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  });
  const text = await res.text();
  // Streamable HTTP darf mit SSE antworten — dann die data-Zeile auspacken.
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  return { status: res.status, body: JSON.parse(line ? line.slice(6) : text) };
}

test('initialize beantwortet den Handshake', async () => {
  const r = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  assert.equal(r.status, 200);
  assert.ok(r.body.result.serverInfo.name === 'vault-cockpit');
});

test('tools/list nennt alle Vault-Werkzeuge', async () => {
  const r = await rpc('tools/list', {});
  const names = r.body.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'dokument_eingang', 'dokument_einsortieren', 'dokument_fristen', 'dokument_lesen', 'dokument_verwerfen',
    'vault_append', 'vault_capture', 'vault_edit', 'vault_graph', 'vault_journal', 'vault_links', 'vault_list',
    'vault_move', 'vault_read', 'vault_search', 'vault_set_frontmatter', 'vault_similar', 'vault_stats',
  ]);
});

test('jedes Werkzeug trägt Titel und readOnly-Kennzeichnung', async () => {
  const tools = (await rpc('tools/list', {})).body.result.tools;
  for (const t of tools) {
    assert.ok(t.title || t.annotations?.title, `${t.name} hat keinen Titel`);
    assert.equal(typeof t.annotations?.readOnlyHint, 'boolean', `${t.name} ohne readOnlyHint`);
    assert.ok(t.name.length <= 64, `${t.name} überschreitet 64 Zeichen`);
  }
});

test('vault_search findet die Notiz', async () => {
  const r = await rpc('tools/call', { name: 'vault_search', arguments: { query: 'Vertrag Prompt' } });
  const data = r.body.result.structuredContent;
  assert.equal(data.total, 1);
  assert.equal(data.results[0].path, 'wiki/concepts/contract-first.md');
});

test('vault_search: ohne Embeddings hybrid mit Hinweis, mode text bleibt UND-Suche', async () => {
  const hybrid = (await rpc('tools/call', { name: 'vault_search', arguments: { query: 'Vertrag Unsinnswort' } })).body.result.structuredContent;
  assert.equal(hybrid.mode, 'hybrid');
  assert.match(hybrid.degraded, /Embeddings/);
  assert.equal(hybrid.results[0].path, 'wiki/concepts/contract-first.md');
  assert.deepEqual(hybrid.results[0].streams, ['text']);
  const text = (await rpc('tools/call', { name: 'vault_search', arguments: { query: 'Vertrag Unsinnswort', mode: 'text' } })).body.result.structuredContent;
  assert.equal(text.total, 0);
});

test('vault_graph liefert den Graphen, vault_similar meldet fehlende Embeddings', async () => {
  const g = (await rpc('tools/call', { name: 'vault_graph', arguments: { path: 'wiki/concepts/contract-first.md' } })).body.result.structuredContent;
  assert.equal(g.center, 'note:wiki/concepts/contract-first.md');
  assert.equal(g.nodes[0].label, 'Contract First');
  const missing = await rpc('tools/call', { name: 'vault_graph', arguments: { path: 'gibt/es/nicht.md' } });
  assert.equal(missing.body.result.isError, true);
  const sim = await rpc('tools/call', { name: 'vault_similar', arguments: { path: 'wiki/concepts/contract-first.md' } });
  assert.equal(sim.body.result.isError, true);
  assert.match(sim.body.result.content[0].text, /Embeddings/);
  const stats = (await rpc('tools/call', { name: 'vault_stats', arguments: {} })).body.result.structuredContent;
  assert.equal(stats.semantic.state, 'disabled');
  assert.equal(stats.zunder.state, 'disabled');
  // Dieselben Dienste wie /zustand, ohne Anzeigedetails (VCP-60).
  assert.deepEqual(stats.services, [{ id: 'mail', name: 'Mail-Abruf', state: 'error', summary: 'Abruf fehlgeschlagen', lastOkAt: null, lastErrorAt: '2026-10-18T12:00:00.000Z', lastError: 'HTTP 401' }]);
});

test('vault_read liefert den Inhalt', async () => {
  const r = await rpc('tools/call', { name: 'vault_read', arguments: { path: 'wiki/concepts/contract-first.md' } });
  assert.match(r.body.result.structuredContent.content, /Vertrag vor Prompt/);
});

test('vault_read meldet einen unbekannten Pfad verständlich', async () => {
  const r = await rpc('tools/call', { name: 'vault_read', arguments: { path: 'gibt/es/nicht.md' } });
  assert.equal(r.body.result.isError, true);
  assert.match(r.body.result.content[0].text, /nicht gefunden/);
});

test('Lesewerkzeuge werden ohne den Scope vault:read verweigert', async () => {
  const calls = [
    ['vault_search', { query: 'Vertrag' }],
    ['vault_read', { path: 'wiki/concepts/contract-first.md' }],
    ['vault_list', {}],
    ['vault_links', { path: 'wiki/concepts/contract-first.md' }],
    ['vault_stats', {}],
    ['vault_graph', { path: 'wiki/concepts/contract-first.md' }],
    ['vault_similar', { path: 'wiki/concepts/contract-first.md' }],
  ];
  for (const [name, args] of calls) {
    const r = await rpc('tools/call', { name, arguments: args }, 'token-nur-capture');
    assert.equal(r.body.result.isError, true, name);
    assert.match(r.body.result.content[0].text, /vault:read/, name);
  }
});

test('vault_capture wird ohne den Scope vault:capture verweigert', async () => {
  const r = await rpc('tools/call', { name: 'vault_capture', arguments: { title: 'Test', text: 'x' } }, readToken);
  assert.equal(r.body.result.isError, true);
  assert.match(r.body.result.content[0].text, /vault:capture/);
});

test('vault_capture legt mit passendem Scope eine Notiz an', async () => {
  const r = await rpc(
    'tools/call',
    { name: 'vault_capture', arguments: { title: 'Aus dem Gespräch', text: 'Ein Gedanke.', tags: ['idee'] } },
    captureToken,
  );
  assert.equal(r.body.result.isError, undefined);
  const files = readdirSync(join(root, 'inbox'));
  assert.equal(files.length, 1);
  assert.match(files[0], /Aus dem Gespräch\.md$/);
});

test('Bearbeitungswerkzeuge werden ohne den Scope vault:edit verweigert', async () => {
  for (const token of [readToken, captureToken]) {
    const r = await rpc(
      'tools/call',
      { name: 'vault_append', arguments: { path: 'wiki/concepts/contract-first.md', text: 'x' } },
      token,
    );
    assert.equal(r.body.result.isError, true);
    assert.match(r.body.result.content[0].text, /vault:edit/);
  }
  assert.doesNotMatch(readFileSync(join(root, 'wiki/concepts/contract-first.md'), 'utf8'), /\nx\n/);
});

test('vault_edit ersetzt mit passendem Scope eine Textstelle', async () => {
  const r = await rpc(
    'tools/call',
    { name: 'vault_edit', arguments: { path: 'wiki/concepts/contract-first.md', old_text: 'vor Prompt', new_text: 'vor jedem Prompt' } },
    editToken,
  );
  assert.equal(r.body.result.isError, undefined);
  assert.equal(r.body.result.structuredContent.replacements, 1);
  assert.match(readFileSync(join(root, 'wiki/concepts/contract-first.md'), 'utf8'), /Vertrag vor jedem Prompt/);
});

test('vault_set_frontmatter setzt Felder über MCP', async () => {
  const r = await rpc(
    'tools/call',
    { name: 'vault_set_frontmatter', arguments: { path: 'wiki/concepts/contract-first.md', set: { status: 'reviewed', tags: null } } },
    editToken,
  );
  assert.equal(r.body.result.isError, undefined);
  const content = readFileSync(join(root, 'wiki/concepts/contract-first.md'), 'utf8');
  assert.match(content, /^---\ntype: concept\nstatus: reviewed\n---\n/);
});

test('vault_move legt eine Inbox-Notiz in einen Ordner ab, vertrauliche Ziele werden abgelehnt', async () => {
  writeFileSync(join(root, 'inbox/Ablegen.md'), '# Ablegen\n\nNoch im Posteingang.');
  index.refresh('inbox/Ablegen.md');
  const denied = await rpc('tools/call', { name: 'vault_move', arguments: { path: 'inbox/Ablegen.md', folder: 'wiki' } }, readToken);
  assert.equal(denied.body.result.isError, true);
  assert.match(denied.body.result.content[0].text, /vault:edit/);

  const secret = await rpc('tools/call', { name: 'vault_move', arguments: { path: 'inbox/Ablegen.md', folder: 'areas/Gesundheit' } }, editToken);
  assert.equal(secret.body.result.isError, true);
  assert.match(secret.body.result.content[0].text, /^Die Notiz wurde nicht verschoben: "areas\/Gesundheit" ist ein vertraulicher/);
  assert.ok(readFileSync(join(root, 'inbox/Ablegen.md'), 'utf8'));

  const r = await rpc('tools/call', { name: 'vault_move', arguments: { path: 'inbox/Ablegen.md', folder: 'wiki/concepts' } }, editToken);
  assert.equal(r.body.result.isError, undefined);
  assert.deepEqual(r.body.result.structuredContent, { old_path: 'inbox/Ablegen.md', new_path: 'wiki/concepts/Ablegen.md', changed: true });
  const found = await rpc('tools/call', { name: 'vault_read', arguments: { path: 'wiki/concepts/Ablegen.md' } });
  assert.match(found.body.result.structuredContent.content, /Noch im Posteingang/);
});

test('ein Bearbeitungsfehler kommt als verständliche Meldung zurück', async () => {
  const r = await rpc(
    'tools/call',
    { name: 'vault_edit', arguments: { path: 'wiki/concepts/contract-first.md', old_text: 'gibt es nicht', new_text: 'x' } },
    editToken,
  );
  assert.equal(r.body.result.isError, true);
  assert.match(r.body.result.content[0].text, /nicht geändert: old_text kommt in der Notiz nicht vor/);
});

test('ein unbekanntes Token wird abgewiesen', async () => {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'x-forwarded-host': 'mcp.rubeen.dev', 'content-type': 'application/json', authorization: 'Bearer frei-erfunden' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }),
  });
  assert.equal(res.status, 401, 'ungeprüfte Tokens dürfen nie durchkommen');
  assert.match(res.headers.get('www-authenticate'), /invalid_token/);
});

const journalArgs = {
  titel: 'Cloud-Block', sphaere: 'privat', projekt: 'demo', kontext: 'Ein Test.', punkte: ['eins', 'zwei'],
  from: '2026-01-05T08:00:00Z', to: '2026-01-05T08:30:00Z', session: 'chat-ab12', kind: 'manual',
};

test('vault_journal schreibt in _System/journal', async () => {
  const r = await rpc('tools/call', { name: 'vault_journal', arguments: journalArgs }, editToken);
  assert.equal(r.body.result.isError, undefined);
  assert.equal(r.body.result.structuredContent.written, true);
  assert.equal(r.body.result.structuredContent.path, '_System/journal/privat/2026-01-05.md');
  const text = readFileSync(join(root, '_System/journal/privat/2026-01-05.md'), 'utf8');
  assert.match(text, /### 09:00–09:30 · Cloud-Block\n- \*\*Projekt:\*\* demo · \*\*Session:\*\* `chat-ab1` · manual · chat\n/);
  const again = await rpc('tools/call', { name: 'vault_journal', arguments: journalArgs }, editToken);
  assert.equal(again.body.result.structuredContent.reason, 'duplicate');
});

test('vault_journal ohne vault:edit und mit ungültiger Eingabe', async () => {
  const denied = await rpc('tools/call', { name: 'vault_journal', arguments: journalArgs }, captureToken);
  assert.equal(denied.body.result.isError, true);
  assert.match(denied.body.result.content[0].text, /vault:edit/);
  const bad = await rpc('tools/call', { name: 'vault_journal', arguments: { ...journalArgs, from: 'gestern' } }, editToken);
  assert.equal(bad.body.result.isError, true);
  assert.match(bad.body.result.content[0].text, /Journal-Eintrag wurde nicht geschrieben: „from“/);
});

test('ohne Dokumente-Dienst gibt es keine dokument_*-Werkzeuge (Agent von Laterne)', async () => {
  const res = await plainHandler.fetch(new Request(RESOURCE, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${editToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }));
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  const names = JSON.parse(line ? line.slice(6) : text).result.tools.map((t) => t.name);
  assert.ok(names.includes('vault_read'));
  assert.ok(!names.some((n) => n.startsWith('dokument_')));
});

test('dokument_*: nur mit vault:edit, eingang → lesen → einsortieren → fristen', async () => {
  const meta = docStore.addToInbox({ name: 'Police.txt', type: 'text/plain', data: Buffer.from('Hausrat: Versicherungssumme 65.000 €, Kündigung 3 Monate zum Ablauf') });
  const denied = await rpc('tools/call', { name: 'dokument_eingang', arguments: {} }, readToken);
  assert.equal(denied.body.result.isError, true);
  assert.match(denied.body.result.content[0].text, /vault:edit/);

  const inbox = (await rpc('tools/call', { name: 'dokument_eingang', arguments: {} }, editToken)).body.result.structuredContent;
  assert.equal(inbox.keyring, true);
  assert.deepEqual(inbox.items.map((i) => i.id), [meta.id]);

  const read = (await rpc('tools/call', { name: 'dokument_lesen', arguments: { id: meta.id } }, editToken)).body.result.structuredContent;
  assert.match(read.text, /65\.000 €/);

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f5c2b50000000049454e44ae426082', 'hex');
  const img = docStore.addToInbox({ name: 'Foto.png', type: 'image/png', data: png });
  const shown = (await rpc('tools/call', { name: 'dokument_lesen', arguments: { id: img.id } }, editToken)).body.result;
  assert.deepEqual(shown.content[0], { type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
  assert.equal(JSON.parse(shown.content[1].text).name, 'Foto.png');
  const gone = (await rpc('tools/call', { name: 'dokument_verwerfen', arguments: { id: img.id } }, editToken)).body.result.structuredContent;
  assert.deepEqual(gone, { id: img.id, discarded: true });

  const bad = await rpc('tools/call', { name: 'dokument_einsortieren', arguments: { id: meta.id, title: 'Hausrat', folder: 'areas/Gesundheit', category: 'versicherung', summary: 'x' } }, editToken);
  assert.equal(bad.body.result.isError, true);
  assert.match(bad.body.result.content[0].text, /^Das Dokument wurde nicht einsortiert: Dorthin kommt keine Dokument-Notiz/);

  const filed = await rpc('tools/call', {
    name: 'dokument_einsortieren',
    arguments: {
      id: meta.id, title: 'Hausratversicherung', folder: 'areas/Finanzen/Dokumente', category: 'versicherung', area: 'Finanzen',
      fields: { versicherungssumme: 65000 }, summary: '- Versicherungssumme 65.000 €\n- Kündigung 3 Monate zum Ablauf',
      deadlines: [{ date: '2099-03-31', title: 'Kündigungsfrist', lead_days: 14 }],
    },
  }, editToken);
  assert.equal(filed.body.result.isError, undefined, filed.body.result.content?.[0]?.text);
  const r = filed.body.result.structuredContent;
  assert.equal(r.path, 'areas/Finanzen/Dokumente/Hausratversicherung.md');
  assert.deepEqual(r.tasks, [{ ref: 'FIN-1', url: 'https://zunder.example/#/aufgabe/t1', due: '2099-03-17', title: 'Kündigungsfrist – Hausratversicherung' }]);
  assert.equal(zunderCalls[0].clientRef, `dokument:${meta.id}:1`);
  assert.deepEqual(zunderCalls[0].location, { kind: 'area', id: 'a1' });
  assert.match(readFileSync(join(root, r.path), 'utf8'), /aufgabe: FIN-1/);
  assert.deepEqual(docStore.listInbox(), []);
  assert.ok(docStore.hasSealed(meta.id));

  const fristen = (await rpc('tools/call', { name: 'dokument_fristen', arguments: {} }, editToken)).body.result.structuredContent;
  assert.deepEqual(fristen.deadlines.map((d) => [d.date, d.title, d.task, d.note]), [['2099-03-31', 'Kündigungsfrist', 'FIN-1', r.path]]);
});

/** Direkt gegen einen Handler (ohne App), wie beim Agenten des Cockpits. */
async function direct(handler, method, params, token = editToken) {
  const res = await handler.fetch(new Request(RESOURCE, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  return JSON.parse(line ? line.slice(6) : text).result;
}
const callTool = (handler, name, args) => direct(handler, 'tools/call', { name, arguments: args });

test('vault_create only when allowCreate', async () => {
  const plain = (await direct(plainHandler, 'tools/list', {})).tools.map((t) => t.name);
  assert.ok(!plain.includes('vault_create'));
  const traum = (await direct(traumHandler, 'tools/list', {})).tools.map((t) => t.name);
  assert.ok(traum.includes('vault_create'));
  const content = '---\ntype: concept\ntitle: Neu\nsummary: s\nstatus: draft\nconfidence: low\ntags: [t]\n---\n\n# Neu\n';
  const r = await callTool(traumHandler, 'vault_create', { folder: 'wiki/concepts', name: 'Traum-Neu', content });
  assert.equal(r.isError, undefined, r.content?.[0]?.text);
  assert.equal(r.structuredContent.path, 'wiki/concepts/Traum-Neu.md');
  assert.equal(readFileSync(join(root, 'wiki/concepts/Traum-Neu.md'), 'utf8'), content);
  const again = await callTool(traumHandler, 'vault_create', { folder: 'wiki/concepts', name: 'Traum-Neu', content });
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /nicht angelegt/);
  const denied = await direct(traumHandler, 'tools/call', { name: 'vault_create', arguments: { folder: 'wiki/concepts', name: 'X', content } }, readToken);
  assert.match(denied.content[0].text, /vault:edit/);
});

test('vault_read rejects denied prefix', async () => {
  const path = '_System/journal/arbeit/2026-01-04.md';
  // Erst hier anlegen: als Backlink würde es sonst frühere Suchtests verfälschen.
  mkdirSync(join(root, '_System/journal/arbeit'), { recursive: true });
  writeFileSync(join(root, path), '# Journal\n\nZettelkasten-Geheimnis, siehe [[contract-first]].\n');
  index.refresh(path);
  index.relinkAll();
  // Gegenprobe: ohne denyPaths ist das Journal lesbar.
  const open = await callTool(plainHandler, 'vault_read', { path });
  assert.match(open.structuredContent.content, /Zettelkasten/);
  for (const p of [path, '_system/journal/arbeit/2026-01-04.md', './_System/journal/arbeit/2026-01-04.md', '_System//journal/arbeit/2026-01-04.md']) {
    const r = await callTool(traumHandler, 'vault_read', { path: p });
    assert.equal(r.isError, true, p);
    assert.match(r.content[0].text, /gesperrt/, p);
  }
  for (const [name, args] of [
    ['vault_links', { path }],
    ['vault_graph', { path }],
    ['vault_similar', { path }],
    ['vault_list', { folder: '_System/journal' }],
    ['vault_list', { folder: '_System/journal/arbeit' }],
    ['vault_search', { query: 'Zettelkasten', folder: '_System/journal' }],
  ]) {
    const r = await callTool(traumHandler, name, args);
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /gesperrt/, name);
  }
  const leaks = (data) => JSON.stringify(data).includes('_System/journal');
  const list = await callTool(traumHandler, 'vault_list', {});
  assert.ok(list.structuredContent.entries.length > 0);
  assert.ok(!leaks(list.structuredContent), 'vault_list');
  assert.ok(!leaks((await callTool(traumHandler, 'vault_list', { folder: '_System' })).structuredContent), 'vault_list _System');
  for (const mode of ['text', 'hybrid']) {
    const s = (await callTool(traumHandler, 'vault_search', { query: 'Zettelkasten', mode })).structuredContent;
    assert.ok(!leaks(s.results), `vault_search ${mode}`);
  }
  const links = (await callTool(traumHandler, 'vault_links', { path: 'wiki/concepts/contract-first.md' })).structuredContent;
  assert.ok(!leaks(links), 'vault_links');
  const graph = (await callTool(traumHandler, 'vault_graph', { path: 'wiki/concepts/contract-first.md' })).structuredContent;
  assert.ok(!leaks(graph), 'vault_graph');
  // Gegenprobe: ohne denyPaths taucht das Journal als Backlink auf.
  assert.ok(leaks((await callTool(plainHandler, 'vault_links', { path: 'wiki/concepts/contract-first.md' })).structuredContent));
});

test('Traum-Handler mit Wächter: vault_create nach wiki/sources und Journal-Lesen werden abgelehnt', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'vault-e2e-traum-'));
  try {
    const snapshots = createSnapshots({ dir: dataDir, vaultPath: root });
    snapshots.begin('2026-12-18-0300');
    const guarded = guardTraumEditor(createEditor({ vaultPath: root, index }), { index, vaultPath: root, runId: '2026-12-18-0300', today: '2026-12-18', snapshots });
    const handler = createVaultMcpHandler({
      index, capture: null, editor: guarded, journal: null, documents: null, policy: compilePolicy({}),
      verifyToken: (token) => principals.get(token), allowSensitive: false, allowCreate: true, denyPaths: ['_System/journal/'],
    });
    const content = '---\ntype: source\ntitle: Q\nsummary: s\nstatus: draft\nconfidence: low\ntags: [t]\n---\n\n# Q\n';
    const r = await callTool(handler, 'vault_create', { folder: 'wiki/sources', name: 'Quelle', content });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /Traum nicht freigegeben/);
    assert.ok(!readdirSync(join(root, 'wiki')).includes('sources'));
    const j = await callTool(handler, 'vault_read', { path: '_System/journal/arbeit/2026-01-04.md' });
    assert.equal(j.isError, true);
    assert.match(j.content[0].text, /gesperrt/);
    assert.deepEqual(snapshots.list()[0].files, 0);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

