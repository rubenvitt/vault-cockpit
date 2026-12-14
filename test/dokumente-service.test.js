import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openIndex, buildIndex } from '../src/vault/index.js';
import { createEditor } from '../src/vault/edit.js';
import { compilePolicy } from '../src/vault/policy.js';
import { createSecretBox } from '../src/cockpit/secret-box.js';
import { createKeyring } from '../src/dokumente/keyring.js';
import { createDocumentStore } from '../src/dokumente/store.js';
import { createDocumentService } from '../src/dokumente/service.js';
import { generateKeyPair, wrapWithPrf, wrapWithRecovery, decryptWith, toB64url, newRecoveryCode } from '../src/dokumente/crypto.js';
import { makePdf } from './fixtures/make-pdf.js';

const PUBLIC_URL = 'https://cockpit.example';
const NOW = new Date('2026-12-14T10:00:00Z');
const b64 = (n) => toB64url(crypto.getRandomValues(new Uint8Array(n)));
const quiet = { warn() {} };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f5c2b50000000049454e44ae426082', 'hex');

async function readyKeyring() {
  const { publicJwk, privatePkcs8 } = await generateKeyPair();
  const keyring = createKeyring({});
  keyring.setup({
    publicKey: publicJwk,
    wraps: [
      { kind: 'passkey', label: 'Test', credentialId: b64(16), prfSalt: b64(32), ...(await wrapWithPrf(privatePkcs8, crypto.getRandomValues(new Uint8Array(32)))) },
      { kind: 'recovery', ...(await wrapWithRecovery(privatePkcs8, newRecoveryCode())) },
    ],
  });
  return { keyring, privatePkcs8 };
}

/** Zunder-Attrappe: zeichnet Aufrufe auf, kennt client_ref wie der echte Server. */
function fakeZunder({ areas = [{ id: 'a1', name: 'Arbeitnehmer', projects: [] }], fail = null } = {}) {
  const calls = [];
  const byRef = new Map();
  let n = 0;
  return {
    calls,
    async listStructure() {
      return areas;
    },
    async createTask(args) {
      calls.push(args);
      if (fail?.(args)) throw new Error('Zunder antwortet mit HTTP 500');
      if (byRef.has(args.clientRef)) return { ...byRef.get(args.clientRef), existing: true };
      n += 1;
      const task = { id: `t${n}`, ref: `ADM-${n}`, url: `https://zunder.example/#/aufgabe/t${n}` };
      byRef.set(args.clientRef, task);
      return task;
    },
  };
}

async function setup({ keyring: withKeyring = true, zunder = fakeZunder(), policy = compilePolicy({ sensitive: { 'privat/Geheim': 'geheim' }, readwise: 'readwise' }) } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'vc-dok-vault-'));
  mkdirSync(join(root, 'Bereiche/Arbeitnehmer'), { recursive: true });
  writeFileSync(join(root, 'Bereiche/Arbeitnehmer/Übersicht.md'), '# Arbeitnehmer\n');
  let index;
  buildIndex({ vaultPath: root, dbPath: ':memory:', policy, logger: quiet, persist: (db, vp) => (index = openIndex(db, { vaultPath: vp, policy })) });
  const editor = createEditor({ vaultPath: root, index });
  const ring = withKeyring ? await readyKeyring() : { keyring: createKeyring({}), privatePkcs8: null };
  const dir = mkdtempSync(join(tmpdir(), 'vc-dok-data-'));
  const store = createDocumentStore({ dir, secretBox: createSecretBox('s'.repeat(40)), keyring: ring.keyring, now: () => NOW });
  const service = createDocumentService({ store, keyring: ring.keyring, editor, policy, index, zunder: () => zunder, publicUrl: PUBLIC_URL, now: () => NOW, logger: quiet });
  return { root, dir, index, editor, store, service, zunder, ...ring };
}

