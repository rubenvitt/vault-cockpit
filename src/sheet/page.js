import { randomUUID } from 'node:crypto';
import { ActionError } from '../cockpit/actions.js';
import { esc, head, appHeader, icon } from '../web/layout.js';
import { hidden, flashToast } from '../web/render.js';
import { fullAnswer, hasRemark, takesItems } from './blocks.js';

/**
 * Reiter „Heute“ im Web, gebaut wie der Reiter der App (ios/Cockpit/Native/Blatt/TodayScreen.swift
 * und SheetScreen.swift): `/heute` ist das Blatt eines Tages mit Wochenfokus, den Bögen, Eingang,
 * Aufgaben in der Reihenfolge aus Zunder und Terminen; `/heute/bogen` ein Bogen zum Ausfüllen
 * oder mit seiner Auswertung. Ohne JavaScript ist alles ein Formular; die Aktionen sind die der
 * App (src/sheet/http.js), dazu `/aktion/blatt/formular`, das die Felder eines Bogens in die
 * Antworten der App übersetzt. Interviews (Wochenbögen, große Rituale) laufen wie in der App
 * Abschnitt für Abschnitt (`?abschnitt=n`): Weiter sichert den Abschnitt über
 * `/aktion/blatt/formular-abschnitt`, Claude passt danach die nächsten an und entscheidet, wie viele
 * es noch werden; der letzte schickt ab. Jede Frage mit Optionen hat ein Feld für eigene Worte.
 */

export const PAGE = '/heute';
export const SHEET_PAGE = '/heute/bogen';
export const PHOENIX_PAGE = '/phoenix';

export const TITLES = {
  plan: 'Tagesplanung',
  review: 'Tagesabschluss',
  weekPlan: 'Wochenplanung',
  weekReview: 'Wochenrückblick',
  stormReview: 'Feuersturm-Rückblick',
  ashes: 'Aschezeit',
  eraReview: 'Ära-Blick',
  stormPlan: 'Sturmplanung',
  flightPlan: 'Flugplanung',
  cycleRetro: 'Zyklus-Retro',
};
const START_TITLES = {
  plan: 'Tag planen',
  review: 'Tag abschließen',
  weekPlan: 'Woche planen',
  weekReview: 'Woche abschließen',
  stormReview: 'Feuersturm abschließen',
  ashes: 'Ruhewoche beginnen',
  eraReview: 'Aufs Jahr schauen',
  stormPlan: 'Feuersturm planen',
  flightPlan: 'Flug planen',
  cycleRetro: 'Zyklus abschließen',
};
const SUBMIT_TITLES = {
  plan: 'Tag festlegen',
  review: 'Tag abschließen',
  weekPlan: 'Woche festlegen',
  weekReview: 'Woche abschließen',
  stormReview: 'Feuersturm abschließen',
  ashes: 'Festhalten',
  eraReview: 'Jahr abschließen',
  stormPlan: 'Feuersturm festlegen',
  flightPlan: 'Flug festlegen',
  cycleRetro: 'Zyklus abschließen',
};
const WEEKLY = ['weekPlan', 'weekReview'];
const PLACES = [['note', 'Notiz'], ['task', 'Aufgabe'], ['moment', 'Erlebtes']];
const DAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const utc = (date) => new Date(`${date}T12:00:00Z`);
const weekday = (date) => DAYS[utc(date).getUTCDay()];
const dayAndMonth = (date) => `${utc(date).getUTCDate()}. ${MONTHS[utc(date).getUTCMonth()]}`;
const shortDay = (date) => `${weekday(date).slice(0, 2)} ${utc(date).getUTCDate()}.${utc(date).getUTCMonth() + 1}.`;
const addDays = (date, n) => new Date(utc(date).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const hourIn = (tz, at = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: tz }).format(at));

const dayHref = (date, today) => (date === today ? PAGE : `${PAGE}?datum=${encodeURIComponent(date)}`);
const sheetHref = (kind, date) => `${SHEET_PAGE}?art=${encodeURIComponent(kind)}&datum=${encodeURIComponent(date)}`;
const form = (ctx, action, fields, inner, cls = 'act') => `<form method="post" action="${action}" class="${cls}">${hidden({ csrf: ctx.write.csrf, back: ctx.write.back, ...fields })}${inner}</form>`;

/** Der Bogen einer Art an diesem Tag, mit `busy` (Claude bereitet vor) und der Lage (`ok`, `hint`). */
export function slotOf(day, kind) {
  if (kind === 'plan' || kind === 'review') return { sheet: day[kind], busy: day.busy?.includes(kind) ?? false, ok: true, date: day.date };
  if (WEEKLY.includes(kind)) {
    const slot = day.weekly?.[kind === 'weekPlan' ? 'plan' : 'review'];
    return slot ? { ...slot, busy: Boolean(slot.busy) } : null;
  }
  const ritual = day.rituals?.find((r) => r.kind === kind);
  return ritual ? { ...ritual, busy: Boolean(ritual.busy) } : null;
}

/** Wie `SheetCard.state` in der App. */
function stateText(slot) {
  if (!slot.sheet) return slot.busy ? 'wird vorbereitet' : 'noch nicht vorbereitet';
  switch (slot.sheet.state) {
    case 'open': return 'bereit';
    case 'working': return 'wird ausgewertet';
    default: return slot.sheet.entries?.some((e) => e.state === 'failed') ? `${slot.sheet.entries.filter((e) => e.state === 'failed').length} offen` : 'fertig';
  }
}

function startTitle(kind, slot, free) {
  if (!slot.sheet) return slot.busy ? 'Wird vorbereitet' : 'Vorbereiten';
  if (slot.sheet.state !== 'open') return 'Ansehen';
  if (free && (kind === 'plan' || kind === 'review')) return 'Ein Satz für heute';
  return START_TITLES[kind] ?? 'Öffnen';
}

