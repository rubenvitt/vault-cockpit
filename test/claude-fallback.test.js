import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createClaudeWriter } from '../src/lesen/claude.js';

const ACCESS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
const OK = [{ type: 'result', is_error: false, structured_output: { ok: true } }];
// Form wie von der CLI 2.1.309 bei erreichtem Limit.
const LIMIT = [
  { type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your session limit" }] } },
  { type: 'result', is_error: true, api_error_status: 429, result: "You've hit your session limit" },
];
const AUTH = [
  { type: 'assistant', error: 'authentication_failed', message: { content: [] } },
  { type: 'result', is_error: true, api_error_status: 401, result: 'Invalid token' },
];

/** Schreibauftrag gegen eine falsche CLI; `runs` sind ihre Ausgaben der Reihe nach. */
function setup(runs, options = {}) {
  const calls = [];
  const warnings = [];
  const run = (command, args, { cwd, env }) => {
    const events = runs[calls.length];
    const call = { cwd, access: Object.fromEntries(ACCESS.filter((k) => k in env).map((k) => [k, env[k]])), input: '' };
    calls.push(call);
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
    child.stdin.on('data', (b) => (call.input += b));
    child.stdin.on('end', () => {
      child.stdout.end(events.map((e) => JSON.stringify(e)).join('\n'));
      setImmediate(() => child.emit('close', events.at(-1).is_error ? 1 : 0));
    });
    return child;
  };
  const writer = createClaudeWriter({ token: 'abo', apiKey: () => 'key', run, logger: { info() {}, warn: (m) => warnings.push(m) }, ...options });
  return { calls, warnings, write: () => writer.write({ system: 'S', prompt: 'P', input: 'I', schema: {} }) };
}

test('Abo-Limit erreicht: derselbe Auftrag läuft einmal mit dem API-Key, je Versuch nur ein Zugang', async (t) => {
  const before = Object.fromEntries(ACCESS.map((k) => [k, process.env[k]]));
  t.after(() => ACCESS.forEach((k) => (before[k] === undefined ? delete process.env[k] : (process.env[k] = before[k]))));
  for (const k of ACCESS) process.env[k] = 'aus-der-umgebung';
  const s = setup([LIMIT, OK]);
  assert.deepEqual(await s.write(), { ok: true });
  assert.deepEqual(s.calls.map((c) => c.access), [{ CLAUDE_CODE_OAUTH_TOKEN: 'abo' }, { ANTHROPIC_API_KEY: 'key' }]);
  assert.deepEqual(s.calls.map((c) => c.input), ['I', 'I']);
  assert.notEqual(s.calls[0].cwd, s.calls[1].cwd);
  assert.match(s.warnings.join(), /session limit – weiter mit dem API-Key/);
});

test('Ohne Limit bleibt es beim Abo: Erfolg, anderer Fehler, kein API-Key', async () => {
  const ok = setup([[LIMIT[0], ...OK]]);
  await ok.write();
  assert.equal(ok.calls.length, 1, 'Erfolg trotz zwischenzeitlichem Limit');
  const auth = setup([AUTH]);
  await assert.rejects(auth.write(), /Invalid token/);
  assert.equal(auth.calls.length, 1);
  const noKey = setup([LIMIT], { apiKey: () => null });
  await assert.rejects(noKey.write(), /session limit/);
  assert.equal(noKey.calls.length, 1);
});

test('Auch der API-Key am Limit: Fehler, kein dritter Versuch', async () => {
  const s = setup([LIMIT, LIMIT]);
  await assert.rejects(s.write(), /session limit/);
  assert.equal(s.calls.length, 2);
});
