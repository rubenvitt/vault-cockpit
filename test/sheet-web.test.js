import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/http/app.js';
import { createWebHttp } from '../src/web/http.js';
import { createCookieSigner } from '../src/web/session.js';
import { createSettingsStore } from '../src/cockpit/settings.js';
import { createTokenStore } from '../src/cockpit/tokens.js';
import { ActionError } from '../src/cockpit/actions.js';
import { sheetRoutes } from '../src/sheet/http.js';

const quiet = { info() {}, warn() {}, error() {} };
const SECRET = 'x'.repeat(40);
const ORIGIN = 'https://vault.test';

test('sheet routes: need a session and CSRF, pass fields on, keep error codes', async () => {
  const calls = [];
  const sheets = {
    today: async (date) => (calls.push(['today', date]), { date: '2026-02-10' }),
    submit: async (x) => {
      calls.push(['submit', x]);
      throw new ActionError('Der Bogen ist schon abgeschickt', 409);
    },
    create: async (x) => (calls.push(['create', x]), { id: 's' }),
  };
  const webHttp = createWebHttp({
    cockpit: { week: async () => null }, settings: createSettingsStore({ defaults: { tz: 'Europe/Berlin' }, logger: quiet }), tokens: createTokenStore({ logger: quiet }),
    sheets: sheetRoutes({ sheets }), oidc: {}, sessionSecret: SECRET, publicUrl: ORIGIN, allowedSubjects: ['u'], logger: quiet,
  });
  const app = createApp({
    config: { publicUrl: ORIGIN, resource: `${ORIGIN}/mcp`, issuer: 'https://id.test', supportedScopes: [], allowedHosts: ['vault.test'], trustProxy: true },
    verifyToken: async () => { throw new Error('nicht benutzt'); }, mcpHandler: async () => {}, webHttp, logger: quiet,
  });
  app.listen(0, '127.0.0.1');
  await new Promise((res) => app.once('listening', res));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const t = Math.floor(Date.now() / 1000);
    const cookie = `vc_session=${createCookieSigner(SECRET).seal({ sub: 'u', sid: 's1', gen: 0, iat: t, seen: t, exp: t + 3600 })}`;
    const headers = { 'x-forwarded-host': 'vault.test', accept: 'application/json' };
    assert.equal((await fetch(`${base}/api/blatt`, { headers })).status, 401);
    assert.equal((await fetch(`${base}/api/blatt?datum=2026-02-10`, { headers: { ...headers, cookie } })).status, 200);
    assert.deepEqual(calls.pop(), ['today', '2026-02-10']);
    const post = (path, form, extra = {}) => fetch(base + path, { method: 'POST', headers: { ...headers, cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(form) });
    assert.equal((await post('/aktion/blatt/absenden', { id: 'x' })).status, 403);
    assert.equal(calls.length, 0);
    const html = await fetch(`${base}/einstellungen`, { headers: { 'x-forwarded-host': 'vault.test', cookie } });
    const csrf = (await html.text()).match(/name="csrf" value="([^"]+)"/)[1];
    const jar = `${cookie}; ${html.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')}`;
    const res = await post('/aktion/blatt/absenden', { csrf, id: 'x', fassung: '1', sendung: 'abcdefgh', antworten: '{"a":{}}' }, { cookie: jar });
    assert.equal(res.status, 409);
    assert.deepEqual(calls.pop()[1], { id: 'x', revision: '1', answers: { a: {} }, sendId: 'abcdefgh' });
    assert.equal((await post('/aktion/blatt/absenden', { csrf, antworten: '[1]' }, { cookie: jar })).status, 400);
    assert.equal((await post('/aktion/blatt/erstellen', { csrf, datum: '2026-02-10', art: 'plan', frei: '0' }, { cookie: jar })).status, 200);
    assert.deepEqual(calls.pop()[1], { date: '2026-02-10', kind: 'plan', free: false, renew: false });
  } finally {
    app.close();
  }
});