const leasing = {
  title: 'Leasingvertrag Dienstwagen',
  folder: 'Bereiche/Arbeitnehmer/Dokumente',
  category: 'vertrag',
  area: 'arbeitnehmer',
  fields: { vertragspartner: 'ALD Automotive', km_pro_jahr: 25000, gueltig_bis: '2028-03-31' },
  summary: '- Laufzeit 36 Monate\n- 25 000 km pro Jahr, Mehr-km 0,08 €',
  deadlines: [
    { date: '2027-12-31', title: 'Kündigungsfrist Leasing', lead_days: 30 },
    { date: '2027-04-01', title: 'Führerscheinkontrolle', repeat: 'jaehrlich' },
  ],
  tags: ['auto'],
};

test('Dokumente-Dienst: Eingang auflisten und Text lesen', async () => {
  const { store, service } = await setup();
  const meta = store.addToInbox({ name: 'Leasing.pdf', type: 'application/pdf', data: makePdf(['Leasing 25000 km']) });
  const inbox = service.inbox();
  assert.equal(inbox.keyring, true);
  assert.equal(inbox.count, 1);
  assert.equal(inbox.items[0].id, meta.id);
  assert.equal(inbox.items[0].age_days, 0);
  assert.equal(inbox.items[0].expires, '2026-12-28T10:00:00.000Z');
  const read = await service.read(meta.id);
  assert.match(read.text, /25000 km/);
  assert.equal(read.next, null);
  await assert.rejects(service.read('../x'), /Ungültige Dokument-ID/);
});

test('Dokumente-Dienst: Bild als Bildinhalt, Scan mit Hinweis', async () => {
  const { store, service } = await setup();
  const img = store.addToInbox({ name: 'Foto.png', type: 'image/png', data: PNG });
  const r = await service.read(img.id);
  assert.deepEqual(r.image, { data: PNG.toString('base64'), mimeType: 'image/png' });
  const scan = store.addToInbox({ name: 'Scan.pdf', type: 'application/pdf', data: makePdf(['']) });
  const s = await service.read(scan.id);
  assert.match(s.hint, /Gescanntes PDF/);
});

test('Dokumente-Dienst: einsortieren verschlüsselt, legt Notiz und Zunder-Aufgaben an', async () => {
  const { root, dir, store, service, zunder, privatePkcs8, index } = await setup();
  const meta = store.addToInbox({ name: 'Leasing.txt', type: 'text/plain', data: Buffer.from('Leasing geheim') });
  const r = await service.file(meta.id, leasing);
  assert.equal(r.path, 'Bereiche/Arbeitnehmer/Dokumente/Leasingvertrag Dienstwagen.md');
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.tasks.map((t) => [t.ref, t.due, t.title]), [
    ['ADM-1', '2027-12-01', 'Kündigungsfrist Leasing – Leasingvertrag Dienstwagen'],
    ['ADM-2', '2027-04-01', 'Führerscheinkontrolle – Leasingvertrag Dienstwagen'],
  ]);

  // Zunder: clientRef, Bereich, Wiederholung, Link zur Notiz.
  assert.equal(zunder.calls[0].clientRef, `dokument:${meta.id}:1`);
  assert.equal(zunder.calls[1].clientRef, `dokument:${meta.id}:2`);
  assert.deepEqual(zunder.calls[0].location, { kind: 'area', id: 'a1' });
  assert.equal(zunder.calls[0].recurrence, null);
  assert.deepEqual(zunder.calls[1].recurrence, { every: 1, unit: 'year', from: 'due' });
  assert.deepEqual(zunder.calls[0].vaultLinks, [r.path]);
  assert.match(zunder.calls[0].description, /\[\[Bereiche\/Arbeitnehmer\/Dokumente\/Leasingvertrag Dienstwagen\]\]/);
  assert.match(zunder.calls[0].description, new RegExp(`/dokumente#${meta.id}`));

  // Notiz mit Kennungen.
  const note = readFileSync(join(root, r.path), 'utf8');
  assert.match(note, /^---\ntype: dokument\ntitle: Leasingvertrag Dienstwagen\n/);
  assert.match(note, /km_pro_jahr: 25000\n/);
  assert.match(note, /  - datum: 2027-12-31\n    titel: Kündigungsfrist Leasing\n    aufgabe: ADM-1\n/);
  assert.match(note, /    wiederholung: jaehrlich\n    aufgabe: ADM-2\n/);
  assert.match(note, /tags: \[dokument, auto\]\nerfasst: 2026-12-14\n/);
  assert.match(note, /Mehr-km 0,08 €/);
  assert.equal(index.getNote(r.path).type, 'dokument');

  // Eingang leer, Original nur verschlüsselt.
  assert.deepEqual(store.listInbox(), []);
  const raw = readFileSync(join(dir, 'ablage', `${meta.id}.vcdok`));
  assert.ok(!raw.toString('latin1').includes('geheim'));
  const { bytes } = await decryptWith(privatePkcs8, raw);
  assert.equal(Buffer.from(bytes).toString(), 'Leasing geheim');

  // Ein zweites Mal geht nicht.
  await assert.rejects(service.file(meta.id, leasing), /schon einsortiert/);

  // Gleicher Titel → „(2)“.
  const second = store.addToInbox({ name: 'b.txt', type: 'text/plain', data: Buffer.from('b') });
  const r2 = await service.file(second.id, { ...leasing, deadlines: [] });
  assert.equal(r2.path, 'Bereiche/Arbeitnehmer/Dokumente/Leasingvertrag Dienstwagen (2).md');
  assert.ok(existsSync(join(root, r2.path)));
});

