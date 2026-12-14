import { ActionError } from '../cockpit/actions.js';
import { esc, head, appHeader, assets } from '../web/layout.js';
import { hidden, flashToast } from '../web/render.js';
import { DocumentError, MAX_DOCUMENT, INBOX_DAYS, ALLOWED_TYPES, isDocumentId } from './store.js';
import { KeyringError } from './keyring.js';

/**
 * Dokumente im Web-Cockpit (VCP-154), eingebunden in src/web/http.js wie die
 * Routen aus src/lesen/http.js (Sitzung, CSRF, Meldungen kommen von dort):
 *
 * - `pages['/dokumente']`: Einrichten (ohne Schlüsselbund), Hochladen, Eingang,
 *   Ablage und Schlüssel. Alles mit Passkey (Einrichten, Entsperren, Öffnen)
 *   macht `/static/dokumente.js` im Browser; der private Schlüssel verlässt den
 *   Browser nie.
 * - `actions`: `/aktion/dokumente/hochladen` (`multipart/form-data`, Feld
 *   `datei`; mit `direkt=1` ohne Eingang verschlüsselt, Notiz mit `titel` in
 *   `ordner`) und `/aktion/dokumente/verwerfen` (`id`).
 * - `uploads`: Größenlimit der Upload-Aktion.
 * - `api`: JSON und Chiffrat für `/static/dokumente.js`. src/web/http.js prüft
 *   vorher Sitzung und bei allem außer GET gleiche Herkunft, CSRF-Kopfzeile
 *   `x-csrf-token` und JSON-Body:
 *   `GET /dokumente/schluessel` (öffentlicher Schlüssel und alle Wraps; die
 *   Chiffrate sind ohne Passkey oder Wiederherstellungsschlüssel wertlos),
 *   `POST /dokumente/schluessel` (Einrichten), `POST /dokumente/schluessel/passkey`,
 *   `DELETE /dokumente/schluessel/<id>`, `GET /dokumente/datei/<id>` (Umschlag-Bytes).
 */

export const PAGE = '/dokumente';
export const DEFAULT_FOLDER = 'Dokumente';
const UPLOAD = '/aktion/dokumente/hochladen';
const DISCARD = '/aktion/dokumente/verwerfen';
const KEYRING = '/dokumente/schluessel';
const FILE_PREFIX = '/dokumente/datei/';
const DAY = 86400000;

/** Öffentliche Sicht auf den Schlüsselbund (alles, was der Browser zum Entsperren braucht). */
export function keyringInfo(data) {
  if (!data) return null;
  const passkeys = data.wraps
    .filter((w) => w.kind === 'passkey')
    .map(({ id, label, credentialId, prfSalt, salt, iv, ct, created }) => ({ id, label, credentialId, prfSalt, salt, iv, ct, created }));
  const r = data.wraps.find((w) => w.kind === 'recovery');
  const recovery = r ? { id: r.id, salt: r.salt, iterations: r.iterations, iv: r.iv, ct: r.ct, created: r.created } : null;
  return { publicKey: data.publicKey, created: data.created, passkeys, recovery };
}