/** Ein Bogen auf dem Blatt: als Kasten, wenn er dran ist, sonst als Zeile. */
function sheetCard(day, kind, { main }) {
  const slot = slotOf(day, kind);
  if (!slot) return '';
  const href = sheetHref(kind, day.date);
  const free = day.free && (kind === 'plan' || kind === 'review');
  if (!main) {
    const title = free ? 'Ein Satz für den Tag' : TITLES[kind] ?? 'Bogen';
    const state = free && !slot.sheet ? 'wenn du magst' : stateText(slot);
    return `<a href="${esc(href)}" class="blatt-line"><span>${esc(title)}</span><span class="blatt-state">${esc(state)}</span>${icon('chevron')}</a>`;
  }
  const open = !slot.sheet || slot.sheet.state === 'open';
  const text = slot.sheet?.evaluation?.conclusion ?? slot.sheet?.situation ?? '';
  return `<article class="blatt-card${open ? ' is-open' : ''}">
    <header><h2>${esc(TITLES[kind] ?? 'Bogen')}</h2><span class="blatt-state">${esc(stateText(slot))}</span></header>
    ${text ? `<p class="blatt-situation">${esc(text)}</p>` : ''}
    <a href="${esc(href)}" class="btn wide${open ? ' primary' : ''}">${esc(startTitle(kind, slot, day.free))}</a>
  </article>`;
}

/** Sonntag und Montag: Die Woche wechselt, da stehen ihre Bögen oben. */
const turnOfWeek = (date) => [0, 1].includes(utc(date).getUTCDay());

function sheetsOf(day, tz, now) {
  const current = day.date < day.today ? 'review' : day.date > day.today ? 'plan' : hourIn(tz, now) >= (day.reviewHour ?? 18) ? 'review' : 'plan';
  const turn = turnOfWeek(day.date);
  const weekly = day.weekly
    ? [['weekReview', day.weekly.review], ['weekPlan', day.weekly.plan]].filter(([, s]) => s?.ok && (turn || s.sheet?.state !== 'done')).map(([k]) => k)
    : [];
  const parts = weekly.map((k, i) => sheetCard(day, k, { main: turn && i === 0 && slotOf(day, k).sheet?.state !== 'done' }));
  if (turn && day.weekly?.plan?.hint) parts.push(`<p class="meta">${esc(day.weekly.plan.hint)}</p>`);
  for (const r of day.rituals ?? []) parts.push(sheetCard(day, r.kind, { main: !day.free && !weekly.length && r.sheet?.state !== 'done' }));
  parts.push(sheetCard(day, current, { main: !day.free }));
  if (!day.free && (current === 'review' || day.review)) parts.push(sheetCard(day, current === 'review' ? 'plan' : 'review', { main: false }));
  return parts.join('\n');
}

function inboxSection(day, ctx) {
  const items = (day.inbox ?? []).filter((i) => i.state !== 'removed');
  if (!items.length) return '';
  const sorted = [...items.filter((i) => i.state !== 'filed'), ...items.filter((i) => i.state === 'filed')];
  const where = (i) => {
    if (i.error) return `Noch nicht abgelegt: ${i.error}`;
    if (i.state === 'sorting') return 'Wird eingeordnet';
    if (i.state === 'answer') return `Antwort auf: ${i.where ?? ''}`;
    if (i.state === 'filed') return i.target === 'answer' ? `Steht im Bogen: ${i.where ?? ''}` : i.where ?? 'Abgelegt';
    return 'Wohin damit?';
  };
  const row = (i) => `<li class="blatt-inbox-item">
      <p>${esc(i.text)}</p>
      <p class="meta${i.error ? ' signal' : ''}">${esc(where(i))}</p>
      ${i.state === 'sorting' ? '' : `<div class="chips">${PLACES.map(([id, label]) => {
        const on = i.state === 'filed' && i.target === id;
        return form(ctx, '/aktion/eingang/umlenken', { id: i.id, ziel: id }, `<button type="submit" class="chip"${on ? ' aria-current="true" disabled' : ''}>${label}</button>`, 'act inline');
      }).join('')}${form(ctx, '/aktion/eingang/zuruecknehmen', { id: i.id }, '<button type="submit" class="chip quiet" aria-label="Zurücknehmen" title="Zurücknehmen">×</button>', 'act inline')}</div>`}
    </li>`;
  return section('Eingang', null, `<ul class="blatt-list">${sorted.map(row).join('')}</ul>`);
}

const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

function taskRow(t, ctx, canToggle) {
  const detail = [t.running ? 'Flamme brennt' : t.flame ? 'Flamme' : null, t.forWhom === 'andere' ? 'für andere' : null].filter(Boolean).join(', ');
  const label = `${t.done ? 'Wieder öffnen' : 'Erledigen'}: ${t.title}`;
  const tick = canToggle
    ? form(ctx, '/aktion/status', { id: t.id, status: t.done ? 'open' : 'done', prev: t.status }, `<button type="submit" class="check" aria-pressed="${t.done}" aria-label="${esc(label)}" title="${esc(label)}">${CHECK}</button>`, 'tick')
    : `<span class="check" aria-hidden="true"${t.done ? ' data-done' : ''}>${CHECK}</span>`;
  const title = `<span class="blatt-task-title${t.flame ? ' is-flame' : ''}">${esc(t.title)}</span>${detail ? `<span class="meta">${esc(detail)}</span>` : ''}`;
  return `<li class="blatt-task${t.done ? ' is-done' : ''}">${tick}${t.url ? `<a href="${esc(t.url)}" class="blatt-task-body">${title}</a>` : `<span class="blatt-task-body">${title}</span>`}</li>`;
}

