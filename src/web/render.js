import { localTime, zonedParts } from '../cockpit/week.js';
import { DEFAULT_HIDDEN_EVENTS, areaOrderRows } from '../cockpit/settings.js';
import { DEFAULT_SYNC_EXCLUDE } from '../sync/exclude.js';
import { calendarChoice } from '../sheet/lichtung.js';
import { sectionItems } from '../cockpit/feuer.js';
import { esc, head, appHeader, weekSwitch, icon } from './layout.js';
import { backupSection, backupHint } from './backup-render.js';
import { sessionSection, revokeForm } from './session-render.js';
import { when } from './health-render.js';
import { qrSvg } from './qr.js';
import { sectionStates, sectionNav, maskUrl, hostOf, KIND_LABELS as KIND_LABEL, SCOPE_LABELS as SCOPE_LABEL, syncOptions, SYNC_INTRO, SHADOW_HINT, EXCLUDE_HINT, HISTORY_HINT, JEV_INTRO, FRAGEN_INTRO, CLAUDE_INTRO } from './settings-json.js';

export { esc };

/**
 * HTML der Wochenansicht. Serverseitig gerendert; alles funktioniert über Links
 * und Formulare. `/static/cockpit.js` macht Abhaken und Schnelleingabe ohne
 * Seitenwechsel, die Content-Security-Policy erlaubt nur eigene Dateien.
 */

const WEEKDAY = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

/** Das bisschen Markdown, das in Feuer-Zielen vorkommt: fett, kursiv, Code, Wikilinks. */
export function inline(md) {
  return esc(md)
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
}

export function dueLabel(due, tz) {
  if (!due) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    const [y, m, d] = due.split('-').map(Number);
    return `${WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.`;
  }
  const date = new Date(due);
  if (Number.isNaN(date.getTime())) return '';
  const p = zonedParts(date, tz);
  const wd = WEEKDAY[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  return `${wd} ${String(p.day).padStart(2, '0')}.${String(p.month).padStart(2, '0')}. ${localTime(date, tz)}`;
}