const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const TYPE_LABEL = { 'application/pdf': 'PDF', 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/heic': 'HEIC', 'image/webp': 'WebP', 'text/plain': 'Text' };

export function documentRoutes({ documents, store, keyring, logger = console, now = () => new Date() }) {
  const asAction = async (run) => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof DocumentError || err instanceof KeyringError) throw new ActionError(err.message, err.status ?? 400);
      throw err;
    }
  };

  function render(ctx) {
    const data = keyring.get();
    const ready = Boolean(data);
    const tz = ctx.tz || 'Europe/Berlin';
    const date = (iso) => new Date(iso).toLocaleDateString('de-DE', { timeZone: tz, day: 'numeric', month: 'numeric', year: 'numeric' });
    const fields = () => hidden({ csrf: ctx.write.csrf, back: ctx.write.back });
    const t = now().getTime();

    const setup = ready
      ? ''
      : `<section id="einrichten" class="dok-einrichten">
  <h2>Einrichten</h2>
  <p>Die Originale liegen nach dem Einsortieren nur verschlüsselt auf dem Server. Den Schlüssel dazu hält dein <b>Passkey</b>: Er muss die Schlüsselableitung <b>PRF</b> können (iCloud-Schlüsselbund ab iOS 18 bzw. macOS 15, Google-Passwortmanager, aktuelle YubiKeys).</p>
  <ul class="dok-punkte">
    <li>Beim Einrichten entsteht ein <b>Wiederherstellungsschlüssel</b>. Er wird genau einmal angezeigt: ausdrucken oder sicher notieren.</li>
    <li>Richte danach mindestens einen <b>zweiten Passkey</b> ein, etwa einen YubiKey.</li>
    <li>Sind alle Passkeys und der Wiederherstellungsschlüssel weg, sind die Originale verloren. Niemand kann sie dann noch öffnen, auch der Server nicht.</li>
  </ul>
  <div class="dok-zeile" data-dok-setup>
    <label class="dok-feld">Name des Passkeys<input name="label" maxlength="60" value="Dieses Gerät" data-dok-label autocomplete="off"></label>
    <button type="button" class="btn primary" data-dok-action="setup">Passkey einrichten</button>
  </div>
  <div class="dok-recovery" data-dok-recovery hidden>
    <h3>Dein Wiederherstellungsschlüssel</h3>
    <p>Damit öffnest du die Dokumente ohne Passkey. Er wird nicht noch einmal angezeigt und liegt nirgends auf dem Server.</p>
    <p class="dok-code"><code data-dok-code></code></p>
    <label class="checkline"><input type="checkbox" data-dok-confirm> Ich habe den Wiederherstellungsschlüssel ausgedruckt oder sicher notiert</label>
    <p><button type="button" class="btn primary" data-dok-action="setup-save" disabled>Schlüsselbund speichern</button></p>
  </div>
  <noscript><p class="problem">Einrichten, Entsperren und Öffnen brauchen JavaScript.</p></noscript>
</section>`;

    const accept = [...ALLOWED_TYPES, '.pdf', '.jpg', '.jpeg', '.png', '.heic', '.webp', '.txt'].join(',');
    const uploadForm = `<section id="hochladen">
  <h2>Hochladen</h2>
  <form method="post" action="${UPLOAD}" enctype="multipart/form-data" class="dok-upload">
    ${fields()}
    <label class="dok-feld">Datei <span class="meta">PDF, JPEG, PNG, HEIC, WebP oder Text, höchstens ${MAX_DOCUMENT / 1024 / 1024} MB</span><input type="file" name="datei" accept="${esc(accept)}" required></label>
    <label class="checkline"><input type="checkbox" name="direkt" value="1"${ready ? '' : ' disabled'}> Ohne Auswertung direkt verschlüsseln${ready ? '' : ' <span class="meta">(geht erst nach dem Einrichten)</span>'}</label>
    <div class="dok-direkt">
      <label class="dok-feld">Titel <span class="meta">nur beim direkten Verschlüsseln</span><input name="titel" maxlength="200" autocomplete="off"></label>
      <label class="dok-feld">Ordner im Vault<input name="ordner" maxlength="300" value="${esc(DEFAULT_FOLDER)}" autocomplete="off"></label>
    </div>
    <p><button type="submit" class="btn primary">Hochladen</button></p>
  </form>
  <p class="meta">Ohne Haken kommt die Datei in den Eingang, Claude liest sie und schreibt eine Notiz mit den Kerninfos. Mit Haken wird sie sofort verschlüsselt; die Notiz hat dann nur den Titel.</p>
</section>`;

    const inbox = documents.inbox();
    const inboxItems = inbox.items
      .map((m) => {
        const left = m.expires ? Math.max(0, Math.ceil((Date.parse(m.expires) - t) / DAY)) : null;
        return `<li class="dok-item">
      <span class="dok-name">${esc(m.name)} <span class="pill">${esc(TYPE_LABEL[m.type] ?? m.type)}</span><span class="meta">${esc(size(m.size))} · hochgeladen am ${esc(date(m.uploaded))}${left != null ? ` · ${left === 1 ? 'noch 1 Tag' : `noch ${left} Tage`}` : ''}</span></span>
      <form method="post" action="${DISCARD}">${fields()}<input type="hidden" name="id" value="${esc(m.id)}"><button type="submit" class="btn quiet danger">Verwerfen</button></form>
    </li>`;
      })
      .join('');
    const inboxSection = `<section id="eingang">
  <h2>Eingang ${inbox.count ? `<span class="pill">${inbox.count}</span>` : ''}</h2>
  <p class="meta">Uploads bleiben auf dem Server lesbar, bis Claude sie einsortiert, höchstens ${INBOX_DAYS} Tage; dann werden sie gelöscht. Zum Einsortieren sag Claude: „Sortier meine Dokumente ein“.</p>
  ${inboxItems ? `<ul class="dok-liste">${inboxItems}</ul>` : '<p class="empty">Noch nichts im Eingang.</p>'}
</section>`;

    const filed = documents.filed();
    const filedItems = filed
      .map(
        (d) => `<li class="dok-item">
      <span class="dok-name"><a href="/notiz?pfad=${encodeURIComponent(d.path)}">${esc(d.title)}</a>${d.category ? ` <span class="pill">${esc(d.category)}</span>` : ''}<span class="meta">${d.next ? `Nächste Frist: ${esc(date(`${d.next.date}T12:00:00Z`))} · ${esc(d.next.title)}` : 'Keine Frist'}${d.sealed ? '' : ' · Original fehlt'}</span></span>
      ${d.sealed ? `<button type="button" class="btn" data-dok-open="${esc(d.id)}">Öffnen</button>` : ''}
    </li>`,
      )
      .join('');
    const filedSection = `<section id="ablage">
  <h2>Ablage ${filed.length ? `<span class="pill">${filed.length}</span>` : ''}</h2>
  ${filedItems ? `<ul class="dok-liste">${filedItems}</ul>` : '<p class="empty">Noch keine Dokumente abgelegt.</p>'}
  <div class="dok-geoeffnet" data-dok-opened hidden></div>
</section>`;

    let keys = '';
    if (ready) {
      const passkeys = data.wraps.filter((w) => w.kind === 'passkey');
      const recovery = data.wraps.find((w) => w.kind === 'recovery');
      const rows = passkeys
        .map(
          (w) => `<li class="dok-item" data-dok-wrap="${esc(w.id)}">
      <span class="dok-name">${esc(w.label)}<span class="meta">Passkey, angelegt am ${esc(date(w.created))}</span></span>
      <span class="dok-aktionen">${passkeys.length > 1 ? `<button type="button" class="btn quiet danger" data-dok-remove="${esc(w.id)}">Entfernen</button>
        <span class="dok-bestaetigen" data-dok-confirm-remove hidden>Wirklich entfernen? <button type="button" class="btn danger" data-dok-remove-yes="${esc(w.id)}">Entfernen</button> <button type="button" class="btn quiet" data-dok-remove-no>Abbrechen</button></span>` : '<span class="meta">letzter Passkey</span>'}</span>
    </li>`,
        )
        .join('');
      keys = `<section id="schluessel">
  <h2>Schlüssel</h2>
  <p class="meta">Jeder Passkey öffnet alle Dokumente. Ein zweiter (etwa ein YubiKey) schützt davor, alles mit einem Gerät zu verlieren.</p>
  <p class="dok-zustand"><span data-dok-locked>Gesperrt: Der Schlüssel wird erst beim Öffnen entsperrt und bleibt nur in dieser Seite.</span><span data-dok-unlocked hidden>Entsperrt, bis du die Seite verlässt. <button type="button" class="btn quiet" data-dok-action="lock">Sperren</button></span></p>
  <ul class="dok-liste">${rows}
    ${recovery ? `<li class="dok-item"><span class="dok-name">Wiederherstellungsschlüssel<span class="meta">angelegt am ${esc(date(recovery.created))}, nicht entfernbar</span></span></li>` : ''}
  </ul>
  <div class="dok-zeile">
    <label class="dok-feld">Name des neuen Passkeys<input maxlength="60" value="YubiKey" data-dok-new-label autocomplete="off"></label>
    <button type="button" class="btn" data-dok-action="add-passkey">Passkey hinzufügen</button>
  </div>
  <form class="dok-zeile" data-dok-recovery-form>
    <label class="dok-feld">Wiederherstellungsschlüssel<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-…" data-dok-code-input></label>
    <button type="submit" class="btn">Damit entsperren</button>
  </form>
</section>`;
    }

    return `<!doctype html>
<html lang="de">
${head('Dokumente', { scripts: [assets.dokumenteCrypto, assets.dokumente] })}
<body class="page-dokumente">
${appHeader({ current: 'einstellungen', user: ctx.user })}
<div class="page-head"><div><h1>Dokumente</h1><p class="meta">Verträge, Nachweise und Fristen. Die Originale liegen verschlüsselt; öffnen kannst nur du, mit deinem Passkey.</p></div></div>
<main class="dokumente" data-csrf="${esc(ctx.write.csrf)}" data-keyring="${ready ? '1' : '0'}">
<p class="dok-status" role="status" aria-live="polite" data-dok-status hidden></p>
${setup}
${uploadForm}
${inboxSection}
${filedSection}
${keys}
</main>
<div class="toasts" aria-live="polite">${flashToast(ctx.flash, { write: ctx.write, back: ctx.write.back })}</div>
</body>
</html>`;
  }

  const ok = (status, body) => ({ status, json: { ok: true, ...body } });
  const failed = (err) => {
    if (err instanceof KeyringError || err instanceof DocumentError) return { status: err.status ?? 400, json: { error: 'invalid', message: err.message } };
    throw err;
  };

  return {
    pages: {
      [PAGE]: async (ctx) => ({ html: render(ctx) }),
    },
    uploads: { [UPLOAD]: MAX_DOCUMENT + 64 * 1024 },
    actions: {
      async [UPLOAD](form, session) {
        const file = form.files?.get('datei');
        if (!file?.data?.length) throw new ActionError('Bitte eine Datei auswählen');
        if (form.get('direkt') === '1') {
          const title = (form.get('titel') ?? '').trim() || file.filename?.replace(/\.[^.]+$/, '') || '';
          const folder = (form.get('ordner') ?? '').trim() || DEFAULT_FOLDER;
          const r = await asAction(() => documents.fileDirect({ name: file.filename, type: file.type, data: file.data, title, folder }));
          logger.info?.(`Dokumente: direkt verschlüsselt ${r.id} → ${r.path} (${session.sub})`);
          return { message: `Verschlüsselt abgelegt: ${title} (${r.path})` };
        }
        const entry = await asAction(() => store.addToInbox({ name: file.filename, type: file.type, data: file.data, source: 'formular' }));
        logger.info?.(`Dokumente: ${entry.name} in den Eingang (${session.sub})`);
        return { message: `Im Eingang: ${entry.name}. Sag Claude: „Sortier meine Dokumente ein“.` };
      },
      async [DISCARD](form, session) {
        const id = form.get('id') ?? '';
        const name = store.listInbox().find((m) => m.id === id)?.name ?? id;
        await asAction(() => documents.discard(id));
        logger.info?.(`Dokumente: ${id} aus dem Eingang verworfen (${session.sub})`);
        return { message: `Verworfen: ${name}` };
      },
    },
    api: {
      matches: (path) => path === KEYRING || path.startsWith(`${KEYRING}/`) || path.startsWith(FILE_PREFIX),

      /** `{ status, json }` oder `{ status, bytes }`; Sitzung, Herkunft, CSRF und Body hat src/web/http.js geprüft. */
      async handle({ method, path, body, session }) {
        const notAllowed = { status: 405, json: { error: 'method_not_allowed', message: 'Diese Methode geht hier nicht.' } };
        try {
          if (path.startsWith(FILE_PREFIX)) {
            if (method !== 'GET') return notAllowed;
            const id = path.slice(FILE_PREFIX.length);
            if (!isDocumentId(id) || !store.hasSealed(id)) return { status: 404, json: { error: 'not_found', message: 'Kein verschlüsseltes Dokument mit dieser ID.' } };
            return { status: 200, bytes: store.readSealed(id) };
          }
          if (path === KEYRING) {
            if (method === 'GET') return ok(200, { keyring: keyringInfo(keyring.get()) });
            if (method !== 'POST') return notAllowed;
            const data = keyring.setup(body);
            logger.info?.(`Dokumente: Schlüsselbund eingerichtet (${session.sub})`);
            return ok(201, { message: 'Schlüsselbund eingerichtet. Richte jetzt einen zweiten Passkey ein, etwa einen YubiKey.', keyring: keyringInfo(data) });
          }
          if (path === `${KEYRING}/passkey`) {
            if (method !== 'POST') return notAllowed;
            const entry = keyring.addPasskey(body);
            logger.info?.(`Dokumente: Passkey „${entry.label}“ hinzugefügt (${session.sub})`);
            const { kind, ...passkey } = entry;
            return ok(201, { message: `Passkey „${entry.label}“ hinzugefügt.`, passkey });
          }
          if (method !== 'DELETE') return notAllowed;
          const id = path.slice(KEYRING.length + 1);
          const label = keyring.get()?.wraps.find((w) => w.id === id)?.label;
          keyring.removeWrap(id);
          logger.info?.(`Dokumente: Passkey „${label}“ entfernt (${session.sub})`);
          return ok(200, { message: `Passkey „${label}“ entfernt.` });
        } catch (err) {
          return failed(err);
        }
      },
    },
  };
}