function tasksSection(day, ctx, canToggle) {
  const all = [...day.tasks, ...day.done];
  const open = day.tasks.filter((t) => !t.done).length;
  const body = all.length ? `<ul class="blatt-list">${all.map((t) => taskRow(t, ctx, canToggle)).join('')}</ul>` : '<p class="empty">Für diesen Tag steht nichts an.</p>';
  return section('Aufgaben', all.length ? String(open) : null, body);
}

function eventsSection(day) {
  if (!day.events.length && !day.upcoming.length) return '';
  const row = (time, e) => `<li class="blatt-event"><span class="blatt-time">${esc(time)}</span><span>${esc(e.title)}${e.location ? `<span class="meta">${esc(e.location)}</span>` : ''}</span></li>`;
  const time = (e) => (e.allDay ? 'ganztägig' : `${e.from}–${e.to}`);
  return section('Termine', null, `<ul class="blatt-list">${day.events.map((e) => row(time(e), e)).join('')}</ul>${
    day.upcoming.length ? `<h3 class="blatt-sub">Danach</h3><ul class="blatt-list">${day.upcoming.map((e) => row(`${shortDay(e.date)} ${e.from ?? ''}`.trim(), e)).join('')}</ul>` : ''
  }`);
}

const section = (title, note, body) => `<section class="ink-section"><h2><span>${esc(title)}</span>${note ? `<span class="ink-note">${esc(note)}</span>` : ''}</h2>${body}</section>`;

/** Schnelleingabe wie die Leiste unter „Heute“ in der App: landet im Eingang, Ziel wählbar. */
function captureForm(ctx) {
  const choices = [['', 'Von selbst'], ...PLACES]
    .map(([id, label], i) => `<label class="chip-radio"><input type="radio" name="ziel" value="${id}"${i === 0 ? ' checked' : ''}><span class="chip">${label}</span></label>`)
    .join('');
  return `<form method="post" action="/aktion/eingang" class="blatt-capture">
    ${hidden({ csrf: ctx.write.csrf, back: ctx.write.back, cid: randomUUID() })}
    <label class="blatt-capture-field"><span class="sr-only">Festhalten</span><textarea name="text" rows="2" maxlength="10000" required placeholder="Festhalten: Gedanke, Aufgabe, Erlebtes …"></textarea></label>
    <div class="blatt-capture-row"><div class="chips" role="radiogroup" aria-label="Wohin">${choices}</div><button type="submit" class="btn primary">Festhalten</button></div>
  </form>`;
}

function shell(ctx, { title, current = 'heute', body, refresh = false }) {
  return `<!doctype html>
<html lang="de">
${head(title)}
<body class="page-heute">
${appHeader({ current, user: ctx.user, alert: ctx.alert ?? '' })}
${refresh ? '<meta http-equiv="refresh" content="6">' : ''}
${body}
<div class="toasts" aria-live="polite">${flashToast(ctx.flash, { write: ctx.write, back: ctx.write.back })}</div>
</body>
</html>`;
}

/** Fehler des Dienstes (ausgeschaltet, Datum außerhalb) als ruhige Seite statt Fehlerseite. */
function offPage(ctx, err) {
  const off = err.status === 503;
  return shell(ctx, {
    title: 'Heute',
    body: `<div class="page-head blatt-head"><h1>${off ? 'Heute' : 'Diesen Tag gibt es hier nicht'}</h1></div>
<main class="blatt">
  ${off ? '<p class="blatt-big">Der Tagesbogen ist ausgeschaltet.</p><p class="meta">Eingeschaltet bereitet Claude Planung und Abschluss für Tag und Woche vor.</p><a href="/einstellungen#lesestapel" class="btn wide">Einstellungen öffnen</a>' : `<p class="meta">${esc(err.message)}</p><a href="${PAGE}" class="btn wide">Zu heute</a>`}
  <p class="meta"><a href="/">Zur Woche</a></p>
</main>`,
  });
}

function dayPager(day) {
  const prev = addDays(day.date, -1);
  const next = addDays(day.date, 1);
  const inRange = (d) => d >= addDays(day.today, -7) && d <= addDays(day.today, 7);
  const arrow = (d, label, sign) => (inRange(d) ? `<a href="${esc(dayHref(d, day.today))}" aria-label="${label}">${sign}</a>` : `<span aria-hidden="true">${sign}</span>`);
  return `<nav class="pager" aria-label="Tage">${arrow(prev, 'Vorheriger Tag', '‹')}${day.date === day.today ? '<span class="pager-now">Heute</span>' : `<a href="${PAGE}" class="pager-now">Heute</a>`}${arrow(next, 'Nächster Tag', '›')}</nav>`;
}

/** „Außerdem“ oder „Bewusst später“ unter dem Fokus, nur wenn die Feuer-Notiz dort etwas hat. */
const focusList = (label, items) => (items?.length ? `<div class="blatt-focus-list"><span class="meta">${esc(label)}</span><ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>` : '');

/** „Woche 3 von 12“ oder „beginnt am 4. Januar“; ohne beides ''. */
const stormWhen = (storm) => (storm.number ? `Woche ${storm.number} von ${storm.weeks}` : storm.startsOn ? `beginnt am ${dayAndMonth(storm.startsOn)}` : '');
const noteLink = (path, text) => `<a href="/notiz?pfad=${encodeURIComponent(path)}">${esc(text)}</a>`;

/**
 * Phönix-Kompass über dem Wochenfokus: eingeklappt eine Zeile (Flug, Sturm, Sturmwoche),
 * aufgeklappt Kurs, Richtung und Aufwinde. Fehlt eine Ebene, fällt ihre Zeile weg.
 */