test('Dokumente-Dienst: ohne Schlüsselbund passiert nichts', async () => {
  const { root, store, service, zunder } = await setup({ keyring: false });
  const meta = store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  await assert.rejects(service.file(meta.id, leasing), (err) => err.code === 'NO_KEYRING' && /Passkey einrichten/.test(err.message));
  assert.equal(store.listInbox().length, 1);
  assert.equal(zunder.calls.length, 0);
  assert.ok(!existsSync(join(root, 'Bereiche/Arbeitnehmer/Dokumente')));
});

test('Dokumente-Dienst: ungültige Eingaben und verbotene Ordner vor jeder Wirkung', async () => {
  const { root, store, service } = await setup();
  const meta = store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  const cases = [
    [{ folder: 'privat/Geheim' }, /keine Dokument-Notiz.*vertraulich/],
    [{ folder: 'readwise/x' }, /Readwise/],
    [{ folder: '../raus' }, /kein gültiger Ordner/],
    [{ title: '' }, /Der Titel fehlt/],
    [{ title: 'a\nb' }, /Zeilenumbrüche/],
    [{ category: undefined }, /Die Kategorie fehlt/],
    [{ fields: { type: 'x' } }, /reserviert/],
    [{ fields: { 'Groß': 'x' } }, /ungültig/],
    [{ fields: { a: [1] } }, /nur Text/],
    [{ deadlines: [{ date: '31.12.2027', title: 'x' }] }, /kein gültiges Datum/],
    [{ deadlines: [{ date: '2027-12-31', title: 'x', lead_days: -1 }] }, /lead_days/],
    [{ deadlines: [{ date: '2027-12-31', title: 'x', repeat: 'woechentlich' }] }, /repeat/],
    [{ tags: ['a b'] }, /Tag/],
    [{ replaces: 'a]]b' }, /Verweis/],
  ];
  for (const [patch, re] of cases) {
    await assert.rejects(service.file(meta.id, { ...leasing, ...patch }), re, JSON.stringify(patch));
  }
  assert.equal(store.listInbox().length, 1);
  assert.ok(!existsSync(join(root, 'Bereiche/Arbeitnehmer/Dokumente')));
  await assert.rejects(service.file('0'.repeat(32), leasing), /Kein Upload/);
});

