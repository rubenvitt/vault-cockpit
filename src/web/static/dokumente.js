// Dokumente (VCP-154): Passkey mit PRF einrichten, Schlüssel entsperren und
// Originale im Browser entschlüsseln. Braucht /static/dokumente-crypto.js
// (`window.VcDokumente`), das vorher lädt.
//
// Der private Schlüssel (PKCS#8) lebt nur in `privateKey` dieser Seite. Zum
// Server gehen nur der öffentliche Schlüssel und die verpackten Schlüssel; die
// PRF-Ausgabe des Passkeys und der Wiederherstellungsschlüssel verlassen den
// Browser nie.
(() => {
  'use strict';

  const main = document.querySelector('main.dokumente');
  const C = window.VcDokumente;
  if (!main) return;

  const csrf = main.dataset.csrf;
  const statusEl = main.querySelector('[data-dok-status]');
  const opened = main.querySelector('[data-dok-opened]');
  const NEXT = 'cockpit-dokumente-meldung';
  const ID = /^[0-9a-f]{32}$/;
  const VERIFY_FAILED = 'Die Prüfung des Schlüssels ist fehlgeschlagen: Der verpackte Schlüssel ließ sich nicht wieder öffnen. Es wurde nichts gespeichert. Bitte noch einmal versuchen, notfalls mit einem anderen Passkey.';
  const PRF_MISSING = 'Dieser Passkey unterstützt keine Schlüsselableitung (PRF). Nimm einen anderen, etwa den iCloud-Schlüsselbund ab iOS 18 bzw. macOS 15, den Google-Passwortmanager oder einen aktuellen YubiKey. Es wurde nichts gespeichert.';

  /** Privater Schlüssel, nur hier im Speicher. */
  let privateKey = null;
  /** Öffentliche Sicht auf den Schlüsselbund vom Server. */
  let keyring = null;
  /** Einrichten: Schlüsselbund, der noch auf die Bestätigung „notiert“ wartet. */
  let pending = null;
  /** Angelegter, noch nicht bestätigter Passkey (zweiter Klick macht das `get`). */
  let created = null;
  let urls = [];

  function say(message, kind = '') {
    if (!statusEl) return;
    statusEl.textContent = message || '';
    statusEl.className = `dok-status${kind ? ` ${kind}` : ''}`;
    statusEl.hidden = !message;
  }

  /** Meldung über ein Neuladen der Seite hinweg. */
  function sayAfterReload(message) {
    try {
      sessionStorage.setItem(NEXT, message);
    } catch {
      /* ohne Speicher eben ohne Meldung */
    }
    location.reload();
  }

  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const bytes = (buf) => new Uint8Array(buf);

  /** Fehler aus WebAuthn und Netz als Satz für die Statuszeile. */
  function explain(err) {
    if (err?.name === 'NotAllowedError') return 'Der Passkey-Dialog wurde abgebrochen oder ist abgelaufen. Nichts geändert.';
    if (err?.name === 'InvalidStateError') return 'Dieser Passkey ist schon eingerichtet.';
    if (err?.name === 'SecurityError') return 'Passkeys gehen nur über die https-Adresse des Cockpits.';
    if (err?.name === 'NotSupportedError') return 'Dieses Gerät kann keinen passenden Passkey anlegen.';
    return err?.message || String(err);
  }

  async function api(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: {
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(method !== 'GET' ? { 'x-csrf-token': csrf } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error('Keine Verbindung zum Cockpit.');
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* leer */
    }
    if (res.status === 401) throw new Error('Die Anmeldung ist abgelaufen. Bitte die Seite neu laden.');
    if (!res.ok || !data?.ok) throw new Error(data?.message || `Fehler ${res.status}.`);
    return data;
  }

  async function loadKeyring() {
    keyring = (await api('/dokumente/schluessel')).keyring;
    return keyring;
  }

  function requirePasskeys() {
    if (!window.PublicKeyCredential || !navigator.credentials?.create) throw new Error('Dieser Browser kann keine Passkeys.');
    if (!window.isSecureContext) throw new Error('Passkeys gehen nur über die https-Adresse des Cockpits.');
  }

  const prfOf = (cred) => {
    const first = cred?.getClientExtensionResults?.()?.prf?.results?.first;
    return first ? bytes(first) : null;
  };

  /**
   * Neuen Passkey mit PRF anlegen; liefert `{ label, credentialId, rawId, prfSalt, prfAtCreate }`.
   * Bestätigt wird er mit `confirmPasskey` in einem eigenen Klick: Chrome lehnt
   * einen zweiten WebAuthn-Aufruf ab, solange die Seite nach dem ersten Dialog
   * keinen Fokus hat, Safari ohne neue Nutzergeste.
   */
  async function createPasskey(label) {
    requirePasskeys();
    const prfSalt = random(32);
    const cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Vault Cockpit', id: location.hostname },
        user: { id: random(16), name: 'dokumente', displayName: `Dokumente (${label})` },
        challenge: random(32),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        excludeCredentials: (keyring?.passkeys ?? []).map((p) => ({ type: 'public-key', id: C.fromB64url(p.credentialId) })),
        extensions: { prf: { eval: { first: prfSalt } } },
      },
    });
    if (!cred) throw new Error('Kein Passkey angelegt.');
    const prf = cred.getClientExtensionResults?.()?.prf;
    if (!prf || prf.enabled === false) throw new Error(PRF_MISSING);
    return { label, credentialId: C.toB64url(bytes(cred.rawId)), rawId: cred.rawId, prfSalt, prfAtCreate: prfOf(cred) };
  }

  /**
   * Angelegten Passkey per `get` mit demselben Salt bestätigen: Manche Geräte
   * geben die PRF-Ausgabe erst beim Anmelden heraus, und entsperrt wird später
   * auch per `get`. Liefert `{ credentialId, prfSalt, prf, prfAtCreate }`,
   * `prf` aus dem `get`, `prfAtCreate` aus dem Anlegen (oder `null`).
   */
  async function confirmPasskey(pk) {
    const got = await navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: pk.rawId }],
        userVerification: 'required',
        extensions: { prf: { eval: { first: pk.prfSalt } } },
      },
    });
    const output = prfOf(got);
    if (!output) throw new Error(PRF_MISSING);
    return { credentialId: pk.credentialId, prfSalt: C.toB64url(pk.prfSalt), prf: output, prfAtCreate: pk.prfAtCreate };
  }

  /** Nach dem Anlegen: Knopf wird zum Bestätigen, die Seite wartet auf den zweiten Klick. */
  function awaitConfirm(button) {
    button.textContent = 'Passkey bestätigen';
    say('Passkey angelegt. Jetzt „Passkey bestätigen“ klicken, damit der Schlüssel geprüft wird.', 'ok');
  }

  /**
   * Privaten Schlüssel für einen neuen Passkey verpacken und prüfen, dass die
   * PRF-Ausgabe aus dem `get` (wie beim Entsperren) ihn wieder öffnet. Weicht
   * die Ausgabe vom Anlegen ab, gilt die aus dem `get`.
   */
  async function verifiedPrfWrap(privatePkcs8, pk) {
    let wrap = await C.wrapWithPrf(privatePkcs8, pk.prfAtCreate ?? pk.prf);
    if (await C.opensWithPrf(wrap, pk.prf, privatePkcs8)) return wrap;
    wrap = await C.wrapWithPrf(privatePkcs8, pk.prf);
    if (await C.opensWithPrf(wrap, pk.prf, privatePkcs8)) return wrap;
    throw new Error(VERIFY_FAILED);
  }

  function setUnlocked(on) {
    for (const el of main.querySelectorAll('[data-dok-locked]')) el.hidden = on;
    for (const el of main.querySelectorAll('[data-dok-unlocked]')) el.hidden = !on;
  }

  /** Schlüssel mit einem der Passkeys entsperren (einmal je Seite). */
  async function unlock() {
    if (privateKey) return privateKey;
    requirePasskeys();
    if (!(await loadKeyring())) throw new Error('Es ist noch kein Schlüsselbund eingerichtet.');
    const byId = new Map(keyring.passkeys.map((p) => [p.credentialId, p]));
    const evalByCredential = {};
    for (const p of keyring.passkeys) evalByCredential[p.credentialId] = { first: C.fromB64url(p.prfSalt) };
    say('Bitte mit dem Passkey bestätigen …');
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        rpId: location.hostname,
        allowCredentials: keyring.passkeys.map((p) => ({ type: 'public-key', id: C.fromB64url(p.credentialId) })),
        userVerification: 'required',
        extensions: { prf: { evalByCredential } },
      },
    });
    const wrap = cred && byId.get(C.toB64url(bytes(cred.rawId)));
    if (!wrap) throw new Error('Dieser Passkey gehört nicht zum Schlüsselbund.');
    const output = prfOf(cred);
    if (!output) throw new Error(PRF_MISSING.replace(' Es wurde nichts gespeichert.', ''));
    privateKey = await C.unwrapWithPrf(wrap, output);
    setUnlocked(true);
    return privateKey;
  }

  function lock() {
    privateKey = null;
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
    if (opened) {
      opened.replaceChildren();
      opened.hidden = true;
    }
    setUnlocked(false);
    say('Gesperrt.');
  }

  const VIEWABLE = /^(application\/pdf|image\/(jpeg|png|webp|heic)|text\/plain)$/;

  /** Dokument holen, entschlüsseln und als Links zum Anzeigen und Herunterladen zeigen. */
  async function openDocument(id) {
    const key = await unlock();
    say('Wird entschlüsselt …');
    let res;
    try {
      res = await fetch(`/dokumente/datei/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
    } catch {
      throw new Error('Keine Verbindung zum Cockpit.');
    }
    if (res.status === 404) throw new Error('Das verschlüsselte Original fehlt auf dem Server.');
    if (!res.ok) throw new Error(`Fehler ${res.status} beim Laden des Dokuments.`);
    const { meta, bytes: plain } = await C.decryptWith(key, bytes(await res.arrayBuffer()));
    for (const u of urls) URL.revokeObjectURL(u);
    const type = typeof meta?.type === 'string' && meta.type ? meta.type : 'application/octet-stream';
    const name = typeof meta?.name === 'string' && meta.name ? meta.name : 'Dokument';
    // Text ohne Zeichensatz läse der Browser als Latin-1; hochgeladen wird fast immer UTF-8.
    const url = URL.createObjectURL(new Blob([plain], { type: type === 'text/plain' ? 'text/plain;charset=utf-8' : type }));
    urls = [url];
    if (opened) {
      const label = document.createElement('span');
      label.className = 'dok-name';
      label.textContent = name;
      const links = [];
      if (VIEWABLE.test(type)) {
        const view = document.createElement('a');
        view.className = 'btn primary';
        view.href = url;
        view.target = '_blank';
        view.rel = 'noopener';
        view.textContent = 'Anzeigen';
        view.dataset.dokView = '';
        links.push(view);
      }
      const download = document.createElement('a');
      download.className = VIEWABLE.test(type) ? 'btn' : 'btn primary';
      download.href = url;
      download.download = name;
      download.textContent = 'Herunterladen';
      download.dataset.dokDownload = '';
      links.push(download);
      opened.replaceChildren(label, ...links);
      opened.hidden = false;
      links[0].focus();
    }
    say(`Entschlüsselt: ${name}`, 'ok');
  }

  // MARK: Einrichten

  function guessDevice() {
    const p = `${navigator.userAgentData?.platform ?? ''} ${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
    if (/iPhone/.test(p)) return 'iPhone';
    if (/iPad/.test(p)) return 'iPad';
    if (/Android/.test(p)) return 'Android';
    if (/Mac/.test(p)) return 'Mac';
    if (/Win/.test(p)) return 'Windows';
    if (/Linux/.test(p)) return 'Linux';
    return 'Dieses Gerät';
  }
  const labelInput = main.querySelector('[data-dok-label]');
  if (labelInput && labelInput.value === 'Dieses Gerät') labelInput.value = guessDevice();
  const labelOf = (input, fallback) => (input?.value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || fallback;

  async function setup(button) {
    if (!created) {
      say('Passkey wird angelegt …');
      created = await createPasskey(labelOf(labelInput, 'Dieses Gerät'));
      if (labelInput) labelInput.disabled = true;
      return awaitConfirm(button);
    }
    const label = created.label;
    say('Bitte mit dem Passkey bestätigen …');
    const pk = await confirmPasskey(created);
    const pair = await C.generateKeyPair();
    const code = C.newRecoveryCode();
    say('Schlüssel wird geprüft …');
    // Vor dem Speichern beide Wege einmal öffnen: Passkey (PRF aus dem get) und Wiederherstellungsschlüssel.
    const passkeyWrap = await verifiedPrfWrap(pair.privatePkcs8, pk);
    const recoveryWrap = await C.wrapWithRecovery(pair.privatePkcs8, code);
    if (!(await C.opensWithRecovery(recoveryWrap, code, pair.privatePkcs8))) throw new Error(VERIFY_FAILED);
    const body = {
      version: 1,
      publicKey: pair.publicJwk,
      wraps: [
        { kind: 'passkey', label, credentialId: pk.credentialId, prfSalt: pk.prfSalt, ...passkeyWrap },
        { kind: 'recovery', ...recoveryWrap },
      ],
    };
    pending = { body, privatePkcs8: pair.privatePkcs8 };
    created = null;
    const box = main.querySelector('[data-dok-recovery]');
    box.querySelector('[data-dok-code]').textContent = code;
    box.hidden = false;
    button.disabled = true;
    box.querySelector('[data-dok-confirm]').focus();
    say('Passkey angelegt. Jetzt den Wiederherstellungsschlüssel ausdrucken oder notieren, dann speichern.', 'ok');
  }

  async function saveSetup(button) {
    if (!pending) throw new Error('Bitte zuerst den Passkey einrichten.');
    if (!main.querySelector('[data-dok-confirm]')?.checked) throw new Error('Bitte erst bestätigen, dass der Wiederherstellungsschlüssel notiert ist.');
    button.disabled = true;
    const data = await api('/dokumente/schluessel', { method: 'POST', body: pending.body });
    privateKey = pending.privatePkcs8;
    pending = null;
    const section = main.querySelector('#einrichten');
    const done = document.createElement('p');
    done.className = 'notice';
    done.textContent = data.message;
    const again = document.createElement('a');
    again.href = '/dokumente#schluessel';
    again.className = 'btn';
    again.textContent = 'Weiter zu den Schlüsseln';
    // Seite neu laden: zeigt die Schlüssel; der Schlüssel ist danach wieder gesperrt.
    again.addEventListener('click', (e) => {
      e.preventDefault();
      location.hash = 'schluessel';
      location.reload();
    });
    section.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Eingerichtet' }), done, again);
    say(data.message, 'ok');
  }

  // MARK: Schlüssel

  async function addPasskey(button) {
    // Je Klick nur ein Passkey-Dialog: entsperren, anlegen, bestätigen.
    if (!privateKey) {
      await unlock();
      say('Entsperrt. Jetzt noch einmal „Passkey hinzufügen“ klicken.', 'ok');
      return;
    }
    if (!created) {
      const input = main.querySelector('[data-dok-new-label]');
      const label = labelOf(input, 'Passkey');
      say(`Neuen Passkey „${label}“ anlegen …`);
      created = await createPasskey(label);
      if (input) input.disabled = true;
      return awaitConfirm(button);
    }
    const label = created.label;
    say('Bitte mit dem neuen Passkey bestätigen …');
    const pk = await confirmPasskey(created);
    const wrap = await verifiedPrfWrap(privateKey, pk);
    button.disabled = true;
    const data = await api('/dokumente/schluessel/passkey', { method: 'POST', body: { label, credentialId: pk.credentialId, prfSalt: pk.prfSalt, ...wrap } });
    sayAfterReload(data.message);
  }

  async function removePasskey(id) {
    const data = await api(`/dokumente/schluessel/${encodeURIComponent(id)}`, { method: 'DELETE' });
    sayAfterReload(data.message);
  }

  async function unlockWithRecovery(form) {
    const input = form.querySelector('[data-dok-code-input]');
    const code = input.value;
    if (!code.trim()) throw new Error('Bitte den Wiederherstellungsschlüssel eingeben.');
    say('Wird geprüft …');
    if (!(await loadKeyring())?.recovery) throw new Error('Es ist noch kein Schlüsselbund eingerichtet.');
    privateKey = await C.unwrapWithRecovery(keyring.recovery, code);
    input.value = '';
    setUnlocked(true);
    say('Entsperrt mit dem Wiederherstellungsschlüssel. Lege am besten gleich einen neuen Passkey an.', 'ok');
  }

  // MARK: Ereignisse

  /** Führt `run` aus, sperrt dabei den Knopf, zeigt Fehler in der Statuszeile. */
  async function guarded(button, run) {
    if (button?.classList.contains('busy')) return;
    button?.classList.add('busy');
    const wasDisabled = button?.disabled;
    if (button) button.disabled = true;
    try {
      await run();
    } catch (err) {
      console.error(err);
      say(explain(err), 'error');
    } finally {
      button?.classList.remove('busy');
      if (button && !wasDisabled && button.isConnected && !button.dataset.keepDisabled) button.disabled = false;
    }
  }

  main.addEventListener('click', (e) => {
    const el = e.target instanceof Element ? e.target.closest('button') : null;
    if (!el || !main.contains(el)) return;
    const action = el.dataset.dokAction;
    if (action === 'setup') {
      return guarded(el, async () => {
        await setup(el);
        if (pending) el.dataset.keepDisabled = '1';
      });
    }
    if (action === 'setup-save') {
      return guarded(el, async () => {
        await saveSetup(el);
        el.dataset.keepDisabled = '1';
      });
    }
    if (action === 'add-passkey') return guarded(el, () => addPasskey(el));
    if (action === 'lock') return lock();
    if (el.dataset.dokOpen !== undefined) return guarded(el, () => openDocument(el.dataset.dokOpen));
    // Entfernen: erst nachfragen, in der Seite statt mit window.confirm.
    if (el.dataset.dokRemove !== undefined) {
      const ask = el.parentElement.querySelector('[data-dok-confirm-remove]');
      el.hidden = true;
      ask.hidden = false;
      ask.querySelector('[data-dok-remove-no]').focus();
      return undefined;
    }
    if (el.dataset.dokRemoveNo !== undefined) {
      const ask = el.closest('[data-dok-confirm-remove]');
      ask.hidden = true;
      const back = ask.parentElement.querySelector('[data-dok-remove]');
      back.hidden = false;
      back.focus();
      return undefined;
    }
    if (el.dataset.dokRemoveYes !== undefined) return guarded(el, () => removePasskey(el.dataset.dokRemoveYes));
    return undefined;
  });

  main.addEventListener('change', (e) => {
    if (!(e.target instanceof HTMLInputElement) || e.target.dataset.dokConfirm === undefined) return;
    const save = main.querySelector('[data-dok-action="setup-save"]');
    if (save) save.disabled = !e.target.checked || !pending;
  });

  const recoveryForm = main.querySelector('[data-dok-recovery-form]');
  recoveryForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(recoveryForm.querySelector('button[type=submit]'), () => unlockWithRecovery(recoveryForm));
  });

  window.addEventListener('pagehide', () => {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
  });

  // MARK: Start

  if (!C) {
    say('Das Krypto-Modul fehlt. Bitte die Seite neu laden.', 'error');
    return;
  }
  try {
    const message = sessionStorage.getItem(NEXT);
    if (message) {
      sessionStorage.removeItem(NEXT);
      say(message, 'ok');
    }
  } catch {
    /* ohne Speicher */
  }

  // `/dokumente#<id>` (Link aus der Notiz): zum Dokument springen. Der Passkey
  // braucht einen Tipp (Safari erlaubt WebAuthn nur nach einer Geste).
  const wanted = location.hash.slice(1);
  if (ID.test(wanted)) {
    const button = main.querySelector(`[data-dok-open="${wanted}"]`);
    if (button) {
      button.scrollIntoView({ block: 'center' });
      button.focus();
      say('Zum Öffnen auf „Öffnen“ tippen und mit dem Passkey bestätigen.');
    } else if (opened && main.dataset.keyring === '1') {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn primary';
      open.textContent = 'Dokument öffnen';
      open.dataset.dokOpen = wanted;
      opened.replaceChildren(open);
      opened.hidden = false;
      open.focus();
      say('Zum Öffnen tippen und mit dem Passkey bestätigen.');
    }
  }
})();