export function compassBlock(compass) {
  const { flight, storm } = compass ?? {};
  if (!flight && !storm) return '';
  const summary = [flight?.title, storm && [storm.label, stormWhen(storm)].filter(Boolean).join(' · ')].filter(Boolean).join(' → ');
  const row = (label, path, title, text, extra = '') => `<div class="blatt-compass-row"><span class="meta">${esc(label)} · ${noteLink(path, title)}</span>${text ? `<p>${esc(text)}</p>` : ''}${extra}</div>`;
  const rows = [
    flight ? row('Kurs', flight.path, flight.title, flight.course, flight.startsOn ? `<span class="meta">beginnt am ${esc(dayAndMonth(flight.startsOn))}</span>` : '') : '',
    storm ? row('Richtung', storm.path, storm.label, storm.direction, `${storm.upwinds.length ? `<div class="blatt-focus-list"><span class="meta">Aufwinde</span><ul>${storm.upwinds.map((u) => `<li>${esc(u)}</li>`).join('')}</ul></div>` : ''}`) : '',
  ].join('');
  return `<details class="blatt-compass"><summary><span class="meta">Phönix</span> <span>${esc(summary)}</span></summary><div class="blatt-compass-body">${rows}<a class="meta" href="${PHOENIX_PAGE}">Ganze Übersicht</a></div></details>`;
}

/** `now`: Ab `reviewHour` ist am heutigen Tag der Abschluss dran statt der Planung. */
export function renderToday(day, ctx, { canToggle = false, now = new Date() } = {}) {
  const missing = Object.entries(day.sources ?? {}).filter(([, s]) => s && s.ok === false).map(([k]) => ({ zunder: 'Zunder', calendar: 'Kalender', vault: 'Vault' })[k] ?? k);
  const top = [
    missing.length ? `<p class="signal">Gerade nicht erreichbar: ${esc(missing.join(', '))}.</p>` : '',
    day.free ? '' : compassBlock(day.compass),
    day.goal && !day.free ? `<div class="blatt-focus"><span class="meta">Diese Woche</span><p class="blatt-big">${esc(day.goal)}</p>${focusList('Außerdem', day.also)}${focusList('Bewusst später', day.later)}</div>` : '',
    day.free ? `<p class="blatt-big">${day.date === day.today ? 'Heute ist frei.' : 'Dieser Tag ist frei.'}</p>` : '',
  ].join('');
  return shell(ctx, {
    title: 'Heute',
    body: `<div class="page-head blatt-head"><div><h1>${esc(weekday(day.date))}</h1><span class="meta">${esc(dayAndMonth(day.date))}</span></div>${dayPager(day)}</div>
<main class="blatt">
  <div class="blatt-top">${top}${sheetsOf(day, ctx.tz, now)}</div>
  ${inboxSection(day, ctx)}
  ${day.free ? '' : tasksSection(day, ctx, canToggle)}
  ${eventsSection(day)}
  ${ctx.write.csrf ? captureForm(ctx) : ''}
</main>`,
  });
}

// --- Phönix -----------------------------------------------------------------

const dmyShort = (iso) => (iso ? `${utc(iso).getUTCDate()}.${utc(iso).getUTCMonth() + 1}.` : '');
const plainList = (label, list) => (list?.length ? `<div class="blatt-focus-list"><span class="meta">${esc(label)}</span><ul>${list.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>` : '');
const para = (label, text) => (text ? `<div class="phoenix-field"><span class="meta">${esc(label)}</span><p>${esc(text)}</p></div>` : '');
const noteRow = (path, main, side = '', current = false) => `<li><a class="phoenix-row${current ? ' is-current' : ''}" href="/notiz?pfad=${encodeURIComponent(path)}"><span>${main}</span>${side ? `<span class="meta">${side}</span>` : ''}</a></li>`;

/**
 * Phönix-Übersicht (`/phoenix`, unter „Mehr“): von oben nach unten Ära, Flug, Feuersturm mit
 * seinen Wochen, vergangene Stürme. Jede Ebene verlinkt ihre Notiz; was fehlt, fällt weg.
 */