test('Dokumente-Dienst: ohne Zunder Notiz trotzdem, Zunder-Fehler als Hinweis', async () => {
  const none = await setup({ zunder: null });
  const a = none.store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  const r = await none.service.file(a.id, leasing);
  assert.deepEqual(r.tasks, []);
  assert.match(r.warnings[0], /Zunder ist nicht eingerichtet/);
  assert.match(readFileSync(join(none.root, r.path), 'utf8'), /  - datum: 2027-12-31\n    titel: Kündigungsfrist Leasing\n  - datum/);

  const flaky = await setup({ zunder: fakeZunder({ areas: [], fail: (args) => args.clientRef.endsWith(':1') }) });
  const b = flaky.store.addToInbox({ name: 'b.txt', type: 'text/plain', data: Buffer.from('x') });
  const r2 = await flaky.service.file(b.id, leasing);
  assert.equal(r2.tasks.length, 1);
  assert.equal(r2.tasks[0].ref, 'ADM-1');
  assert.match(r2.warnings.join('\n'), /keinen Bereich „arbeitnehmer“/);
  assert.match(r2.warnings.join('\n'), /Kündigungsfrist Leasing“: keine Zunder-Aufgabe \(Zunder antwortet mit HTTP 500\)/);
  assert.equal(flaky.zunder.calls[1].location, null);
  const note = readFileSync(join(flaky.root, r2.path), 'utf8');
  assert.match(note, /titel: Führerscheinkontrolle\n    wiederholung: jaehrlich\n    aufgabe: ADM-1\n/);
  assert.doesNotMatch(note, /titel: Kündigungsfrist Leasing\n    aufgabe/);
});

test('Dokumente-Dienst: scheitert die Notiz, bleibt das Original und die ID steht in der Meldung', async () => {
  const ctx = await setup();
  const meta = ctx.store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  const create = ctx.editor.create;
  ctx.editor.create = () => {
    throw new Error('Platte voll');
  };
  await assert.rejects(ctx.service.file(meta.id, leasing), (err) => err.message.includes(meta.id) && /Platte voll/.test(err.message));
  assert.ok(ctx.store.hasSealed(meta.id));
  assert.deepEqual(ctx.store.listInbox(), []);
  ctx.editor.create = create;
  const r = await ctx.service.file(meta.id, leasing);
  assert.equal(r.path, 'Bereiche/Arbeitnehmer/Dokumente/Leasingvertrag Dienstwagen.md');
});

test('Dokumente-Dienst: verwerfen', async () => {
  const { store, service } = await setup();
  const meta = store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  assert.deepEqual(service.discard(meta.id), { id: meta.id, discarded: true });
  assert.deepEqual(store.listInbox(), []);
  assert.throws(() => service.discard(meta.id), /Kein Upload/);
});

test('Dokumente-Dienst: Fristen sortiert, gefiltert, Wiederkehrende mit nächstem Termin', async () => {
  const { root, index, store, service } = await setup({ zunder: null });
  const a = store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  await service.file(a.id, {
    ...leasing,
    deadlines: [
      { date: '2027-12-31', title: 'Kündigung' },
      { date: '2026-01-10', title: 'Vorbei' },
      { date: '2025-03-01', title: 'TÜV', repeat: 'jaehrlich' },
    ],
  });
  const b = store.addToInbox({ name: 'b.txt', type: 'text/plain', data: Buffer.from('y') });
  await service.file(b.id, { ...leasing, title: 'Gehaltsnachweis', category: 'gehalt', deadlines: [{ date: '2026-12-20', title: 'Abgabe' }] });
  // Eine fremde Notiz mit fristen zählt nicht.
  writeFileSync(join(root, 'Bereiche/andere.md'), '---\ntype: notiz\nfristen:\n  - datum: 2026-12-15\n    titel: X\n---\n');
  index.refresh('Bereiche/andere.md');

  const all = service.deadlines();
  assert.equal(all.today, '2026-12-14');
  assert.deepEqual(all.deadlines.map((d) => [d.date, d.title, d.document]), [
    ['2026-12-20', 'Abgabe', 'Gehaltsnachweis'],
    ['2027-03-01', 'TÜV', 'Leasingvertrag Dienstwagen'],
    ['2027-12-31', 'Kündigung', 'Leasingvertrag Dienstwagen'],
  ]);
  assert.equal(all.deadlines[0].note, 'Bereiche/Arbeitnehmer/Dokumente/Gehaltsnachweis.md');
  assert.equal(all.deadlines[1].repeat, 'jaehrlich');
  assert.deepEqual(service.deadlines({ until: '2027-03-01' }).deadlines.map((d) => d.title), ['Abgabe', 'TÜV']);
  assert.throws(() => service.deadlines({ until: 'morgen' }), /kein gültiges Datum/);
  assert.ok(readdirSync(join(root, 'Bereiche/Arbeitnehmer/Dokumente')).length === 2);
});