/** Teile der Seite, die das Design-System nicht schon hat. */
export const DOKUMENTE_CSS = `
/* --- Dokumente --- */
.page-actions { display: flex; flex-wrap: wrap; gap: var(--s-2); }
main.dokumente { max-width: 880px; }
.page-dokumente .page-head { max-width: 880px; }
.dokumente section > .meta:first-of-type { margin: calc(-1 * var(--s-1)) 0 var(--s-4); max-width: 68ch; }
.dokumente h2 { display: flex; align-items: center; gap: var(--s-2); }
.dok-punkte { display: grid; gap: var(--s-2); margin: var(--s-3) 0 var(--s-4); padding-left: 1.2em; list-style: disc; }
.dok-zeile { display: flex; flex-wrap: wrap; align-items: end; gap: var(--s-3); margin-top: var(--s-4); }
.dok-feld { display: flex; flex-direction: column; gap: 6px; font-size: 14px; font-weight: 500; flex: 1; min-width: 200px; }
.dok-feld .meta { font-weight: 400; }
.dok-upload { display: grid; gap: var(--s-3); margin: 0; }
.dok-upload p { margin: 0; }
.dok-upload + .meta { margin-top: var(--s-3); }
.dok-direkt { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: var(--s-3); }
.dok-upload:not(:has(input[name=direkt]:checked)) .dok-direkt { display: none; }
.dokumente label.checkline { display: flex; align-items: center; gap: var(--s-2); color: var(--text-2); font-size: 14px; }
.dok-liste { display: grid; }
.dok-item { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: var(--s-2) var(--s-3); padding: var(--s-2) 0; border-top: 1px solid var(--line); }
.dok-item:first-child { border-top: 0; }
.dok-item form { margin: 0; }
.dok-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--s-2); font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.dok-name .meta { flex-basis: 100%; font-weight: 400; font-size: var(--t-xs); }
.dok-aktionen, .dok-bestaetigen { display: inline-flex; align-items: center; flex-wrap: wrap; gap: var(--s-2); }
.dok-bestaetigen[hidden], .dok-aktionen [hidden] { display: none; }
.dok-recovery { margin-top: var(--s-4); padding: var(--s-4); border: 1px solid var(--warn); background: var(--warn-soft); border-radius: var(--r-md); }
.dok-recovery[hidden] { display: none; }
.dok-recovery h3 { margin-top: 0; }
.dok-code code { font-size: 1.25rem; letter-spacing: .04em; user-select: all; overflow-wrap: anywhere; }
.dok-status { padding: var(--s-3) var(--s-4); border-radius: var(--r-md); background: var(--bg-sunk); margin: 0; }
.dok-status[hidden] { display: none; }
.dok-status.error { background: var(--danger-soft); color: var(--danger); }
.dok-status.ok { background: var(--ok-soft); color: var(--ok); }
.dok-geoeffnet { margin-top: var(--s-4); display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
.dok-geoeffnet[hidden] { display: none; }
.dok-zustand { margin: 0 0 var(--s-3); color: var(--text-2); font-size: 14px; }
.dok-zustand [hidden] { display: none; }
`;