export function renderPhoenix(data, ctx) {
  const { era, flight, storm, past } = data;
  const thisWeek = storm?.number ?? null;
  const parts = [];
  if (storm) {
    const weeks = storm.fires.length
      ? `<h3 class="blatt-sub">Wochen</h3><ul class="blatt-list">${storm.fires.map((w) => noteRow(w.path, `${w.number ? `<b>W${w.number}</b> ` : ''}${esc(w.goal ?? 'ohne Fokus')}`, [w.start && dmyShort(w.start), w.review && (w.review.decision ?? 'Rückblick')].filter(Boolean).map(esc).join(' · '), w.number === thisWeek)).join('')}</ul>`
      : '';
    parts.push(section(`Feuersturm ${storm.label}`, storm.number ? `Woche ${storm.number} von ${storm.weeks}` : storm.startsOn ? `beginnt am ${dmyShort(storm.startsOn)}` : '', `<div class="phoenix-level">
      ${para('Richtung', storm.direction)}${para('Woran man es sieht', storm.sign)}
      ${plainList('Aufwinde', storm.upwinds)}${plainList('Reisewochen', storm.travel)}${plainList('Außerdem', storm.also)}${plainList('Bewusst später', storm.later)}
      ${para('Erster Zug', storm.firstMove)}
      <a class="meta" href="/notiz?pfad=${encodeURIComponent(storm.path)}">Notiz öffnen</a>
      ${weeks}</div>`));
  }
  if (flight) {
    const themes = flight.themes.length ? `<h3 class="blatt-sub">Themen je Sturm</h3><ul class="blatt-list">${flight.themes.map((t) => `<li class="phoenix-row${storm && t.storm === storm.label ? ' is-current' : ''}"><span><b>${esc(t.storm)}</b> ${esc(t.theme ?? '')}</span>${t.status ? `<span class="meta">${esc(t.status)}</span>` : ''}</li>`).join('')}</ul>` : '';
    parts.push(section(flight.title, flight.startsOn ? `beginnt am ${dmyShort(flight.startsOn)}` : '', `<div class="phoenix-level">${para('Kurs', flight.course)}${themes}${plainList('Feste Termine', flight.dates)}${plainList('Was draußen bleibt', flight.outside)}<a class="meta" href="/notiz?pfad=${encodeURIComponent(flight.path)}">Notiz öffnen</a></div>`));
  }
  if (era) parts.push(section(era.title, '', `<div class="phoenix-level">${para('Langzeitvision', era.vision)}<a class="meta" href="/notiz?pfad=${encodeURIComponent(era.path)}">Notiz öffnen</a></div>`));
  if (past.length) {
    parts.push(section('Vergangene Stürme', String(past.length), `<ul class="blatt-list">${past.map((p) => noteRow(p.review?.path ?? p.path, `<b>${esc(p.label)}</b>${p.direction ? ` ${esc(p.direction)}` : ''}`, [p.start && p.end ? `${dmyShort(p.start)}–${dmyShort(p.end)}` : '', p.review ? 'Rückblick' : ''].filter(Boolean).map(esc).join(' · '))).join('')}</ul>`));
  }
  const empty = !parts.length ? '<p class="meta">Im Vault gibt es noch keine Notizen zu Ära, Flug oder Feuersturm.</p>' : '';
  return shell(ctx, {
    title: 'Phönix',
    current: 'phoenix',
    body: `<div class="page-head blatt-head"><div><h1>Phönix</h1>${storm || flight ? `<span class="meta">${esc([flight?.title, storm && `${storm.label}${storm.number ? ` · Woche ${storm.number} von ${storm.weeks}` : ''}`].filter(Boolean).join(' → '))}</span>` : ''}</div></div>
<main class="blatt phoenix">${parts.join('')}${empty}</main>`,
  });
}

// --- Bogen ------------------------------------------------------------------

const name = (b, part) => `b:${b.id}:${part}`;
const field = (label, inner, cls = '') => `<fieldset class="bogen-block${cls ? ` ${cls}` : ''}">${label}${inner}</fieldset>`;
const legend = (b) => `<legend>${esc(b.question)}</legend>${b.reason ? `<p class="meta">${esc(b.reason)}</p>` : ''}`;

/** Vorbelegung: was im Entwurf (Interview) steht, sonst Claudes Vorschlag. */
function preset(b, sheet) {
  const given = sheet.draft?.[b.id] ?? sheet.answers?.[b.id];
  if (given) return { ...given, given: true };
  const s = b.suggestion;
  switch (b.kind) {
    case 'choice': return { option: Array.isArray(s) ? s[0] : null };
    case 'checks': return { options: Array.isArray(s) ? s : [] };
    case 'timeslot': return s && typeof s === 'object' ? { from: s.from, to: s.to, task: s.task } : {};
    case 'compare': return { items: s && typeof s === 'object' ? s : {} };
    case 'sort': return { buckets: s && typeof s === 'object' ? s : {} };
    default: return {};
  }
}

/** Freitext zu jeder Frage, wie in der App (`remark`, siehe cleanRemarks in blocks.js). */
/** Bei Listen (Außerdem, Bewusst später, Reisewochen) ist es das Feld für weitere Punkte. */
const remarkField = (b, sheet) => {
  if (!hasRemark(b)) return '';
  const [label, hint, rows] = takesItems(b) ? ['Weitere Punkte zu', 'Weitere Punkte, je Zeile einer (optional)', 2] : ['Eigene Worte zu', 'Eigene Worte (optional)', 1];
  return `<label class="bogen-own"><span class="sr-only">${label}: ${esc(b.question)}</span><textarea name="${esc(name(b, 'remark'))}" rows="${rows}" maxlength="2000" placeholder="${hint}">${esc(sheet.remarks?.[b.id] ?? '')}</textarea></label>`;
};

function blockField(b, sheet) {
  const html = choiceField(b, sheet);
  return html && hasRemark(b) ? html.replace(/<\/fieldset>$/, `${remarkField(b, sheet)}</fieldset>`) : html;
}