/** Kalendertag (JJJJ-MM-TT) einer Fälligkeit in der Zeitzone des Cockpits. */
function dueDay(due, tz) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) return due;
  const date = new Date(due);
  if (Number.isNaN(date.getTime())) return null;
  const p = zonedParts(date, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Fälligkeit als eigenes Schild neben dem Titel (VCP-54): „Heute“ und
 * „Morgen“ als Wort, sonst Wochentag und Datum; überfällig (`tone`) ist rot,
 * solange die Aufgabe offen ist. Ohne `today` zählt `t.overdue` aus den Daten.
 */
export function dueTag(t, tz, today = null) {
  const label = t.due ? dueLabel(t.due, tz) : '';
  if (!label) return { html: '', tone: '' };
  const day = dueDay(t.due, tz);
  const closed = t.status === 'done' || t.status === 'dropped';
  const time = label.match(/ (\d{2}:\d{2})$/)?.[1];
  let tone = '';
  let text = label;
  if (today && day) {
    if (day === today) [tone, text] = ['today', time ? `Heute ${time}` : 'Heute'];
    else if (day === nextDay(today)) text = time ? `Morgen ${time}` : 'Morgen';
    if (day < today && !closed) tone = 'overdue';
  } else if (t.overdue && !closed) tone = 'overdue';
  const title = tone === 'overdue' ? `Überfällig seit ${label}` : `Fällig ${label}`;
  return { html: `<span class="due${tone ? ` ${tone}` : ''}" title="${esc(title)}">${esc(text)}</span>`, tone };
}

function weekTitle(w) {
  const [y1, m1, d1] = w.monday.split('-').map(Number);
  const [y2, m2, d2] = w.sunday.split('-').map(Number);
  const range =
    m1 === m2 ? `${d1}.–${d2}. ${MONTHS[m2 - 1]} ${y2}` : y1 === y2 ? `${d1}. ${MONTHS[m1 - 1]} – ${d2}. ${MONTHS[m2 - 1]} ${y2}` : `${d1}. ${MONTHS[m1 - 1]} ${y1} – ${d2}. ${MONTHS[m2 - 1]} ${y2}`;
  return { short: `KW ${w.week}`, range };
}

const STATUS_MARK = { done: '✓', in_progress: '◐', blocked: '⏸', review: '◑' };

const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

/**
 * Kästchen zum Abhaken: ein Formular, das ohne JavaScript per Weiterleitung
 * arbeitet. Erledigte Aufgaben öffnet ein zweiter Klick wieder.
 */
function tickForm(t, ctx) {
  const done = t.status === 'done';
  const label = `${done ? 'Wieder öffnen' : 'Abhaken'}: ${t.title}`;
  const working = t.status === 'in_progress' ? ' working' : t.status === 'blocked' ? ' parked' : '';
  return `<form method="post" action="/aktion/status" class="tick">
      <input type="hidden" name="csrf" value="${esc(ctx.write.csrf)}">
      <input type="hidden" name="back" value="${esc(ctx.back)}">
      <input type="hidden" name="id" value="${esc(t.id)}">
      <input type="hidden" name="status" value="${done ? 'open' : 'done'}">
      <input type="hidden" name="prev" value="${esc(t.status)}">
      <button type="submit" class="check${working}" aria-pressed="${done}" aria-label="${esc(label)}" title="${esc(label)}">${CHECK_SVG}</button>
    </form>`;
}

/** Felder, die jedes Aktionsformular braucht. */
export const hidden = (fields) =>
  Object.entries(fields)
    .filter(([, v]) => v != null)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('');
export const formHead = (ctx, action, fields = {}) =>
  `<form method="post" action="${action}" class="act">${hidden({ csrf: ctx.write.csrf, back: ctx.back, ...fields })}`;

const STATUS_CHOICES = [
  ['in_progress', 'In Arbeit'],
  ['blocked', 'Blockiert'],
  ['open', 'Offen'],
];
const DUE_CHOICES = [
  ['heute', 'Heute'],
  ['morgen', 'Morgen'],
  ['naechste-woche', 'Nächste Woche'],
];

/**
 * Menü an einer Aufgabe: `<details>` klappt ohne JavaScript auf, jede Gruppe
 * ist ein eigenes Formular. Mit JavaScript bleibt die Seite stehen.
 */
function taskMenu(t, ctx, { inbox = false } = {}) {
  const status = STATUS_CHOICES.map(
    ([value, label]) =>
      `<button type="submit" name="status" value="${value}" class="chip"${t.status === value ? ' aria-current="true" disabled' : ''}>${label}</button>`,
  ).join('');
  const due = DUE_CHOICES.map(([value, label]) => `<button type="submit" name="due" value="${value}" class="chip">${label}</button>`).join('');
  const date = t.due ? String(t.due).slice(0, 10) : '';
  // Phönix-Schritt der angezeigten Woche; Flammen haben ihre eigene Rolle.
  const step = t.phoenix === 'feuer_schritt' ? t.fire : '';
  const week = ctx.week;
  const phoenix =
    t.phoenix === 'flamme' || !week
      ? flameOut(t, ctx)
      : `${formHead(ctx, '/aktion/phoenix', { id: t.id, prev: step })}
          <p class="menu-label">Phönix${step ? ` <span class="hint">Schritt KW ${Number(step.slice(6))}</span>` : ''}</p>
          <div class="chips">${
            step === week.id
              ? '<button type="submit" name="fire" value="" class="chip quiet">Kein Phönix-Schritt</button>'
              : `<button type="submit" name="fire" value="${esc(week.id)}" class="chip">Schritt für KW ${week.week}</button>`
          }</div>
        </form>`;
  return `<details class="menu">
      <summary class="menu-button" aria-label="${esc(`Mehr zu: ${t.title}`)}" title="${inbox ? 'Zuordnen, Status, Fälligkeit' : 'Status, Fälligkeit'}"><span aria-hidden="true">⋯</span></summary>
      <div class="menu-panel">
        <p class="menu-title">${esc(t.title)}</p>
        ${inbox ? assignForm(t, ctx) : ''}
        ${formHead(ctx, '/aktion/status', { id: t.id, prev: t.status })}
          <p class="menu-label">Status</p><div class="chips">${status}${
            inbox ? '<button type="submit" name="status" value="dropped" class="chip danger">Verwerfen</button>' : ''
          }</div>
        </form>
        ${formHead(ctx, '/aktion/faellig', { id: t.id, prev: date })}
          <p class="menu-label">Fällig${t.due ? ` <span class="hint">jetzt ${esc(dueLabel(t.due, ctx.tz))}</span>` : ''}</p>
          <div class="date-row"><label><span class="sr-only">Datum</span><input type="date" name="date" value="${esc(date)}"></label><button type="submit" name="due" value="datum" class="chip">Setzen</button></div>
          <div class="chips">${due}${t.due ? '<button type="submit" name="due" value="keine" class="chip quiet">Ohne</button>' : ''}</div>
        </form>
        ${phoenix}
      </div>
    </details>`;
}

/** Flammen aus der Woche nehmen (Planung, VCP-47); Rückgängig stellt die Markierung wieder her. */
function flameOut(t, ctx) {
  if (t.phoenix !== 'flamme' || !ctx.write?.plan) return '';
  return `${formHead(ctx, '/aktion/woche/raus', { id: t.id })}
          <p class="menu-label">Woche</p><div class="chips"><button type="submit" class="chip quiet">Aus der Woche nehmen</button></div>
        </form>`;
}

/** Link zur Planungsseite der angezeigten Woche, wenn das Cockpit planen kann. */
const planLink = (ctx, label, hash = '') =>
  ctx.write?.plan ? ` <a href="/planen?woche=${esc(ctx.week.id)}${hash}" class="h2-link">${label}</a>` : '';

/** „Zuordnen“ für Aufgaben in der Zunder-Inbox: Bereich oder Projekt wählen. */
function assignForm(t, ctx) {
  if (!ctx.targets) return '<p class="problem">Bereiche und Projekte aus Zunder sind gerade nicht abrufbar.</p>';
  const options = ctx.targets
    .map(
      (a) => `<optgroup label="${esc(a.name)}"><option value="area:${esc(a.id)}">${esc(a.name)}</option>${a.projects
        .map((p) => `<option value="project:${esc(p.id)}">${esc(a.name)} / ${esc(p.name)}</option>`)
        .join('')}</optgroup>`,
    )
    .join('');
  return `${formHead(ctx, '/aktion/zuordnen', { id: t.id, prev: 'inbox' })}
          <p class="menu-label">Zuordnen</p>
          <div class="assign-row"><label><span class="sr-only">Bereich oder Projekt</span><select name="ziel" required>
            <option value="">Bereich oder Projekt …</option>${options}<option value="loose">Lose (ohne Bereich)</option>
          </select></label><button type="submit" class="chip">Zuordnen</button></div>
        </form>`;
}

const FLAME_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5c.4 2.2 3.5 3.6 3.5 7.2A3.5 3.5 0 0 1 8 14.5a3.5 3.5 0 0 1-3.5-3.8c0-1.6.9-2.6 1.6-3.3.2 1 .7 1.7 1.4 2 .1-2.6-.4-4.6.5-7.9z"/></svg>';
const STOP_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>';

/** Knopf „Flamme starten/stoppen“ an Flammen und Big Rocks. */
function flameButton(t, ctx) {
  const label = `${t.running ? 'Flamme stoppen' : 'Flamme starten'}: ${t.title}`;
  return `${formHead(ctx, '/aktion/flamme', { id: t.id, an: t.running ? '0' : '1' }).replace('class="act"', 'class="act flame-form"')}
      <button type="submit" class="flame-btn${t.running ? ' running' : ''}" aria-label="${esc(label)}" title="${esc(label)}">${t.running ? STOP_SVG : FLAME_SVG}</button>
    </form>`;
}

/** Leiste oben, solange irgendwo eine Flamme brennt: Timer und Stopp mit einem Klick. */
function burningBar(model, tz, ctx) {
  const t = model.burning;
  if (!t || !ctx.write) return '';
  const since = t.startedAt ? `seit ${localTime(new Date(t.startedAt), tz)}` : 'läuft';
  return `<div class="burning" role="status">
    <span class="ember" aria-hidden="true">${FLAME_SVG}</span>
    <span class="burning-text">Flamme läuft: <a href="${esc(t.url)}">${esc(t.ref ? `${t.ref} ${t.title}` : t.title)}</a></span>
    <span class="timer"${t.startedAt ? ` data-since="${esc(t.startedAt)}"` : ''}>${esc(since)}</span>
    ${formHead(ctx, '/aktion/flamme', { id: t.id, an: '0' })}<button type="submit" class="chip stop">${STOP_SVG} Stopp</button></form>
  </div>`;
}

/** Bewusst gewählter Phönix-Schritt der angezeigten Woche (nicht bloß fällig). */
const isStep = (t, week) => Boolean(week) && t.phoenix === 'feuer_schritt' && t.fire === week.id;

/**
 * Eine Aufgabe als Zeile: Haken, Titel, dahinter Schild „Schritt“, Fälligkeit
 * und Ort, rechts Flamme und Menü. Die beiden Knöpfe zeigt das Stylesheet an
 * Geräten mit Maus erst bei Hover oder Tastaturfokus der Zeile.
 */
function taskItem(t, tz, ctx = {}, { area = false, mark = null, live = false, inbox = false, flame = false } = {}) {
  const meta = [t.ref, area ? t.area : t.project, ...(t.extra ? [t.extra] : [])].filter(Boolean).map(esc).join(' · ');
  const due = dueTag(t, tz, ctx.today);
  const step = isStep(t, ctx.week) ? ` <span class="step" title="Phönix-Schritt KW ${ctx.week.week}">Schritt</span>` : '';
  const writable = ctx.write && t.id;
  const lead = writable
    ? tickForm(t, ctx)
    : `<span class="mark" aria-label="${esc(t.status)}">${mark ?? STATUS_MARK[t.status] ?? '○'}</span>`;
  return `<li class="task status-${esc(t.status)}${due.tone === 'overdue' ? ' overdue' : ''}" data-id="${esc(t.id ?? '')}" data-status="${esc(t.status)}" data-title="${esc(t.title)}">
    ${lead}
    <span class="body"><a href="${esc(t.url)}">${esc(t.title)}</a>${step}${due.html ? ` ${due.html}` : ''}${meta || live ? ` <span class="meta">${meta}${live ? `${meta ? ' · ' : ''}<span class="live">läuft</span>` : ''}</span>` : ''}</span>
    ${writable && flame && t.status !== 'done' && t.status !== 'dropped' ? flameButton(t, ctx) : ''}
    ${writable ? taskMenu(t, { ...ctx, tz }, { inbox }) : ''}
  </li>`;
}

const problem = (s) =>
  `<p class="problem${s.unconfigured ? ' unconfigured' : ''}">${esc(s.error)}${s.unconfigured ? ' · <a href="/einstellungen">Einstellungen</a>' : ''}</p>`;

/** Bearbeiten eines Feuer-Abschnitts: klappt ohne JavaScript auf, speichert in die Feuer-Notiz. */
function feuerEdit(ctx, path, field, label, value) {
  return `<details class="inline-edit">
      <summary aria-label="${esc(`${label} bearbeiten`)}" title="${esc(`${label} bearbeiten`)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3-8 8H2.5v-3z"/></svg></summary>
      ${formHead(ctx, '/aktion/feuer', { pfad: path, feld: field })}
        <label><span class="sr-only">${esc(label)}</span><textarea name="text" rows="${field === 'ziel' ? 3 : 2}" maxlength="2000" required>${esc(value ?? '')}</textarea></label>
        <p><button type="submit" class="chip">Speichern</button></p>
      </form>
    </details>`;
}

/** Feuer-Notiz der Woche anlegen: Feuer-Ziel ist Pflicht, der Erste Zug kann später kommen. */
function feuerCreate(ctx, weekId) {
  return `<details class="inline-edit feuer-create">
      <summary><span aria-hidden="true">＋</span> <span class="summary-text">Feuer anlegen</span></summary>
      ${formHead(ctx, '/aktion/feuer/anlegen', { woche: weekId })}
        <label>Feuer-Ziel<textarea name="ziel" rows="3" maxlength="2000" required></textarea></label>
        <label>Erster Zug <span class="hint">(optional)</span><textarea name="zug" rows="2" maxlength="2000"></textarea></label>
        <p><button type="submit" class="chip">Anlegen</button></p>
      </form>
    </details>`;
}

export function obsidianLink(path, vaultName) {
  if (!vaultName) return null;
  const file = path.replace(/\.md$/i, '');
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)}`;
}

/** „Außerdem“ und „Bewusst später“ aus der Feuer-Notiz, nur wenn dort etwas steht; bearbeitet wird in Obsidian. */
function feuerList(label, body) {
  const items = sectionItems(body);
  if (!items.length) return '';
  return `<div class="feuer-list"><span class="label">${esc(label)}</span><ul>${items.map((i) => `<li>${inline(i)}</li>`).join('')}</ul></div>`;
}

function feuerSection(model, tz, vaultName, ctx) {
  const f = model.feuer;
  let goal;
  if (!f.ok) goal = problem(f);
  else if (!f.data) goal = `<p class="empty">Für diese Woche gibt es keine Feuer-Notiz.</p>${ctx.write?.notes && !model.week.past ? feuerCreate(ctx, model.week.id) : ''}`;
  else {
    const link = obsidianLink(f.data.path, vaultName);
    const editable = Boolean(ctx.write?.notes);
    const meta = [f.data.alignment ? `Alignment: ${esc(f.data.alignment)}` : '', link ? `<a href="${esc(link)}">${esc(f.data.title)}</a>` : esc(f.data.title)].filter(Boolean).join(' · ');
    // Bearbeiten sitzt als kleiner Stift rechts; aufgeklappt ersetzt das Feld den Text.
    goal = `<div class="editable">
        <p class="goal">${f.data.goal ? inline(f.data.goal) : '<span class="empty">Die Notiz hat keinen Abschnitt „Feuer-Ziel“.</span>'}</p>
        ${editable ? feuerEdit(ctx, f.data.path, 'ziel', 'Feuer-Ziel', f.data.goal) : ''}
      </div>
      ${f.data.firstMove || editable ? `<div class="editable"><p class="first-move"><span class="label">Erster Zug</span> ${f.data.firstMove ? inline(f.data.firstMove) : '<span class="empty">noch keiner</span>'}</p>
        ${editable ? feuerEdit(ctx, f.data.path, 'zug', 'Erster Zug', f.data.firstMove) : ''}</div>` : ''}
      ${feuerList('Außerdem', f.data.also)}${feuerList('Bewusst später', f.data.later)}
      <p class="meta feuer-meta">${meta}</p>`;
  }

  const fl = model.flames;
  let flames;
  if (!fl.ok) flames = problem(fl);
  else if (!fl.data.length) flames = '<p class="empty">Keine Flammen geplant.</p>';
  else {
    flames = `<ul class="flames">${fl.data
      .map((t) => {
        const extra = t.running ? null : t.minutes != null ? `${t.minutes} min` : null;
        return taskItem({ ...t, ref: null, project: null, extra }, tz, ctx, { mark: t.status === 'done' ? '✓' : '🕯️', live: t.running, flame: true });
      })
      .join('')}</ul>`;
  }

  return `<section class="feuer">
    <div><h2>Feuer-Ziel</h2>${goal}</div>
    <div><h2>Flammen${planLink(ctx, 'Einplanen', '#flamme')}</h2>${flames}</div>
  </section>`;
}

/**
 * Ein Lebensbereich der Big Rocks: Kopfzeile (Name, erledigt/gesamt, dünner
 * Fortschritt als Linie) und darunter die Aufgaben, Phönix-Schritte zuerst.
 * Jeder Bereich klappt ohne JavaScript auf und zu. Komplett erledigte sind zu
 * (VCP-54); `data-fold` markiert Bereiche ohne offenen Phönix-Schritt, die
 * `/static/cockpit.js` auf schmalen Bildschirmen zuklappt.
 */
function rockGroup(g, tz, ctx) {
  const steps = g.tasks.filter((t) => isStep(t, ctx.week));
  const tasks = [...steps, ...g.tasks.filter((t) => !isStep(t, ctx.week))];
  const allDone = g.tasks.length > 0 && g.done === g.tasks.length;
  const fold = !allDone && !steps.some((t) => t.status !== 'done');
  return `<details class="rock${allDone ? ' all-done' : ''}" data-keep="rock:${esc(g.area)}"${allDone ? '' : ' open'}${fold ? ' data-fold' : ''}>
          <summary><h3>${esc(g.area)} <span class="count" data-count>${g.done}/${g.tasks.length}</span></h3>
          <progress class="rock-progress" value="${g.done}" max="${g.tasks.length}" aria-hidden="true"></progress></summary>
          <ul>${tasks.map((t) => taskItem(t, tz, ctx, { flame: true, live: t.running })).join('')}</ul>
        </details>`;
}

/**
 * Verteilt Gruppen auf zwei Spalten, ohne die Reihenfolge zu ändern: die
 * ersten links, der Rest rechts, so dass beide etwa gleich lang werden
 * (`weight`: Zeilen einer Gruppe). Auf dem iPhone stehen die Spalten
 * untereinander, die Rangfolge bleibt. Auch für die Planung (plan-page.js).
 */
export function inColumns(groups, weight) {
  const total = groups.reduce((n, g) => n + weight(g), 0);
  // Der Schnitt mit dem kleinsten Unterschied; bei Gleichstand ist die linke Spalte die längere.
  let left = 0;
  let cut = groups.length;
  let best = Infinity;
  for (let i = 0; i < groups.length; i++) {
    left += weight(groups[i]);
    const diff = Math.abs(2 * left - total);
    if (diff < best || (diff === best && left >= total / 2 && cut === i)) {
      best = diff;
      cut = i + 1;
    }
  }
  return [groups.slice(0, cut), groups.slice(cut)].filter((col) => col.length);
}

function rocksSection(model, tz, ctx) {
  const r = model.rocks;
  let body;
  if (!r.ok) body = problem(r);
  else if (!r.data.length) body = '<p class="empty">Diese Woche ist nichts fällig und kein Phönix-Schritt markiert.</p>';
  else {
    // Ein komplett erledigter Bereich ist eine Zeile, sonst Kopfzeile plus Aufgaben.
    body = `<div class="rocks">${inColumns(r.data, (g) => (g.tasks.length && g.done === g.tasks.length ? 1 : g.tasks.length + 1.5))
      .map((col) => `<div class="rocks-col">${col.map((g) => rockGroup(g, tz, ctx)).join('')}</div>`)
      .join('')}</div>`;
    if (r.partial) body += '<p class="problem">Nicht alle Zunder-Abfragen haben geantwortet; die Liste ist unvollständig.</p>';
  }
  return `<section class="big-rocks"><h2>Big Rocks${planLink(ctx, 'Woche planen')}</h2>${body}</section>`;
}

const eventCount = (n) => `${n} ${n === 1 ? 'Termin' : 'Termine'}`;

/**
 * Termine der Woche als ruhige Spalten, heute hervorgehoben. Vergangene Tage
 * der laufenden Woche stehen eingeklappt in einer Zeile mit der Zahl ihrer
 * Termine (`<details>`, klappt ohne JavaScript auf); so bleibt den kommenden
 * Tagen die Breite.
 */
function calendarSection(model, tz) {
  const c = model.calendar;
  if (!c.ok) return `<section class="termine"><h2>Termine</h2>${problem(c)}</section>`;
  const todayAt = c.data.findIndex((d) => d.today);
  // Heute steht schmal ganz oben in „Heute“; die Wochenliste zeigt dann nur die Zahl (Stylesheet).
  const dayBlock = (d, cls) => `<div class="day${cls}">
        <h3>${esc(d.label)}${d.today && d.events.length ? ` <span class="day-count">${eventCount(d.events.length)}, siehe Heute</span>` : ''}</h3>
        ${
          d.events.length
            ? `<ul>${d.events
                .map(
                  (e) => `<li class="event${e.allDay ? ' all-day' : ''}">
                  ${e.allDay ? '' : `<span class="time">${localTime(e.start, tz)}</span>`}
                  <span class="title">${esc(e.title)}</span>
                  ${e.location ? `<span class="meta">${esc(e.location)}</span>` : ''}
                </li>`,
                )
                .join('')}</ul>`
            : '<p class="empty">frei</p>'
        }
      </div>`;
  const past = todayAt > 0 ? c.data.slice(0, todayAt) : [];
  const rest = c.data.slice(past.length);
  let earlier = '';
  if (past.length) {
    const from = past[0].label.slice(0, 2);
    const to = past.at(-1).label.slice(0, 2);
    const n = past.reduce((sum, d) => sum + d.events.length, 0);
    earlier = `<details class="days-past more-items" data-keep="tage-vorbei">
      <summary>${esc(from === to ? from : `${from}–${to}`)} <span class="hint">vorbei · ${n ? eventCount(n) : 'keine Termine'}</span></summary>
      <div class="week week-past">${past.map((d) => dayBlock(d, ' past')).join('')}</div>
    </details>`;
  }
  const failed = (c.errors ?? [])
    .map((e) => `<p class="problem">${esc(e.calendar)}: ${esc(e.error)}</p>`)
    .join('');
  const today = todayAt >= 0 ? c.data[todayAt].events.length : null;
  return `<section class="termine"><h2>Termine${today != null ? ` <span class="hint">heute ${today ? eventCount(today) : 'frei'}</span>` : ''}</h2>${failed}${earlier}<div class="week">${rest.map((d) => dayBlock(d, d.today ? ' today' : '')).join('')}</div></section>`;
}

/**
 * „Heute“ für die laufende Woche (VCP-54): Termine von heute und die Big
 * Rocks, die heute fällig (auch schon erledigt) oder seit Wochenbeginn
 * überfällig sind, kompakt an einer Stelle. Am Desktop steht die Karte oben
 * neben dem Feuer, auf schmalen Bildschirmen ganz oben. Älteres Überfälliges
 * steht in „Aufgaben“.
 */
function heuteSection(model, tz, ctx) {
  if (!model.week.current || !model.today) return '';
  const day = model.calendar.ok ? model.calendar.data.find((d) => d.today) : null;
  const events = day?.events ?? [];
  const tasks = model.rocks.ok
    ? model.rocks.data.flatMap((g) => g.tasks).filter((t) => {
        const day = t.due && t.status !== 'dropped' ? dueDay(t.due, tz) : null;
        return day === model.today || (day && day >= model.week.monday && day < model.today && t.status !== 'done');
      })
    : [];
  const list = [
    ...events.map(
      (e) => `<li class="event${e.allDay ? ' all-day' : ''}">
        <span class="time">${e.allDay ? 'ganztags' : localTime(e.start, tz)}</span>
        <span class="title">${esc(e.title)}</span>
        ${e.location ? `<span class="meta">${esc(e.location)}</span>` : ''}
      </li>`,
    ),
  ].join('');
  const body =
    events.length || tasks.length
      ? `${list ? `<ul class="heute-events">${list}</ul>` : ''}${tasks.length ? `<ul class="heute-tasks">${tasks.map((t) => taskItem(t, tz, ctx, { area: true, flame: true, live: t.running })).join('')}</ul>` : ''}`
      : `<p class="empty">${model.calendar.ok ? 'Keine Termine, nichts fällig.' : 'Nichts fällig.'}</p>`;
  return `<section class="heute" aria-label="Heute"><h2>Heute <span class="hint">${esc(day?.label ?? dueLabel(model.today, tz))}</span></h2>${body}</section>`;
}

/** So viele Einträge zeigen „Aufgaben“ und die Inbox-Listen sofort; der Rest steckt hinter „N weitere“. */
const SHOWN = 5;

/**
 * Liste mit den ersten Einträgen, der Rest in `<details>` (klappt ohne
 * JavaScript auf). Ein einzelner Überhang bleibt sichtbar: „1 weitere“ wäre so
 * hoch wie der Eintrag selbst. `keep` ist die Kennung, über die
 * `/static/cockpit.js` das Aufgeklappte nach einer Aktion offen hält.
 */
function capped(items, keep, attrs = '') {
  const cut = items.length > SHOWN + 1 ? SHOWN : items.length;
  const rest = items.slice(cut);
  return `<ul${attrs}>${items.slice(0, cut).join('')}</ul>${
    rest.length ? `<details class="more-items" data-keep="${keep}"><summary>${rest.length} weitere</summary><ul${attrs}>${rest.join('')}</ul></details>` : ''
  }`;
}

function tasksSection(model, tz, ctx) {
  const t = model.tasks;
  let body;
  if (!t.ok) body = problem(t);
  else if (!t.data.length) body = '<p class="empty">Nichts in Arbeit, nichts überfällig.</p>';
  else body = capped(t.data.map((x) => taskItem(x, tz, ctx, { area: true })), 'aufgaben-mehr');
  return `<section class="tasks"><h2>Aufgaben <span class="hint">in Arbeit und überfällig</span>${t.ok && t.data.length ? ` <span class="count-badge">${t.data.length}</span>` : ''}</h2>${body}</section>`;
}

/**
 * Inbox-Liste, die das Script nach dem Erfassen ergänzt (vorn in der ersten
 * Liste); leer zeigt sie „Leer.“. Beide Teile tragen `data-list`, daran
 * erkennt `/static/offline.js` die Einträge der Inbox.
 */
const inboxList = (name, items) =>
  `${items.length ? '' : `<p class="empty" data-empty="${name}">Leer.</p>`}${capped(items, `${name}-mehr`, ` data-list="${name}"${items.length ? '' : ' hidden'}`)}`;

function inboxSection(model, tz, vaultName, ctx) {
  const { vault, zunder, folder } = model.inbox;
  let notes;
  if (!vault.ok) notes = problem(vault);
  else {
    notes = inboxList('vault-inbox', vault.data
      .map((n) => {
        const link = obsidianLink(n.path, vaultName);
        const title = esc(n.title ?? n.path.split('/').pop().replace(/\.md$/i, ''));
        // Mit Notiz-Vorschau öffnet der Titel die Notiz im Cockpit, Obsidian bleibt daneben.
        if (ctx.write?.notes) {
          return `<li class="note"><a href="/notiz?pfad=${encodeURIComponent(n.path)}" title="${esc(n.path)}">${title}</a>${link ? `<a href="${esc(link)}" class="note-out" aria-label="${esc(`In Obsidian öffnen: ${n.title ?? n.path}`)}">Obsidian</a>` : ''}</li>`;
        }
        return `<li class="note">${link ? `<a href="${esc(link)}" title="${esc(n.path)}">${title}</a>` : `<span title="${esc(n.path)}">${title}</span>`}</li>`;
      }));
  }
  let tasks;
  if (!zunder.ok) tasks = problem(zunder);
  else tasks = inboxList('zunder-inbox', zunder.data.map((x) => taskItem(x, tz, { ...ctx, targets: model.inbox.targets }, { inbox: true })));
  const open = (vault.ok ? vault.data.length : 0) + (zunder.ok ? zunder.data.length : 0);
  return `<section id="inbox" class="inbox"><h2>Inbox${open ? ` <span class="count-badge" data-inbox-count>${open}</span>` : ''}</h2>
    <div class="inbox-lists">
    <div><h3>Vault <span class="hint">${esc(folder)}/</span></h3>${notes}</div>
    <div><h3>Zunder</h3>${tasks}</div>
    </div>
  </section>`;
}

/**
 * Schnelleingabe: eine Zeile, die beim Tippen wächst. `!` vorne macht eine
 * Zunder-Aufgabe daraus. Die Erfassungs-ID verhindert Doppelte beim Neusenden.
 */
export function captureBar(ctx, draft, focus = false) {
  const task = String(draft ?? '').trimStart().startsWith('!');
  return `<form method="post" action="/aktion/erfassen" class="capture" data-mode="${task ? 'task' : 'note'}">
  <input type="hidden" name="csrf" value="${esc(ctx.write.csrf)}">
  <input type="hidden" name="back" value="${esc(ctx.back)}">
  <input type="hidden" name="cid" value="${esc(ctx.write.captureId)}">
  <label class="capture-field">
    <span class="sr-only">Schnelleingabe</span>
    <span class="capture-mode" aria-hidden="true"><span class="as-note">Notiz</span><span class="as-task">Aufgabe</span></span>
    <textarea name="text" rows="1" maxlength="20000" enterkeyhint="send" autocomplete="off"${focus ? ' autofocus' : ''}
      placeholder="Gedanke festhalten … mit ! vorne wird es eine Zunder-Aufgabe">${esc(draft ?? '')}</textarea>
    <kbd class="capture-key" title="Mit / oder n hierher springen">/</kbd>
  </label>
  <button type="submit" class="primary"><svg viewBox="0 0 24 24" class="icon send" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg><span class="capture-label">${task ? 'Aufgabe anlegen' : 'Notiz anlegen'}</span></button>