test('Dokumente-Dienst: direkt verschlüsseln ohne Eingang, Notiz ohne Kerninfos', async () => {
  const { root, store, service, privatePkcs8 } = await setup({ zunder: null });
  const r = await service.fileDirect({ name: 'pass.txt', type: 'text/plain', data: Buffer.from('GEHEIM-DIREKT'), title: 'Reisepass', folder: 'Bereiche/Arbeitnehmer/Dokumente' });
  assert.match(r.id, /^[0-9a-f]{32}$/);
  assert.equal(r.path, 'Bereiche/Arbeitnehmer/Dokumente/Reisepass.md');
  assert.equal(store.listInbox().length, 0, 'nichts im Eingang');
  const sealed = store.readSealed(r.id);
  assert.ok(!sealed.includes('GEHEIM-DIREKT'));
  const { bytes } = await decryptWith(privatePkcs8, sealed);
  assert.equal(Buffer.from(bytes).toString(), 'GEHEIM-DIREKT');
  const note = readFileSync(join(root, r.path), 'utf8');
  assert.match(note, /type: dokument/);
  assert.match(note, /kategorie: sonstiges/);
  assert.match(note, new RegExp(`dokument_id: "?${r.id}"?\n`));

  // Abgelegte Dokumente für die Seite: Titel, Kategorie, ob das Original da ist.
  const list = service.filed();
  assert.deepEqual(list.map((d) => [d.id, d.title, d.category, d.path, d.sealed, d.next]), [[r.id, 'Reisepass', 'sonstiges', r.path, true, null]]);

  // Ordner und Titel werden vor dem Verschlüsseln geprüft.
  await assert.rejects(service.fileDirect({ name: 'x.txt', type: 'text/plain', data: Buffer.from('x'), title: '', folder: 'Dokumente' }), /Titel fehlt/);
  await assert.rejects(service.fileDirect({ name: 'x.txt', type: 'text/plain', data: Buffer.from('x'), title: 'X', folder: 'privat/Geheim' }), /keine Dokument-Notiz/);
  await assert.rejects(service.fileDirect({ name: 'x.exe', type: 'application/x-msdownload', data: Buffer.from('MZ'), title: 'X', folder: 'Dokumente' }), /Dateityp/);
  assert.equal(readdirSync(join(root, 'Bereiche/Arbeitnehmer/Dokumente')).length, 1);
});

test('Dokumente-Dienst: direkt verschlüsseln braucht den Schlüsselbund', async () => {
  const { service } = await setup({ keyring: false });
  await assert.rejects(service.fileDirect({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x'), title: 'A', folder: 'Dokumente' }), /Passkey einrichten/);
});

test('Dokumente-Dienst: direkt verschlüsseln, Notiz scheitert → Original wieder gelöscht', async () => {
  const { dir, editor, store, service } = await setup({ zunder: null });
  editor.create = () => {
    throw new Error('Platte voll');
  };
  await assert.rejects(
    service.fileDirect({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x'), title: 'Reisepass', folder: 'Bereiche/Arbeitnehmer/Dokumente' }),
    (err) => err.status === 500 && /Notiz.*nicht angelegt.*Platte voll/.test(err.message) && !/dokument_einsortieren|[0-9a-f]{32}/.test(err.message),
  );
  const ablage = join(dir, 'ablage');
  assert.deepEqual(existsSync(ablage) ? readdirSync(ablage) : [], [], 'kein verwaistes Original');
  assert.deepEqual(store.listInbox(), []);
});

test('Dokumente-Dienst: abgelegte Dokumente mit nächster Frist', async () => {
  const { store, service } = await setup({ zunder: null });
  const a = store.addToInbox({ name: 'a.txt', type: 'text/plain', data: Buffer.from('x') });
  await service.file(a.id, { ...leasing, deadlines: [{ date: '2027-12-31', title: 'Kündigung' }, { date: '2027-03-01', title: 'TÜV' }] });
  const [d] = service.filed();
  assert.equal(d.title, 'Leasingvertrag Dienstwagen');
  assert.equal(d.category, 'vertrag');
  assert.deepEqual(d.next, { date: '2027-03-01', title: 'TÜV' });
});