function choiceField(b, sheet) {
  const v = preset(b, sheet);
  const opts = b.options ?? [];
  const hint = (o) => (o.hint ? `<span class="meta">${esc(o.hint)}</span>` : '');
  switch (b.kind) {
    case 'text':
      return field(`<label for="${esc(name(b, 'text'))}" class="bogen-q">${esc(b.question)}</label>${b.reason ? `<p class="meta">${esc(b.reason)}</p>` : ''}`, `<textarea id="${esc(name(b, 'text'))}" name="${esc(name(b, 'text'))}" rows="3" maxlength="5000" placeholder="${esc(b.placeholder ?? 'In eigenen Worten')}">${esc(v.text ?? '')}</textarea>`);
    case 'scale': {
      const steps = [];
      for (let n = b.min ?? 1; n <= (b.max ?? 10); n += 1) steps.push(`<label class="chip-radio"><input type="radio" name="${esc(name(b, 'number'))}" value="${n}"${v.number === n ? ' checked' : ''}><span class="chip">${n}</span></label>`);
      return field(legend(b), `<div class="chips">${steps.join('')}</div>`);
    }
    case 'choice':
      return field(legend(b), `<div class="bogen-options">${opts.map((o) => `<label class="bogen-option"><input type="radio" name="${esc(name(b, 'option'))}" value="${esc(o.id)}"${v.option === o.id && !v.text ? ' checked' : ''}><span>${esc(o.text)}${hint(o)}</span></label>`).join('')}</div>
        <label class="bogen-own"><span class="sr-only">Eigene Antwort</span><input type="text" name="${esc(name(b, 'text'))}" maxlength="1000" value="${esc(v.text ?? '')}" placeholder="${esc(b.placeholder ?? 'Oder in eigenen Worten')}"></label>`);
    case 'checks':
      return field(legend(b), `<div class="bogen-options">${opts.map((o) => `<label class="bogen-option"><input type="checkbox" name="${esc(name(b, 'options'))}" value="${esc(o.id)}"${(v.options ?? []).includes(o.id) ? ' checked' : ''}><span>${esc(o.text)}${hint(o)}</span></label>`).join('')}</div>`);
    case 'timeslot':
      return field(legend(b), `<div class="bogen-slot">
        <label><span class="meta">Von</span><input type="time" name="${esc(name(b, 'from'))}" value="${esc(v.from ?? '')}"></label>
        <label><span class="meta">Bis</span><input type="time" name="${esc(name(b, 'to'))}" value="${esc(v.to ?? '')}"></label>
        <label class="bogen-slot-task"><span class="meta">Wofür</span><select name="${esc(name(b, 'task'))}">${opts.map((o) => `<option value="${esc(o.id)}"${v.task === o.id ? ' selected' : ''}>${esc(o.text)}</option>`).join('')}</select></label>
      </div>
      <label class="bogen-option"><input type="checkbox" name="${esc(name(b, 'none'))}" value="1"${v.none ? ' checked' : ''}><span>Heute keine Flamme</span></label>`);
    case 'compare':
    case 'sort': {
      const bucketOf = (id) => (b.kind === 'compare' ? v.items?.[id] : Object.entries(v.buckets ?? {}).find(([, ids]) => ids?.includes(id))?.[0]) ?? '';
      const part = b.kind === 'compare' ? 'item' : 'sort';
      return field(legend(b), `<ul class="blatt-list">${opts.map((o) => `<li class="bogen-row"><span>${esc(o.text)}${hint(o)}</span><label><span class="sr-only">${esc(o.text)}</span><select name="${esc(name(b, `${part}:${o.id}`))}"><option value="">—</option>${(b.buckets ?? []).map((k) => `<option value="${esc(k.id)}"${bucketOf(o.id) === k.id ? ' selected' : ''}>${esc(k.text)}</option>`).join('')}</select></label></li>`).join('')}</ul>`);
    }
    default:
      return '';
  }
}

/**
 * Felder des Bogen-Formulars (`b:<baustein>:<teil>`) als Antworten der App
 * (`{ [id]: { confirmed: true, value } }`); `cleanAnswers` prüft sie danach gegen den Bogen.
 */
export function answersFromForm(form) {
  const out = {};
  const at = (id) => (out[id] ??= { confirmed: true, value: {} }).value;
  for (const [key, raw] of form.entries()) {
    const m = /^b:([^:]+):([a-z]+)(?::(.+))?$/.exec(key);
    if (!m) continue;
    const [, id, part, sub] = m;
    const value = String(raw).trim();
    if (!value) continue;
    if (part === 'text') at(id).text = value;
    else if (part === 'remark') at(id).remark = value;
    else if (part === 'option') at(id).option = value;
    else if (part === 'number') at(id).number = Number.parseInt(value, 10);
    else if (part === 'options') (at(id).options ??= []).push(value);
    else if (part === 'from' || part === 'to' || part === 'task') at(id)[part] = value;
    else if (part === 'none') at(id).none = true;
    else if (part === 'item' && sub) (at(id).items ??= {})[sub] = value;
    else if (part === 'sort' && sub) ((at(id).buckets ??= {})[value] ??= []).push(sub);
  }
  // Nur „Von“ und „Bis“ ohne Häkchen oder nur die vorgewählte Aufgabe zählt nicht als Antwort.
  for (const [id, a] of Object.entries(out)) {
    const v = a.value;
    // Nur eigene Worte: Sie zählen, die Wahl daneben bleibt unbeantwortet.
    if (Object.keys(v).every((k) => k === 'remark')) out[id].confirmed = false;
    else if (v.none) out[id].value = { none: true, ...(v.remark ? { remark: v.remark } : {}) };
    else if ('task' in v && !(v.from && v.to) && Object.keys(v).every((k) => ['task', 'from', 'to'].includes(k))) delete out[id];
  }
  return out;
}

/** Welcher Abschnitt eines Interviews zu sehen ist: gewählt, sonst der erste offene; nie über ihn hinaus. */
export function stepOf(sheet, url) {
  const { steps, at } = sheet.interview;
  const asked = Number.parseInt(url?.searchParams.get('abschnitt') ?? '', 10);
  const open = Math.min(at, steps.length - 1);
  return Number.isInteger(asked) ? Math.max(0, Math.min(asked, open)) : open;
}

const stepHref = (sheet, n, extra = '') => `${sheetHref(sheet.kind, sheet.date)}&abschnitt=${n}${extra}`;