</form>
<p class="capture-preview" data-capture-preview aria-live="polite" hidden></p>`;
}

/** Meldung nach einer Aktion ohne JavaScript, mit Rückgängig als Formular. */
export function flashToast(flash, ctx) {
  if (!flash?.message) return '';
  const undo =
    flash.undo?.action?.startsWith('/aktion/') && ctx.write
      ? `<form method="post" action="${esc(flash.undo.action)}" class="act">${hidden({ csrf: ctx.write.csrf, back: ctx.back, ...flash.undo.fields })}<button type="submit" class="toast-action">Rückgängig</button></form>`
      : '';
  const kind = flash.kind === 'error' ? 'error' : 'ok';
  // Weiter-Link (etwa „Source-Page öffnen“ nach dem Ingest): nur Pfade dieses Cockpits.
  const link = typeof flash.link?.href === 'string' && /^\/(?!\/)[^\\\s]*$/.test(flash.link.href) && flash.link.label ? `<a href="${esc(flash.link.href)}" class="toast-action">${esc(flash.link.label)}</a>` : '';
  return `<div class="toast ${kind}" role="${kind === 'error' ? 'alert' : 'status'}"><span class="toast-text">${esc(flash.message)}</span>${link}${undo}<button type="button" class="toast-close" aria-label="Schließen">×</button></div>`;
}

/**
 * Blättern zwischen den Wochen (Woche, Planen, Rückblick). `href(id)` liefert
 * die Adresse einer Woche, `href(null)` die der laufenden. Schmal bleiben nur
 * die Pfeile (die KW steht im `aria-label`) und „Heute“ statt „Diese Woche“,
 * damit Umschalter und Blättern in eine Zeile passen.
 */
export function weekPager(w, href, { verb = '' } = {}) {
  const prev = Number(w.prev.slice(6));
  const next = Number(w.next.slice(6));
  return `<nav class="pager" aria-label="Wochen">
    <a href="${esc(href(w.prev))}" rel="prev" class="pager-step" aria-label="Vorige Woche${verb}, KW ${prev}"><span aria-hidden="true">‹</span> <span class="pager-kw">KW ${prev}</span></a>
    ${w.current ? '<span class="pager-now" aria-current="date">Diese Woche</span>' : `<a href="${esc(href(null))}" class="pager-now" aria-label="Diese Woche"><span class="pager-kw">Diese Woche</span><span class="pager-short" aria-hidden="true">Heute</span></a>`}
    <a href="${esc(href(w.next))}" rel="next" class="pager-step" aria-label="Nächste Woche${verb}, KW ${next}"><span class="pager-kw">KW ${next}</span> <span aria-hidden="true">›</span></a>
  </nav>`;
}

/**
 * @param {object} [opts.write]  `{ csrf, captureId }`, wenn die Seite schreiben darf
 * @param {string} [opts.back]   Rücksprung nach einer Aktion ohne JavaScript
 * @param {object} [opts.flash]  `{ kind, message, undo }` aus der letzten Aktion
 * @param {string} [opts.draft]  Text, der nach einem Fehler wieder ins Eingabefeld kommt
 * @param {string} [opts.alert]  Hinweis auf gestörte Dienste für die Kopfzeile (health-render.js)
 */
export function renderWeek(model, { user = null, write = null, back = '/', flash = null, draft = null, focus = false, alert = '' } = {}) {
  const { tz, vaultName } = model;
  const w = model.week;
  const title = weekTitle(w);
  const ctx = { write, back, week: w, today: model.today ?? null };
  return `<!doctype html>