/** Interview wie in der App (SheetScreen.interview): ein Abschnitt, Claudes Überleitung, was schon beantwortet ist. */
function interviewForm(sheet, ctx) {
  const { steps, bridges, refining } = sheet.interview;
  const n = stepOf(sheet, ctx.url);
  const last = n === steps.length - 1;
  const blockOf = (id) => sheet.blocks.find((b) => b.id === id);
  const lead = n === 0 ? sheet.situation : bridges?.[n] ?? '';
  const answered = steps.slice(0, n).flat().map(blockOf).filter((b) => b && (sheet.draft?.[b.id] || sheet.remarks?.[b.id]));
  const earlier = answered.length
    ? `<details class="bogen-earlier"><summary>Bisher ${answered.length} beantwortet</summary><ul class="blatt-list">${answered.map((b) => `<li><span class="meta">${esc(b.question)}</span><p>${esc(fullAnswer(b, sheet.draft?.[b.id], sheet.remarks?.[b.id]))}</p></li>`).join('')}</ul></details>`
    : '';
  const head = `<p class="meta bogen-step">${last && n > 0 ? `Abschnitt ${n + 1}, der letzte` : `Abschnitt ${n + 1}`}</p>${lead ? `<p class="blatt-situation">${esc(lead)}</p>` : ''}${earlier}`;
  if (refining === n && ctx.url?.searchParams.get('warten') !== '0') {
    return `${head}<div class="bogen-wait"><p>Claude liest deine Antworten und stellt die nächsten Fragen.</p><p class="meta">Die Seite lädt von selbst neu.</p><a href="${esc(stepHref(sheet, n, '&warten=0'))}" class="btn">Nicht warten</a></div>`;
  }
  const back = n > 0 ? `<a href="${esc(stepHref(sheet, n - 1))}" class="btn">Zurück</a>` : '';
  const action = last ? '/aktion/blatt/formular' : '/aktion/blatt/formular-abschnitt';
  return `${head}<form method="post" action="${action}" class="bogen">
    ${hidden({ csrf: ctx.write.csrf, back: stepHref(sheet, n), id: sheet.id, fassung: sheet.revision, sendung: randomUUID(), abschnitt: n, art: sheet.kind, datum: sheet.date })}
    ${steps[n].map(blockOf).filter(Boolean).map((b) => blockField(b, sheet)).join('\n')}
    <div class="bogen-steps">${back}<button type="submit" class="btn primary">${esc(last ? SUBMIT_TITLES[sheet.kind] ?? 'Abschicken' : 'Weiter')}</button></div>
  </form>`;
}

function sheetForm(sheet, ctx) {
  if (sheet.interview?.steps?.length) return interviewForm(sheet, ctx);
  return `<form method="post" action="/aktion/blatt/formular" class="bogen">
    ${hidden({ csrf: ctx.write.csrf, back: ctx.write.back, id: sheet.id, fassung: sheet.revision, sendung: randomUUID() })}
    ${sheet.situation ? `<p class="blatt-situation">${esc(sheet.situation)}</p>` : ''}
    ${sheet.blocks.map((b) => blockField(b, sheet)).join('\n')}
    <button type="submit" class="btn primary wide">${esc(SUBMIT_TITLES[sheet.kind] ?? 'Abschicken')}</button>
  </form>`;
}

function result(sheet, ctx) {
  const ev = sheet.evaluation;
  const parts = [];
  if (ev) {
    parts.push(`<div class="bogen-result">
      ${ev.score != null ? `<p class="bogen-score"><strong>${esc(ev.score)}</strong>${ev.scoreReason ? ` <span class="meta">${esc(ev.scoreReason)}</span>` : ''}</p>` : ''}
      <p>${esc(ev.conclusion)}</p>
      ${(ev.patterns ?? []).map((p) => `<p class="meta">${esc(p)}</p>`).join('')}
    </div>`);
    if (ev.question) {
      const q = ev.question;
      parts.push(`<div class="blatt-card is-open"><h2>${esc(q.text)}</h2>${
        q.answer
          ? `<p>${esc(q.answer)}</p>`
          : `<div class="chips">${q.options.map((o) => form(ctx, '/aktion/blatt/rueckfrage', { id: sheet.id, antwort: o }, `<button type="submit" class="chip">${esc(o)}</button>`, 'act inline')).join('')}</div>
            ${form(ctx, '/aktion/blatt/rueckfrage', { id: sheet.id }, '<label class="bogen-own"><span class="sr-only">Eigene Antwort</span><input type="text" name="antwort" maxlength="1000" required placeholder="Eigene Antwort"></label><button type="submit" class="btn">Senden</button>', 'act bogen-answer')}`
      }</div>`);
    }
    if (ev.tasks?.length) {
      parts.push(section('Als Aufgabe übernehmen?', null, `<ul class="blatt-list">${ev.tasks.map((t) => `<li class="bogen-row"><span>${esc(t.title)}<span class="meta">${esc(t.reason)}</span></span>${
        t.entry ? '<span class="meta">In Zunder ✓</span>' : form(ctx, '/aktion/blatt/aufgabe', { id: sheet.id, vorschlag: t.id }, '<button type="submit" class="btn">Anlegen</button>', 'act inline')
      }</li>`).join('')}</ul>`));
    }
  } else if (sheet.state === 'working') {
    parts.push('<p class="meta">Eingetragen wird sofort, Claude wertet noch aus.</p>');
  }
  if (sheet.evaluationError) parts.push(`<p class="signal">${esc(sheet.evaluationError)}</p>${form(ctx, '/aktion/blatt/nochmal', { id: sheet.id }, '<button type="submit" class="btn">Noch einmal auswerten</button>')}`);
  if (sheet.entries?.length) {
    const failed = sheet.entries.filter((e) => e.state === 'failed').length;
    const status = (e) => {
      if (e.state === 'applied') return sheet.state === 'working' ? '' : form(ctx, '/aktion/blatt/zuruecknehmen', { id: sheet.id, eintrag: e.id }, `<button type="submit" class="chip quiet" title="Rückgängig" aria-label="${esc(`${e.title} rückgängig`)}">↶</button>`, 'act inline');
      if (e.state === 'undone') return '<span class="meta">Zurückgenommen</span>';
      if (e.state === 'failed') return '<span class="signal">Offen</span>';
      return '<span class="meta">läuft …</span>';
    };
    parts.push(section('Eingetragen', failed ? `${failed} offen` : null, `<ul class="blatt-list">${sheet.entries.map((e) => `<li class="bogen-row${e.state === 'undone' ? ' is-undone' : ''}"><span>${esc(e.title)}${e.message ? `<span class="meta${e.state === 'failed' ? ' signal' : ''}">${esc(e.message)}</span>` : ''}${e.path && e.state === 'applied' ? `<a href="/notiz?pfad=${encodeURIComponent(e.path)}" class="meta">Notiz öffnen</a>` : ''}</span>${status(e)}</li>`).join('')}</ul>${
      failed && sheet.state !== 'working' ? form(ctx, '/aktion/blatt/nochmal', { id: sheet.id }, '<button type="submit" class="btn">Offenes noch einmal eintragen</button>') : ''
    }`));
  }
  return parts.join('\n');
}