<html lang="de">
${head(title.short, { script: Boolean(write) })}
<body class="page-week">
${appHeader({ current: 'woche', user, alert })}
<div class="page-head">
  <h1>${esc(title.short)} <span class="range">${esc(title.range)}</span></h1>
  <div class="page-tools">
  ${weekSwitch(w.id, 'woche', { plan: Boolean(write?.plan), thisWeek: w.current })}
  ${weekPager(w, (id) => (id ? `/?woche=${id}` : '/'))}
  </div>
</div>
${write ? `<div class="capture-wrap">${captureBar(ctx, draft, focus)}</div>` : ''}
<main class="week-main${w.current ? ' today-first' : ''}">
${burningBar(model, tz, ctx)}
${heuteSection(model, tz, ctx)}
${feuerSection(model, tz, vaultName, ctx)}
${rocksSection(model, tz, ctx)}
${calendarSection(model, tz)}
<div class="columns">
${tasksSection(model, tz, ctx)}
${inboxSection(model, tz, vaultName, ctx)}
</div>
</main>
<div class="toasts" aria-live="polite">${flashToast(flash, ctx)}</div>
</body>
</html>`;
}

/** Kleines Schild für Zustände: `ok`, `warn`, `off` oder neutral. */
const pill = (text, tone = '') => `<span class="pill${tone ? ` ${tone}` : ''}">${text}</span>`;

/**
 * Ein Kalender: kompakte Zeile (Name, Art, Erreichbarkeit), „Bearbeiten“
 * klappt die Felder auf. Benutzer und Passwort zeigt die Seite bei CalDAV
 * immer, bei iCal-Abos nur nach „Mit Anmeldung“; „Nur diese Kalender“ nur bei
 * CalDAV. Das regelt CSS (`:has`), das Formular bleibt ohne JavaScript gleich.
 */
function calendarRow(c, i, check) {
  const isNew = !c;
  const v = (k) => (c ? esc(c[k] ?? '') : '');
  const kind = c?.kind ?? 'ical';
  const status = !check
    ? ''
    : check.ok
      ? pill(`✓ ${check.count} ${check.count === 1 ? 'Termin' : 'Termine'} diese Woche`, 'ok')
      : pill(esc(check.error), 'warn');
  const summary = isNew
    ? `<summary class="cal-add"><span aria-hidden="true">＋</span> Neuer Kalender</summary>`
    : `<summary class="cal-row">
        <span class="cal-name">${esc(c.name)}</span>
        <span class="cal-meta">${esc(KIND_LABEL[c.kind] ?? c.kind)}${hostOf(c.url) ? ` · ${esc(hostOf(c.url))}` : ''}</span>
        ${status}
        <span class="cal-edit">Bearbeiten</span>
      </summary>`;
  return `<details class="cal${isNew ? ' cal-new' : ''}"${check && !check.ok ? ' data-problem' : ''}>
    ${summary}
    <div class="cal-body">
    ${isNew ? '' : `<input type="hidden" name="cal.${i}.id" value="${v('id')}">`}
    <div class="grid">
      <label>Name<input name="cal.${i}.name" value="${v('name')}" maxlength="80" placeholder="z. B. Privat"></label>
      <label>Art<select name="cal.${i}.kind" class="cal-kind">
        ${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}"${k === kind ? ' selected' : ''}>${l}</option>`).join('')}
      </select></label>
      <label class="wide"><span>Adresse <span class="hint only-ical">die geheime .ics-Adresse, wie Kalender-Apps sie zum Teilen anbieten</span><span class="hint only-caldav">Kalender-Home oder ein einzelner Kalender</span></span><input name="cal.${i}.url" type="text" inputmode="url" autocomplete="off"
        placeholder="${isNew ? 'https://… oder webcal://…' : `${esc(maskUrl(c.url))} (leer lassen = unverändert)`}"></label>
      <label class="checkline wide auth-toggle only-ical"><input type="checkbox" name="cal.${i}.auth" value="1"${c?.username ? ' checked' : ''}> Mit Anmeldung <span class="hint">(selten nötig)</span></label>
      <label class="auth"><span>Benutzer</span><input name="cal.${i}.username" value="${v('username')}" autocomplete="off"></label>
      <label class="auth"><span>Passwort <span class="hint only-caldav">App-Passwort</span></span><input name="cal.${i}.password" type="password" autocomplete="new-password"
        placeholder="${c?.password ? 'gesetzt (leer lassen = unverändert)' : ''}"></label>
      <label class="wide only-caldav"><span>Nur diese Kalender <span class="hint">Anzeigenamen mit Komma; leer = alle</span></span><input name="cal.${i}.filter" value="${c ? esc((c.filter ?? []).join(', ')) : ''}"></label>
    </div>
    ${isNew ? '' : `<div class="cal-actions"><button type="submit" name="cal.${i}.remove" value="1" class="btn quiet danger">Kalender entfernen</button></div>`}
    </div>
  </details>`;
}

/** Abschnitt „API-Tokens“: eigene Formulare, damit „Speichern“ oben die Tokens nie berührt. */

function tokenSection(tokens, created, tz, token) {
  const date = (iso) => new Date(iso).toLocaleDateString('de-DE', { timeZone: tz });
  const rows = tokens
    .map(
      (t) => `<li><span class="token-name">${esc(t.name)} ${pill(esc(SCOPE_LABEL[t.scope] ?? t.scope))}<span class="meta">angelegt am ${esc(date(t.createdAt))}</span></span>
    <form method="post" action="/einstellungen/tokens/widerrufen">${token}<input type="hidden" name="id" value="${esc(t.id)}"><button type="submit" class="btn quiet danger">Widerrufen</button></form></li>`,
    )
    .join('');
  return `<section id="tokens">
  <h2>API-Tokens ${pill(tokens.length ? String(tokens.length) : 'keine')}</h2>
  <p class="meta">Für Kurzbefehle und Raycast. <b>Suche</b> darf <code>GET /api/search</code> (ohne vertrauliche Ordner), <b>Capture</b> darf <code>/capture</code> und kann nur neue Notizen und Zunder-Aufgaben anlegen. <b>Lesestapel</b> darf <code>/lesestapel/speichern</code> und legt nur Artikel und PDFs in den Eingang des Lesestapels. <b>App</b> ist der Geräte-Token der iOS-App (legt sie beim Anmelden selbst an): <code>/api/app/…</code> und alles, was Lesestapel darf. <b>Dokumente</b> darf <code>/dokumente/hochladen</code> und legt nur Dateien in den Eingang der <a href="/dokumente">Dokumente</a>.</p>
  ${created ? `<div class="created"><p class="notice">${esc(SCOPE_LABEL[created.scope] ?? '')}-Token „${esc(created.name)}“ angelegt. Jetzt kopieren, er wird nicht noch einmal angezeigt:</p><p><code>${esc(created.token)}</code></p></div>` : ''}
  ${rows ? `<ul class="tokens">${rows}</ul>` : '<p class="empty">Noch keine Tokens.</p>'}
  <details class="cal cal-new token-add">
    <summary class="cal-add"><span aria-hidden="true">＋</span> Neuer Token</summary>
    <form method="post" action="/einstellungen/tokens" class="token-new cal-body">${token}
      <label>Name<input name="name" maxlength="80" required placeholder="z. B. Raycast"></label>
      <label>Recht<select name="scope">${Object.entries(SCOPE_LABEL).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <button type="submit" class="primary">Token anlegen</button>
    </form>
  </details>
</section>`;
}

/** „obsidian-plugin/0.3.0“ → „Plugin 0.3.0“; Unbekanntes bleibt, wie es kam. */
export const clientLabel = (client) => {
  const m = /^obsidian-plugin\/(.+)$/.exec(client ?? '');
  return m ? `Plugin ${m[1]}` : (client ?? null);
};

/**
 * Abschnitt „Sync-Geräte“ (VCP-123): je Gerät ein Token mit dem Recht „Sync“.
 * Ein neues Gerät zeigt einmal Einrichtungslink und QR-Code fürs Plugin.
 * Eigene Formulare wie bei den API-Tokens.
 */
function deviceSection({ on, readOnly, devices }, createdDevice, publicUrl, tz, token, now = Date.now()) {
  const date = (iso) => new Date(iso).toLocaleDateString('de-DE', { timeZone: tz });
  const rows = devices
    .map((dev) => {
      const client = clientLabel(dev.client);
      const facts = [
        `zuletzt gesehen ${dev.seenAt ? esc(when(dev.seenAt, tz, now)) : 'noch nie'}`,
        `letzter Abgleich ${dev.lastSyncAt ? esc(when(dev.lastSyncAt, tz, now)) : '–'}`,
        `angelegt am ${esc(date(dev.createdAt))}`,
      ];
      return `<li><span class="token-name">${esc(dev.name)} ${client ? pill(esc(client)) : pill('noch nicht verbunden', 'off')}<span class="meta">${facts.join(' · ')}</span></span>
    <form method="post" action="/einstellungen/geraete/widerrufen">${token}<input type="hidden" name="id" value="${esc(dev.id)}"><button type="submit" class="btn quiet danger">Widerrufen</button></form></li>`;
    })
    .join('');
  const state = !on
    ? '<p class="meta">Der eigene Sync ist gerade aus (siehe <a href="#sync">Sync</a>): Geräte lassen sich schon anlegen, verbinden sich aber erst, wenn er an ist oder der Schattenbetrieb läuft.</p>'
    : readOnly
      ? '<p class="meta">Schattenbetrieb: Die Geräte vergleichen nur, Abweichungen stehen unter <a href="/zustand">Zustand → Sync</a>.</p>'
      : '';
  const created = createdDevice
    ? `<div class="created device-created">
    <p class="notice">Gerät „${esc(createdDevice.name)}“ angelegt. Auf dem Gerät mit dem Plugin „Cockpit Sync“ den QR-Code mit der Kamera scannen oder den Link antippen; Obsidian fragt, bevor es übernimmt. Wird nicht noch einmal angezeigt.</p>
    <div class="device-setup">
      ${qrSvg(createdDevice.link, { label: `QR-Code zum Einrichten von „${createdDevice.name}“` })}
      <div>
        <p><a class="btn primary" href="${esc(createdDevice.link)}">In Obsidian einrichten</a></p>
        <p class="meta">Oder im Plugin von Hand eintragen:</p>
        <p class="meta">Cockpit-URL</p><p><code>${esc(publicUrl ?? '')}</code></p>
        <p class="meta">Geräte-Token</p><p><code>${esc(createdDevice.token)}</code></p>
      </div>
    </div>
  </div>`
    : '';
  return `<section id="geraete">
  <h2>Sync-Geräte ${pill(devices.length ? String(devices.length) : 'keine')}</h2>
  <p class="meta">Jedes Gerät des eigenen Syncs (Obsidian-Plugin „Cockpit Sync“) hat einen eigenen Token. Er liest und schreibt den ganzen Vault, auch vertrauliche Ordner. Widerrufen wirkt sofort: Das Gerät kann danach nicht mehr abgleichen.</p>
  ${state}
  ${created}
  ${rows ? `<ul class="tokens devices">${rows}</ul>` : '<p class="empty">Noch keine Geräte.</p>'}
  <details class="cal cal-new token-add"${devices.length ? '' : ' open'}>
    <summary class="cal-add"><span aria-hidden="true">＋</span> Neues Gerät</summary>
    <form method="post" action="/einstellungen/geraete" class="token-new cal-body">${token}
      <label>Name<input name="name" maxlength="80" required placeholder="z. B. iPhone"></label>
      <button type="submit" class="primary">Gerät anlegen</button>
    </form>
  </details>
</section>`;
}

/** Abschnitt „Kurzbefehle“: die signierten iOS-Kurzbefehle zum Laden. */
function shortcutSection(shortcuts, captureEnabled) {
  const items = shortcuts
    .map((s) => `<li><a href="/kurzbefehle/${esc(s.slug)}.shortcut" download="${esc(s.file)}" class="btn">${esc(s.title)}</a> <span class="meta">${esc(s.text)}</span></li>`)
    .join('');
  return `<section id="kurzbefehle">
  <h2>Kurzbefehle</h2>
  <p class="meta">Auf dem iPhone antippen und importieren. Beim Import fragt iOS nach einem Token: „Zum Lesestapel“ braucht das Recht „Lesestapel“, die übrigen das Recht „Capture“${captureEnabled ? '' : ' (noch keiner angelegt, siehe <a href="#tokens">API-Tokens</a>)'}.</p>
  <ul class="shortcuts">${items}</ul>
</section>`;
}

/**
 * Einstellungsseite. Passwörter, Tokens und Kalenderadressen werden nie
 * zurückgegeben: Ein leeres Feld behält den gespeicherten Wert. Links eine
 * Sprungleiste mit dem Stand jedes Abschnitts, auf dem iPhone oben als Leiste.
 */
/** Ein Knopf der Bereichsliste; abgeschaltet, wo er nichts bewegen würde. */
const areaMove = (i, dir, symbol, label, name, off) =>
  `<button type="submit" name="areaOrder.move" value="${i}:${dir}" class="area-move" aria-label="${esc(`${name} ${label}`)}" title="${esc(label)}"${off ? ' disabled' : ''}>${symbol}</button>`;

/**
 * „Reihenfolge der Bereiche“ (VCP-147). Mit Bereichen aus Zunder eine Liste zum
 * Umsortieren: Jeder Knopf schickt das Formular ab (ohne JavaScript bedienbar),
 * speichert und springt zur Zeile. Ohne Zunder (oder ohne Antwort) das Textfeld.
 */
function areaOrderField(order, areas) {
  const rows = areas?.names?.length ? areaOrderRows(order, areas.names) : [];
  const hint = '<p class="meta area-order-hint">Big Rocks und Planung zeigen die Lebensbereiche in dieser Reihenfolge, das Wichtigste zuerst. Bereiche, die hier fehlen, folgen alphabetisch dahinter.</p>';
  if (!rows.length) {
    return `<label class="field area-order"><span>Reihenfolge der Bereiche <span class="hint">ein Name pro Zeile, wie in Zunder; leer = alphabetisch</span></span><textarea name="areaOrder" rows="${Math.min(12, Math.max(4, order.length + 1))}" autocomplete="off" spellcheck="false" placeholder="Selbstverwirklichung&#10;Partnerschaft&#10;Arbeit">${esc(order.join('\n'))}</textarea></label>
  ${hint}${areas?.error ? `\n  <p class="meta area-order-hint">${esc(areas.error)}, deshalb als Text.</p>` : ''}`;
  }
  const last = rows.length - 1;
  const items = rows
    .map((r, i) => {
      const tag = r.gone ? ' <span class="pill warn">nicht mehr in Zunder</span>' : !r.ranked && order.length ? ' <span class="hint">alphabetisch</span>' : '';
      const moves = r.gone
        ? `<button type="submit" name="areaOrder.move" value="${i}:weg" class="chip quiet" aria-label="${esc(`${r.name} entfernen`)}">Entfernen</button>`
        : [
            areaMove(i, 'oben', '⤒', 'ganz nach oben', r.name, i === 0),
            areaMove(i, 'hoch', '↑', 'nach oben', r.name, i === 0),
            areaMove(i, 'runter', '↓', 'nach unten', r.name, i === last),
            areaMove(i, 'unten', '⤓', 'ganz nach unten', r.name, i === last),
          ].join('');
      return `<li id="bereich-${i}"${r.gone ? ' class="gone"' : ''}><input type="hidden" name="areaOrder.item" value="${esc(r.name)}"><span class="area-rank" aria-hidden="true">${i + 1}</span><span class="area-name">${esc(r.name)}${tag}</span><span class="area-moves">${moves}</span></li>`;
    })
    .join('');
  return `<div class="field area-order" id="bereiche"><span id="bereiche-titel">Reihenfolge der Bereiche <span class="hint">aus Zunder, oben = zuerst; jeder Pfeil speichert</span></span>
  <ol class="area-order-list" aria-labelledby="bereiche-titel">${items}</ol>
  ${order.length ? '<p class="area-order-reset"><button type="submit" name="areaOrder.move" value="alphabetisch" class="chip quiet">Wieder alphabetisch</button></p>' : ''}
  </div>
  <p class="meta area-order-hint">Big Rocks und Planung zeigen die Lebensbereiche in dieser Reihenfolge, das Wichtigste zuerst. Neue Bereiche aus Zunder stehen am Ende.</p>`;
}

export function renderSettings({ areas = null, stored, defaults, checks = {}, notice = null, error = null, tokens = null, created = null, syncDevices = null, createdDevice = null, publicUrl = null, shortcuts = [], captureEnabled = false, tz = 'Europe/Berlin', user = null, csrf = '', backup = null, health = false, documents = false, flameCalendars = null }) {
  const d = defaults;
  const calendar = calendarChoice(stored.sheet?.flameCalendar, flameCalendars);
  const token = `<input type="hidden" name="csrf" value="${esc(csrf)}">`;
  // Stand je Abschnitt (Text ohne HTML), derselbe wie in `/api/einstellungen`.
  const states = Object.fromEntries(Object.entries(sectionStates({ stored, defaults: d, checks })).map(([k, v]) => [k, v && [esc(v[0]), v[1]]]));
  const { kalender: cal, zunder, mail, embeddings: embed, bruecke: bridge, 'feuer-notiz': flameNote, sync, lesestapel: reading } = states;
  if (syncDevices) states.geraete = syncDevices.devices.length ? [`${syncDevices.devices.length} ${syncDevices.devices.length === 1 ? 'Gerät' : 'Geräte'}`, 'ok'] : ['keine', 'off'];
  const rows = stored.calendars.map((c, i) => calendarRow(c, i, checks[c.id])).join('');
  const nav = sectionNav({ devices: Boolean(syncDevices), tokens: Boolean(tokens), shortcuts: shortcuts.length > 0, backup: Boolean(backup) }).map(([id, label]) => [id, label, states[id] ?? null]);
  const head2 = (title, state) => `<h2>${title}${state ? ` ${pill(state[0], state[1])}` : ''}</h2>`;
  return `<!doctype html>
<html lang="de">
${head('Einstellungen')}
<body class="page-settings">
${appHeader({ current: 'einstellungen', user })}
<div class="page-head"><h1>Einstellungen</h1>${documents || health ? `<div class="page-actions">${documents ? '<a href="/dokumente" class="btn">Dokumente</a>' : ''}${health ? '<a href="/zustand" class="btn">Zustand der Dienste</a>' : ''}</div>` : ''}</div>
<main class="settings">
<nav class="settings-nav" aria-label="Abschnitte">${nav
    .map(([id, label, state]) => `<a href="#${id}">${state ? `<span class="dot ${state[1]}" aria-hidden="true"></span>` : '<span class="dot" aria-hidden="true"></span>'}${label}</a>`)
    .join('')}</nav>
<div class="settings-body">
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
${error ? `<p class="problem">${esc(error)}</p>` : ''}
${backupHint(backup)}
<form method="post" action="/einstellungen">${token}
<button type="submit" class="sr-only" tabindex="-1" aria-hidden="true">Speichern</button>
<input type="hidden" name="cal.auth" value="1">
<section id="kalender">
  ${head2('Kalender', cal)}
  <p class="meta">Termine aus iCal-Abos (z. B. Outlook, Google) und CalDAV (z. B. Fastmail, iCloud) erscheinen in der Woche.</p>
  <div class="cal-list">
  ${rows}
  ${calendarRow(null, stored.calendars.length)}
  </div>
  <label class="field"><span>Ausgeblendete Termine <span class="hint">Titel, durch Komma getrennt; leer = alle zeigen</span></span><input name="hiddenEvents" value="${esc((stored.hiddenEvents ?? DEFAULT_HIDDEN_EVENTS).join(', '))}"></label>
</section>
<section id="zunder">
  ${head2('Zunder', zunder)}
  <p class="meta">Eigener Zugang statt dem aus der Umgebung. Leer lassen, um den aus der Umgebung zu nutzen.</p>
  <div class="grid">
    <label>Adresse<input name="zunder.url" value="${esc(stored.zunder.url ?? '')}" placeholder="${esc(d.zunderUrl ?? 'https://zunder.example')}"></label>
    <label><span>API-Token <span class="hint">zt_…</span></span><input name="zunder.token" type="password" autocomplete="new-password"
      placeholder="${stored.zunder.token ? 'gesetzt (leer lassen = unverändert)' : ''}"></label>
  </div>
  ${stored.zunder.token ? '<label class="checkline"><input type="checkbox" name="zunder.clear" value="1"> eigenen Zugang löschen</label>' : ''}
</section>
<section id="bruecke">
  ${head2('Zunder-Brücke', bridge)}
  <p class="meta">Offene Checkboxen mit dem Tag werden Zunder-Aufgaben, Abhaken gleicht sich in beide Richtungen ab.</p>
  <div class="grid">
    <label>Brücke<select name="bridge.enabled">
      <option value=""${stored.bridge.enabled === null ? ' selected' : ''}>Standard (${d.bridgeEnabled ? 'an' : 'aus'})</option>
      <option value="an"${stored.bridge.enabled === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.bridge.enabled === false ? ' selected' : ''}>aus</option>
    </select></label>
    <label><span>Tag <span class="hint">ohne #</span></span><input name="bridge.tag" value="${esc(stored.bridge.tag ?? '')}" placeholder="${esc(d.bridgeTag)}"></label>
  </div>
</section>
<section id="feuer-notiz">
  ${head2('Feuer-Notiz', flameNote)}
  <p class="meta">Trägt die Flammen der Woche mit den in Zunder gemessenen Minuten in den Abschnitt „Flammen“ der Feuer-Notiz ein, nach jedem Stopp und im Reindex-Intervall. Geschrieben wird nur zwischen den Markern <code>cockpit:flammen</code>.</p>
  <div class="grid">
    <label>Flammen eintragen<select name="flameNote.enabled">
      <option value=""${stored.flameNote?.enabled == null ? ' selected' : ''}>Standard (${(d.flameNoteEnabled ?? true) ? 'an' : 'aus'})</option>
      <option value="an"${stored.flameNote?.enabled === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.flameNote?.enabled === false ? ' selected' : ''}>aus</option>
    </select></label>
  </div>
</section>
<section id="mail">
  ${head2('Mail', mail)}
  <p class="meta">Holt Mails aus einem Fastmail-Ordner ab und macht Notizen daraus, mit <code>!</code> im Betreff Zunder-Aufgaben.</p>
  <div class="grid">
    <label><span>Fastmail-API-Token <span class="hint">nur Mail</span></span><input name="mail.token" type="password" autocomplete="new-password"
      placeholder="${stored.mail.token ? 'gesetzt (leer lassen = unverändert)' : ''}"></label>
    <label><span>Freigegebene Absender <span class="hint">mit Komma</span></span><input name="mail.senders" value="${esc(stored.mail.senders.join(', '))}" placeholder="${esc(d.mailSenders.join(', ') || 'r@example.dev, @example.dev')}"></label>
  </div>
  <details class="more">
    <summary>Ordner und Abstand</summary>
    <div class="grid">
      <label>Ordner zum Abholen<input name="mail.mailbox" value="${esc(stored.mail.mailbox ?? '')}" placeholder="${esc(d.mailbox)}"></label>
      <label>Ablage danach<input name="mail.doneMailbox" value="${esc(stored.mail.doneMailbox ?? '')}" placeholder="${esc(d.doneMailbox)}"></label>
      <label>Abstand in Minuten<input name="mail.pollMinutes" inputmode="numeric" value="${esc(stored.mail.pollMinutes ?? '')}" placeholder="${esc(d.mailPollMinutes)}"></label>
    </div>
  </details>
  ${stored.mail.token ? '<label class="checkline"><input type="checkbox" name="mail.clear" value="1"> eigenen Token löschen</label>' : ''}
</section>
<section id="lesestapel">
  ${head2('Lesestapel', reading)}
  <p class="meta">Gelesene Texte mit Markierungen kommen als Notiz in diesen Ordner, jede Markierung mit Block-ID zum Verlinken. Laterne schreibt danach nur den Bereich „Markierungen“ neu; in vertraulichen und Readwise-Ordnern legt es nichts an. Verworfenes, das ungelesen auf „Weg“ steht, löscht es nach so vielen Tagen (0 = nie); Gelesenes und Markiertes bleibt.</p>
  <div class="grid">
    <label>Ordner im Vault<input name="readingNotes.folder" value="${esc(stored.readingNotes?.folder ?? '')}" placeholder="${esc(d.readingNotesFolder ?? 'raw')}"></label>
    <label>Verworfenes löschen nach Tagen<input name="readingNotes.trashDays" inputmode="numeric" value="${esc(stored.readingNotes?.trashDays ?? '')}" placeholder="${esc(d.readingTrashDays ?? 30)}"></label>
  </div>
  <h3>Claude</h3>
  <p class="meta">${esc(CLAUDE_INTRO)}</p>
  <div class="grid">
    <label><span>Claude-API-Key <span class="hint">sk-ant-…, leer = aus</span></span><input name="claude.apiKey" type="password" autocomplete="new-password"
      placeholder="${stored.claude?.apiKey ? 'gesetzt (leer lassen = unverändert)' : ''}"></label>
  </div>
  ${stored.claude?.apiKey ? '<label class="checkline"><input type="checkbox" name="claude.clear" value="1"> Key löschen, nur das Abo nutzen</label>' : ''}
  <h3>Fragen</h3>
  <p class="meta">${esc(FRAGEN_INTRO)}</p>
  <div class="grid">
    <label><span>Claude-Modell <span class="hint">sonnet schont das Abo</span></span><input name="episodes.model" value="${esc(stored.episodes?.model ?? '')}" placeholder="${esc(d.episodeModel ?? 'sonnet')}"></label>
  </div>
  <h3>Ingest ins Wiki</h3>
  <p class="meta">Claude entwirft für Texte im Stapel, was ins Mycel-Wiki kommt (Source-Page, Verknüpfungen, Vorschläge); ins Wiki kommt erst, was du unter Lesen → Ingest abhakst. Nachts entstehen Entwürfe für Stapel-Texte ohne Entwurf, über dasselbe Abo wie Fragen (<code>CLAUDE_CODE_OAUTH_TOKEN</code>). Nach dem Übernehmen pflanzt ein Agent die Quelle ein: Er arbeitet sie in die Seiten ein, an die sie andockt, und hält Widersprüche als Spannung fest; er ergänzt nur und schreibt nur unter <code>wiki/</code>.</p>
  <div class="grid">
    <label>Ingest nachts entwerfen<select name="ingest.nightly">
      <option value=""${stored.ingest?.nightly == null ? ' selected' : ''}>Standard (${(d.ingestNightly ?? true) ? 'an' : 'aus'})</option>
      <option value="an"${stored.ingest?.nightly === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.ingest?.nightly === false ? ' selected' : ''}>aus</option>
    </select></label>
    <label><span>Uhrzeit <span class="hint">volle Stunde, 0–23</span></span><input name="ingest.hour" inputmode="numeric" value="${esc(stored.ingest?.hour ?? '')}" placeholder="${esc(d.ingestHour ?? 3)}"></label>
    <label><span>Claude-Modell <span class="hint">sonnet schont das Abo</span></span><input name="ingest.model" value="${esc(stored.ingest?.model ?? '')}" placeholder="${esc(d.ingestModel ?? 'sonnet')}"></label>
    <label><span>Höchstens je Nacht <span class="hint">Texte</span></span><input name="ingest.limit" inputmode="numeric" value="${esc(stored.ingest?.limit ?? '')}" placeholder="${esc(d.ingestLimit ?? 20)}"></label>
    <label><span>Danach einpflanzen <span class="hint">Agent arbeitet Übernommenes in die Seiten ein</span></span><select name="ingest.agent">
      <option value=""${stored.ingest?.agent == null ? ' selected' : ''}>Standard (${(d.ingestAgent ?? true) ? 'an' : 'aus'})</option>
      <option value="an"${stored.ingest?.agent === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.ingest?.agent === false ? ' selected' : ''}>aus</option>
    </select></label>
  </div>
  <h3>Traum</h3>
  <p class="meta">Nachts konsolidiert Claude das Journal ins Wiki, sichert jede Änderung und legt einen Bericht unter <code>_System/traeume</code> ab. Braucht <code>CLAUDE_CODE_OAUTH_TOKEN</code>.</p>
  <div class="grid">
    <label>Traum nachts ausführen<select name="traum.nightly">
      <option value=""${stored.traum?.nightly == null ? ' selected' : ''}>Standard (${(d.traumNightly ?? false) ? 'an' : 'aus'})</option>
      <option value="an"${stored.traum?.nightly === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.traum?.nightly === false ? ' selected' : ''}>aus</option>
    </select></label>
    <label><span>Uhrzeit <span class="hint">volle Stunde, 0–23</span></span><input name="traum.hour" inputmode="numeric" value="${esc(stored.traum?.hour ?? '')}" placeholder="${esc(d.traumHour ?? 5)}"></label>
    <label><span>Modell <span class="hint">sonnet schont das Abo</span></span><input name="traum.model" value="${esc(stored.traum?.model ?? '')}" placeholder="${esc(d.traumModel ?? 'sonnet')}"></label>
    <label><span>Rückstau je Nacht <span class="hint">Journal-Einträge, 1–200</span></span><input name="traum.quota" inputmode="numeric" value="${esc(stored.traum?.quota ?? '')}" placeholder="${esc(d.traumQuota ?? 40)}"></label>
    <label><span>Höchstens Seiten je Lauf <span class="hint">1–100</span></span><input name="traum.maxPages" inputmode="numeric" value="${esc(stored.traum?.maxPages ?? '')}" placeholder="${esc(d.traumMaxPages ?? 30)}"></label>
    <label><span>Widersprüche bearbeiten <span class="hint">erst einschalten, wenn das neue mycel.py im Image ist</span></span><select name="traum.conflicts">
      <option value=""${stored.traum?.conflicts == null ? ' selected' : ''}>Standard (${(d.traumConflicts ?? false) ? 'an' : 'aus'})</option>
      <option value="an"${stored.traum?.conflicts === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.traum?.conflicts === false ? ' selected' : ''}>aus</option>
    </select></label>
    <label><span>Zunder-Aufgaben anlegen <span class="hint">Laterne legt an, was der Traum vorschlägt; braucht Zunder</span></span><select name="traum.tasks">
      <option value=""${stored.traum?.tasks == null ? ' selected' : ''}>Standard (${(d.traumTasks ?? false) ? 'an' : 'aus'})</option>
      <option value="an"${stored.traum?.tasks === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.traum?.tasks === false ? ' selected' : ''}>aus</option>
    </select></label>
    <label><span>Höchstens Aufgaben je Nacht <span class="hint">1–20</span></span><input name="traum.maxTasks" inputmode="numeric" value="${esc(stored.traum?.maxTasks ?? '')}" placeholder="${esc(d.traumMaxTasks ?? 3)}"></label>
  </div>
  <h3>Tagesbogen</h3>
  <p class="meta">Claude bereitet Planung und Abschluss des Tages vor und wertet die Antworten aus. Dafür gehen Aufgaben, Termine und Auszüge der Tagesnotiz an Claude. Ausgefüllt wird in der App. Braucht <code>CLAUDE_CODE_OAUTH_TOKEN</code>, sonst gibt es einen festen Kurzbogen.</p>
  <div class="grid">
    <label>Tagesbogen<select name="sheet.enabled">
      <option value=""${stored.sheet?.enabled == null ? ' selected' : ''}>Standard (${(d.sheetEnabled ?? false) ? 'an' : 'aus'})</option>
      <option value="an"${stored.sheet?.enabled === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.sheet?.enabled === false ? ' selected' : ''}>aus</option>
    </select></label>
    <label><span>Planung bereit ab <span class="hint">volle Stunde, 0–23</span></span><input name="sheet.planHour" inputmode="numeric" value="${esc(stored.sheet?.planHour ?? '')}" placeholder="${esc(d.sheetPlanHour ?? 5)}"></label>
    <label><span>Abschluss bereit ab <span class="hint">volle Stunde, 0–23</span></span><input name="sheet.reviewHour" inputmode="numeric" value="${esc(stored.sheet?.reviewHour ?? '')}" placeholder="${esc(d.sheetReviewHour ?? 18)}"></label>
    <label><span>Modell <span class="hint">sonnet schont das Abo</span></span><input name="sheet.model" value="${esc(stored.sheet?.model ?? '')}" placeholder="${esc(d.sheetModel ?? 'sonnet')}"></label>
    <label>Ordner der Tagesnotizen<input name="sheet.notesFolder" value="${esc(stored.sheet?.notesFolder ?? '')}" placeholder="${esc(d.sheetNotesFolder ?? 'daily-notes')}"></label>
    <label><span>Lichtung-Adresse <span class="hint">für Flammen im Kalender, leer = aus</span></span><input name="sheet.lichtungUrl" type="url" value="${esc(stored.sheet?.lichtungUrl ?? '')}"></label>
    <label>Lichtung-Token<input name="sheet.lichtungToken" type="password" autocomplete="new-password" placeholder="${stored.sheet?.lichtungToken ? 'gesetzt (leer lassen = unverändert)' : ''}"></label>
    <label><span>Kalender für Flammen <span class="hint">${esc(calendar.hint)}</span></span><select name="sheet.flameCalendar">${calendar.options.map((o) => `<option value="${esc(o.value)}"${o.value === (stored.sheet?.flameCalendar ?? '') ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
  </div>
  ${stored.sheet?.lichtungToken ? '<label class="checkline"><input type="checkbox" name="sheet.clear" value="1"> Lichtung-Token löschen</label>' : ''}
  <h3>Eingang vorsortieren</h3>
  <p class="meta">${esc(JEV_INTRO)}</p>
  <div class="grid">
    <label><span>Jev-API-Key <span class="hint">TypeSafe AI, leer = aus</span></span><input name="jev.key" type="password" autocomplete="new-password"
      placeholder="${stored.jev?.key ? 'gesetzt (leer lassen = unverändert)' : ''}"></label>
    <label><span>Version <span class="hint">feste Version, kein jev-latest</span></span><input name="jev.model" value="${esc(stored.jev?.model ?? '')}" placeholder="${esc(d.jevModel ?? '')}"></label>
  </div>
  ${stored.jev?.key ? '<label class="checkline"><input type="checkbox" name="jev.clear" value="1"> Key löschen, Vorsortieren aus</label>' : ''}
</section>
<section id="embeddings">
  ${head2('Embeddings', embed)}
  <p class="meta">Ollama-Server für die semantische Suche und ähnliche Notizen. Fehlt das Modell, lädt Laterne es selbst. Ein neues Modell bettet den Vault neu ein.</p>
  <div class="grid">
    <label>Adresse<input name="embed.url" value="${esc(stored.embed.url ?? '')}" placeholder="${esc(d.embedUrl ?? 'http://ollama:11434')}"></label>
    <label>Modell<input name="embed.model" value="${esc(stored.embed.model ?? '')}" placeholder="${esc(d.embedModel)}"></label>
  </div>
</section>
<section id="sync">
  ${head2('Sync', sync)}
  <p class="meta">${esc(SYNC_INTRO)}</p>
  <div class="grid">
    <label>Sync<select name="sync.adapter">${syncOptions(d).map((o) => `<option value="${esc(o.value)}"${(stored.sync?.adapter ?? '') === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
    <label><span>Schattenbetrieb <span class="hint">${esc(SHADOW_HINT)}</span></span><select name="sync.shadow">
      <option value=""${(stored.sync?.shadow ?? null) === null ? ' selected' : ''}>Standard (${d.syncShadow ? 'an' : 'aus'})</option>
      <option value="an"${stored.sync?.shadow === true ? ' selected' : ''}>an</option>
      <option value="aus"${stored.sync?.shadow === false ? ' selected' : ''}>aus</option>
    </select></label>
    <label><span>Nicht synchronisieren <span class="hint">${esc(EXCLUDE_HINT)}</span></span><input name="sync.exclude" value="${esc((stored.sync?.exclude ?? DEFAULT_SYNC_EXCLUDE).join(', '))}"></label>
    <label><span>Verlauf aufheben (Tage) <span class="hint">${esc(HISTORY_HINT)}</span></span><input name="sync.historyDays" inputmode="numeric" value="${esc(stored.sync?.historyDays ?? '')}" placeholder="${esc(d.syncHistoryDays ?? 365)}"></label>
  </div>
  <p class="meta">Frühere Fassungen jeder Datei und gelöschte Dateien liegen beim eigenen Sync und im Schattenbetrieb auf dem Server: <a href="/papierkorb">Papierkorb</a>, den Verlauf einer Notiz öffnet „Verlauf“ auf der Notizseite.</p>
</section>
<section id="anzeige">
  ${head2('Anzeige')}
  <div class="grid">
    <label>Zeitzone<input name="tz" value="${esc(stored.tz ?? '')}" placeholder="${esc(d.tz)}"></label>
    <label><span>Vault-Name in Obsidian <span class="hint">für Links</span></span><input name="vaultName" value="${esc(stored.vaultName ?? '')}" placeholder="${esc(d.vaultName ?? '')}"></label>
    <label>Inbox-Ordner im Vault<input name="inboxFolder" value="${esc(stored.inboxFolder ?? '')}" placeholder="${esc(d.inboxFolder)}"></label>
  </div>
  ${areaOrderField(stored.areaOrder ?? [], areas)}
</section>
${sessionSection(stored, d)}
<p class="save-bar"><span class="meta">Leere Geheimnisfelder behalten den gespeicherten Wert.</span><button type="submit" class="primary">Speichern</button></p>
</form>
${revokeForm(token)}
${syncDevices ? deviceSection(syncDevices, createdDevice, publicUrl, tz, token) : ''}
${tokens ? tokenSection(tokens, created, tz, token) : ''}
${shortcuts.length ? shortcutSection(shortcuts, captureEnabled) : ''}
${backup ? backupSection(backup, token) : ''}
</div>
</main>
</body>
</html>`;
}

export function renderMessage(title, text, { link = null } = {}) {
  return `<!doctype html>
<html lang="de">
${head(title)}
<body class="page-message"><main class="message"><a href="/" class="brand" aria-label="Laterne">${icon('flame', 'brand-mark')}<span class="brand-name">Laterne</span></a><h1>${esc(title)}</h1><p>${esc(text)}</p>${link ? `<p><a href="${esc(link.href)}" class="btn primary">${esc(link.label)}</a></p>` : ''}</main></body>
</html>`;
}