export function renderSheet(day, kind, ctx) {
  const slot = slotOf(day, kind);
  const title = TITLES[kind] ?? 'Bogen';
  const span = WEEKLY.includes(kind) ? `die Woche ab ${shortDay(slot?.date ?? day.date)}` : slot?.title ?? `${weekday(day.date)}, ${dayAndMonth(day.date)}`;
  const back = `<a href="${esc(dayHref(day.date, day.today))}" class="blatt-back">‹ ${day.date === day.today ? 'Heute' : esc(weekday(day.date))}</a>`;
  let body;
  let refresh = false;
  if (!slot) {
    body = '<p class="meta">Dieser Bogen steht an diesem Tag nicht an.</p>';
  } else if (slot.busy && (!slot.sheet || slot.sheet.state === 'open')) {
    refresh = true;
    body = '<p class="blatt-big">Claude liest Aufgaben, Termine und Notizen und stellt den Bogen zusammen.</p><p class="meta">Das dauert meist unter einer Minute. Die Seite lädt von selbst neu.</p>';
  } else if (!slot.sheet) {
    body = `<p>${WEEKLY.includes(kind) || TITLES[kind] && !['plan', 'review'].includes(kind) ? 'Der Bogen ist noch nicht vorbereitet.' : `Der Bogen für ${esc(span)} ist noch nicht vorbereitet.`}</p>${
      slot.ok === false && slot.hint ? `<p class="meta">${esc(slot.hint)}</p>` : form(ctx, '/aktion/blatt/erstellen', { datum: day.date, art: kind }, '<button type="submit" class="btn primary wide">Jetzt vorbereiten</button>')
    }`;
  } else if (slot.sheet.state === 'open') {
    // Claude passt den nächsten Abschnitt an: Die Seite lädt neu, bis er da ist.
    refresh = slot.sheet.interview?.steps?.length > 0 && slot.sheet.interview.refining === stepOf(slot.sheet, ctx.url) && ctx.url?.searchParams.get('warten') !== '0';
    body = `${sheetForm(slot.sheet, ctx)}${form(ctx, '/aktion/blatt/erstellen', { datum: day.date, art: kind, neu: '1' }, '<button type="submit" class="btn quiet" title="Der bisherige Bogen wird aufgehoben. Schon Eingetragenes bleibt, wie es ist.">Neu vorbereiten</button>', 'act bogen-renew')}`;
  } else {
    refresh = slot.sheet.state === 'working';
    body = result(slot.sheet, ctx);
  }
  return shell(ctx, {
    title,
    refresh,
    body: `<div class="page-head blatt-head"><div>${back}<h1>${esc(title)}</h1><span class="meta">${esc(span)}</span></div></div>
<main class="blatt">${body}</main>`,
  });
}

/** Seiten und die Formular-Aktion für `createWebHttp` (wie `pages` und `actions` der anderen Bereiche). */
export function sheetPages({ sheets }) {
  const dateOf = (url) => {
    const d = url.searchParams.get('datum');
    return d && DATE.test(d) ? d : null;
  };
  const load = async (ctx) => {
    try {
      return { day: await sheets.today(dateOf(ctx.url), '2') };
    } catch (err) {
      if (err instanceof ActionError) return { error: err };
      throw err;
    }
  };
  return {
    pages: {
      async [PAGE](ctx) {
        const { day, error } = await load(ctx);
        return { html: error ? offPage(ctx, error) : renderToday(day, ctx, { canToggle: ctx.canToggle }) };
      },
      async [PHOENIX_PAGE](ctx) {
        return { html: renderPhoenix(sheets.phoenix(dateOf(ctx.url)), ctx) };
      },
      async [SHEET_PAGE](ctx) {
        const kind = ctx.url.searchParams.get('art');
        if (!TITLES[kind]) return { redirect: PAGE };
        const { day, error } = await load(ctx);
        return { html: error ? offPage(ctx, error) : renderSheet(day, kind, ctx) };
      },
    },
    actions: {
      // Interview: einen Abschnitt sichern und zum nächsten; Claude passt ihn im Hintergrund an.
      '/aktion/blatt/formular-abschnitt': async (form) => {
        const n = Number.parseInt(form.get('abschnitt') ?? '', 10);
        const kind = form.get('art');
        const date = form.get('datum');
        const sheet = await sheets.step({ id: form.get('id'), revision: form.get('fassung'), step: n, answers: answersFromForm(form) });
        const next = Math.min(n + 1, (sheet.interview?.steps.length ?? 1) - 1);
        return { message: 'Gesichert', redirect: TITLES[kind] && DATE.test(date ?? '') ? `${sheetHref(kind, date)}&abschnitt=${next}` : PAGE };
      },
      '/aktion/blatt/formular': async (form) => ({
        message: 'Angekommen',
        sheet: await sheets.submit({ id: form.get('id'), revision: form.get('fassung'), answers: answersFromForm(form), sendId: form.get('sendung') }),
      }),
    },
  };
}
