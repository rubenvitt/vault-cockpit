import { addDays } from '../cockpit/week.js';
import { baseName, cell } from '../cockpit/feuer.js';
import { answerText, plain, RESULTS, VERDICTS } from './blocks.js';
import { sectionText } from './collect.js';

/**
 * Große Rituale: Feuersturm-Rückblick, Aschezeit und Zyklus-Retro. Derselbe Weg wie bei Tag und
 * Woche. Ein Bogen liegt unter dem letzten Tag des Feuersturms oder Zyklus, um den es geht.
 *
 * shortcut: Archivieren, das MOC, offene Aufgaben in Zunder und die Ideen-Inventur bleiben bei den
 * Skills; hierher holen, wenn das am Telefon wirklich fehlt.
 */
export const RITUAL_KINDS = ['stormReview', 'ashes', 'cycleRetro'];
const NOTE_TYPE = { stormReview: 'feuersturm-review', ashes: 'aschezeit', cycleRetro: 'zyklus-retro' };
/** So lange nach dem Ende wird ein Ritual noch angeboten. */
const DAYS = { stormReview: 28, ashes: 14, cycleRetro: 28 };
/** Sammelordner der Feuerstürme; im Archiv liegt jeder in seinem eigenen. */
const STORMS = /^feuerst(ü|u\u0308)rme$/i;
const ICON = { reached: '🟢', partly: '🟡', missed: '🔴' };

const day = (v) => /^\d{4}-\d{2}-\d{2}/.exec(v instanceof Date ? v.toISOString() : String(v ?? ''))?.[0] ?? null;
const dmy = (iso) => iso.split('-').reverse().join('.');
/** `[[Ordner/Name|Alias]]` → `Name` */
const linked = (v) => baseName(String(Array.isArray(v) ? v[0] : v ?? '').replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0]);
const folderOf = (path) => path.split('/').slice(0, -1).join('/');
const number = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

export function createRitualCollector({ index }) {
  const notes = (type) => index.notesOfType(type);
  const bodyOf = (path) => {
    const row = path ? index.getNote(path) : null;
    return row && !row.sensitivity ? String(row.content ?? '').replace(/^---\n[\s\S]*?\n---\n/, '') : '';
  };
  const about = (type, key, title) => notes(type).filter((n) => linked(n.frontmatter[key]) === title);
  const ended = (type) => notes(type).map((n) => ({ path: n.path, title: baseName(n.path), end: day(n.frontmatter.ende), frontmatter: n.frontmatter })).filter((n) => n.end).sort((a, b) => b.end.localeCompare(a.end));
  const inside = (kind, end, today, from) => from <= today && today <= addDays(end, DAYS[kind]);

  /** Rituale, deren Zeit gekommen ist. `ok`: Es gibt noch keine Notiz dazu. */
  function due(today) {
    const out = [];
    const storm = ended('feuersturm').find((s) => addDays(s.end, -2) <= today);
    if (storm) {
      const reviewed = about(NOTE_TYPE.stormReview, 'feuersturm', storm.title).length > 0;
      if (inside('stormReview', storm.end, today, addDays(storm.end, -2))) out.push({ kind: 'stormReview', date: storm.end, title: storm.title, parent: storm, ok: !reviewed });
      if (reviewed && inside('ashes', storm.end, today, addDays(storm.end, 1))) out.push({ kind: 'ashes', date: storm.end, title: storm.title, parent: storm, ok: !about(NOTE_TYPE.ashes, 'feuersturm', storm.title).length });
    }
    // Erst nach dem letzten Tag: Der liegt in der Ruhewoche.
    const cycle = ended('phönix-zyklus').find((c) => c.end < today);
    if (cycle && inside('cycleRetro', cycle.end, today, addDays(cycle.end, 1))) out.push({ kind: 'cycleRetro', date: cycle.end, title: cycle.title, parent: cycle, ok: !about(NOTE_TYPE.cycleRetro, 'zyklus', cycle.title).length });
    return out;
  }

  /** `### Ziel …` oder, im Zyklus, die Überschriften unter „Zyklus-Ziele“. */
  function goalsOf(text, heading) {
    const own = sectionText(text, heading);
    const names = [...(own || text).matchAll(/^### (.+)$/gm)].map((m) => m[1]);
    const listed = names.length ? names : [...own.matchAll(/^(?:[-*]|\d+\.)\s+(?:\[.\]\s+)?(.+)$/gm)].map((m) => m[1]);
    return listed.slice(0, 6).map((t, i) => ({ id: `g${i + 1}`, title: plain(/^\*\*(.+?)\*\*/.exec(t)?.[1] ?? t.replace(/\*\*/g, '')).slice(0, 160), done: false }));
  }

  const weeksOf = (storm) => about('feuer-review', 'feuersturm', storm.title)
    .map((n) => ({ path: n.path, title: baseName(n.path), week: Number(/\d+/.exec(String(n.frontmatter.woche ?? ''))?.[0] ?? 0), score: number(n.frontmatter.score ?? n.frontmatter.execution_score) }))
    .filter((w) => w.week >= 1 && w.week <= 12)
    .sort((a, b) => a.week - b.week);

  function collect({ kind, title, parent }, today) {
    const text = bodyOf(parent.path);
    const cycle = kind === 'cycleRetro' ? null : linked(parent.frontmatter.zyklus);
    const cycleNote = cycle && notes('phönix-zyklus').find((n) => baseName(n.path) === cycle);
    const base = { table: cycleNote?.path ?? null, cycle: cycle || null, title, path: parent.path, folder: folderOf(parent.path), today, end: parent.end };
    if (kind === 'stormReview') {
      const weeks = weeksOf(parent);
      const scores = weeks.filter((w) => w.score !== null);
      const mean = (list) => (list.length ? Math.round(list.reduce((n, w) => n + w.score, 0) / list.length) : null);
      const [early, late] = [mean(scores.filter((w) => w.week <= 6)), mean(scores.filter((w) => w.week > 6))];
      const facts = {
        average: mean(scores),
        trend: early === null || late === null ? null : late - early > 5 ? 'steigend' : early - late > 5 ? 'fallend' : 'stabil',
        course: scores.map((w) => `W${w.week}: ${w.score}`),
        missingWeeks: Array.from({ length: 12 }, (_, i) => i + 1).filter((n) => !weeks.some((w) => w.week === n)).map((n) => `W${n}`),
      };
      const pick = (body) => ['Feuer-Ziel', 'Was lief gut?', 'Was hat gebremst?', 'Anpassungen für nächste Woche', 'Fazit'].map((h) => sectionText(body, h)).filter(Boolean).join('\n').slice(0, 1800);
      return {
        ritual: { ...base, facts, weeks: weeks.map((w) => w.title) },
        top: goalsOf(text, 'Ziele (max. 3)'),
        material: {
          storm: text.slice(0, 12_000),
          weeks: weeks.map((w) => ({ week: `W${w.week}`, text: pick(bodyOf(w.path)) })),
          experiments: about('experiment', 'feuersturm', title).slice(0, 8).map((n) => ({ name: baseName(n.path), result: n.frontmatter.ergebnis ?? null, text: bodyOf(n.path).slice(0, 1200) })),
        },
      };
    }
    if (kind === 'ashes') {
      const [review] = about(NOTE_TYPE.stormReview, 'feuersturm', title);
      const last = notes(NOTE_TYPE.ashes).filter((n) => !n.path.includes('_archiv')).at(-1);
      const own = folderOf(parent.path);
      return { ritual: { ...base, facts: {}, folder: last ? folderOf(last.path) : STORMS.test(baseName(own)) ? `${folderOf(own)}/aschezeiten` : own }, top: [], material: { review: bodyOf(review?.path).slice(0, 12_000) } };
    }
    const storms = about('feuersturm', 'zyklus', title).sort((a, b) => String(day(a.frontmatter.ende)).localeCompare(String(day(b.frontmatter.ende)))).map((n) => {
      const name = baseName(n.path);
      const [review] = about(NOTE_TYPE.stormReview, 'feuersturm', name);
      return { name, path: review?.path ?? null, score: number(review?.frontmatter['ø_execution_score']), verdict: review?.frontmatter.bilanz ?? null };
    });
    const era = linked(parent.frontmatter['ära']);
    const eraNote = [...notes('phönix-ära'), ...notes('ära')].find((n) => baseName(n.path) === era);
    return {
      ritual: { ...base, table: eraNote?.path ?? null, era: era || null, facts: { storms: storms.map(({ name, score, verdict }) => ({ name, score, verdict })) } },
      top: goalsOf(text, 'Zyklus-Ziele'),
      material: {
        cycle: text.slice(0, 10_000),
        reviews: storms.map((s) => ({ storm: s.name, text: bodyOf(s.path).slice(0, 14_000) })),
        between: about('zwischenbilanz', 'zyklus', title).map((n) => bodyOf(n.path).slice(0, 4000)),
        ashes: about(NOTE_TYPE.ashes, 'zyklus', title).map((n) => bodyOf(n.path).slice(0, 3000)),
        era: bodyOf(eraNote?.path).slice(0, 5000),
      },
    };
  }

  return { due, collect };
}

/** Wohin die Notiz verlinkt wird und ob das, was endet, damit abgeschlossen ist. */
const PARENT = {
  stormReview: { type: 'feuersturm', heading: '12-Wochen-Review', closes: 'Feuersturm abgeschlossen' },
  ashes: { type: 'feuersturm', heading: 'Aschezeit danach', closes: null },
  cycleRetro: { type: 'phönix-zyklus', heading: 'Reviews & Bilanzen', closes: 'Zyklus abgeschlossen' },
};
export const parentOf = (sheet) => PARENT[sheet.kind];

export function ritualEntries(sheet, add) {
  const { closes } = PARENT[sheet.kind];
  add('ritualNote', { stormReview: 'Review-Notiz des Feuersturms', ashes: 'Notiz zur Aschezeit', cycleRetro: 'Retro-Notiz des Zyklus' }[sheet.kind]);
  add('ritualLink', `Link in „${sheet.ritual.title}“`);
  if (sheet.ritual.table) add('ritualTable', `Status in „${baseName(sheet.ritual.table)}“`);
  if (closes) add('ritualClose', closes);
}

/** Abschnitt mit neuem Stand in der Tabellenzeile dieses Rituals; `null`: keine passende Zeile. */
export function markRow(section, { kind, ritual, answers, blocks }, note) {
  const start = dmy(addDays(ritual.end, 1));
  const mine = (cells) => (kind === 'ashes' ? cells.some((c) => c.trim() === start) : cells.some((c) => c.includes(`[[${ritual.title}]]`) || (kind === 'stormReview' && c.trim() === dmy(ritual.end))));
  const lines = String(section ?? '').split('\n');
  let head = null;
  for (const [i, text] of lines.entries()) {
    const cells = text.trim().startsWith('|') ? text.split(/(?<!\\)\|/) : null;
    if (!cells) head = null;
    else if (!head) head = cells.map((c) => c.trim());
    else if (mine(cells)) {
      const status = head.indexOf('Status');
      if (status === -1) return null;
      const verdict = blocks.find((b) => b.use === 'verdict' && answers[b.id]);
      const label = verdict && VERDICTS.find((v) => v.id === answers[verdict.id].option)?.text;
      if (kind === 'ashes') cells[status] = ` 🌑 läuft → [[${note}]] `;
      if (kind === 'stormReview') cells[status] = ` ✅ abgeschlossen → [[${ritual.title}]] · [[${note}\\|Review]]${ritual.facts.average === null ? '' : ` Ø ${ritual.facts.average}`}${label ? ` · ${label}` : ''} `;
      if (kind === 'cycleRetro') {
        cells[status] = ' ✅ Abgeschlossen ';
        const link = head.indexOf('Link') === -1 ? status : head.indexOf('Link');
        if (!cells[link].includes(`[[${note}`)) cells[link] = ` ${[cells[link].trim(), `[[${note}\\|Retro]]`].filter(Boolean).join(' · ')} `;
      }
      lines[i] = cells.join('|');
      return lines.join('\n');
    }
  }
  return null;
}

/** Link auf die neue Notiz; ein vorhandener bleibt, nur sein „wird … erstellt“ fällt weg. */
export function linkLine(before, link) {
  if (!before?.includes(link)) return [before ?? '', `- ${link}`].filter(Boolean).join('\n');
  return before.split('\n').map((l) => (l.includes(link) ? l.replace(/ — \*wird [^*]*\*$/, '') : l)).join('\n');
}

const nameOf = ({ kind, ritual }) => ({
  stormReview: `Feuersturm-Review ${ritual.title}`,
  ashes: `Aschezeit ${addDays(ritual.end, 1).slice(0, 7)}`,
  cycleRetro: `Zyklus-Retro ${ritual.title}`,
})[kind];

function folderFor({ kind, ritual }) {
  if (kind !== 'stormReview') return ritual.folder;
  const parts = ritual.folder.split('/');
  return STORMS.test(parts.at(-1)) ? [...parts.slice(0, -1), 'reviews'].join('/') : ritual.folder;
}

export function ritualNote(sheet) {
  const { kind, ritual, blocks, answers, top } = sheet;
  const { title, facts, today, era, weeks = [] } = ritual;
  const block = (use) => blocks.find((b) => b.use === use && answers[b.id]);
  const text = (use) => {
    const b = block(use);
    return b ? answerText(b, answers[b.id], plain).trim().replace(/^(#{1,6}\s)/gm, '\\$1') : '';
  };
  const section = (heading, body, level = '##') => (body ? ['', `${level} ${heading}`, '', body] : []);
  const verdict = block('verdict') && answers[block('verdict').id];
  const results = block('results');
  const items = results ? answers[results.id].items : {};
  const goals = results && top.length
    ? ['| Ziel | Stand | Ergebnis |', '|------|-------|----------|', ...results.options.map((o) => `| ${cell(plain(o.text))} | ${cell(plain(o.hint)) || '–'} | ${items[o.id] ? `${ICON[items[o.id]]} ${RESULTS.find((r) => r.id === items[o.id]).text}` : 'offen gelassen'} |`)].join('\n')
    : '';
  const bilanz = verdict ? [VERDICTS.map((v) => `- [${verdict.option === v.id ? 'x' : ' '}] ${v.text}`).join('\n'), verdict.text ? plain(verdict.text) : ''].filter(Boolean).join('\n\n') : '';
  const notes = blocks.filter((b) => b.use === 'note' && answers[b.id]).map((b) => `- ${plain(b.question)} ${answerText(b, answers[b.id], plain).replace(/\s*\n\s*/g, ' ')}`).join('\n');
  const type = NOTE_TYPE[kind];
  const name = nameOf(sheet);
  const link = (t) => `[[${t}]]`;
  const head = (fields, heading, quote) => ['---', `type: ${type}`, `date: ${today}`, 'tags:', '  - phönix-progression', `  - ${type}`, ...fields.filter(Boolean), '---', '', `# ${heading}`, '', ...quote.filter(Boolean).map((q) => `> ${q}`)];
  let lines;
  if (kind === 'stormReview') {
    const facts_ = [facts.average === null ? '' : `- Ø Score: **${facts.average}/100**`, facts.trend ? `- Trend: ${facts.trend}` : '', facts.course.length ? `- Verlauf: ${facts.course.join(' · ')}` : ''].filter(Boolean).join('\n');
    lines = [
      ...head([`feuersturm: "${link(title)}"`, facts.average !== null && `ø_execution_score: ${facts.average}`, verdict?.option && `bilanz: ${verdict.option}`], `Feuersturm-Review: ${title}`, [`Datum: **${dmy(today)}**`, `Feuersturm: ${link(title)}`]),
      ...section('Execution-Verlauf', facts_), ...section('Ziele — Lag-Metriken final', goals),
      ...section('Was funktioniert hat', text('good')), ...section('Was nicht funktioniert hat', text('blocked')),
      ...section('Tieferliegende Strukturen', text('structures')), ...section('Verbesserungen für nächsten Feuersturm', text('adjust')),
      ...section('Notizen', notes), ...section('Gesamteinschätzung', bilanz), ...section('Verlinkte Feuer-Reviews', weeks.map((w) => `- ${link(w)}`).join('\n')),
    ];
  } else if (kind === 'ashes') {
    const energy = block('energy') && answers[block('energy').id].number;
    lines = [
      ...head(['status: aktiv', `feuersturm: "${link(title)}"`, ritual.cycle && `zyklus: "${link(ritual.cycle)}"`, energy && `energie_start: ${energy}`], name, [`Start: **${dmy(today)}**`, `Nach: ${link(title)}`]),
      ...section('Energie-Check (Start)', energy ? `- Aufladung: **${energy}/10**` : ''),
      ...(text('moment') || text('learned') ? ['', '## Rückblick'] : []),
      ...section('Wichtigster Moment', text('moment'), '###'), ...section('Über mich gelernt', text('learned'), '###'),
      ...section('Mitnehmen in die nächste Phase', text('keep')), ...section('Loslassen mit dem Feuersturm', text('letGo')),
      ...section('Erholung diese Woche', text('recovery')), ...section('Bewusst nicht', text('avoid')), ...section('Ausblick (leise)', text('outlook')),
      '', '## Notizen während der Woche',
    ];
  } else {
    const correction = block('correction') && answers[block('correction').id];
    lines = [
      ...head([`zyklus: "${link(title)}"`, ...facts.storms.map((s, i) => `feuersturm_${i + 1}: "${link(s.name)}"`), era && `ära: "${link(era)}"`, verdict?.option && `bilanz: ${verdict.option}`], `Zyklus-Retro: ${title}`, [`Datum: **${dmy(today)}**`, `Zyklus: ${link(title)}`, era && `Ära: ${link(era)}`]),
      ...section('Feuerstürme', facts.storms.map((s) => `- ${[link(s.name), s.score !== null && `Ø ${s.score}/100`, s.verdict && plain(s.verdict)].filter(Boolean).join(' · ')}`).join('\n')),
      ...section('Zyklus-Ziele — Endstand', goals), ...section('Was erreicht wurde', text('achieved')), ...section('Was verworfen oder geändert wurde', text('changed')),
      ...section('Erkenntnisse für den nächsten Zyklus', text('insights')),
      ...section('Alignment mit der Ära', [['Zahlen die Ergebnisse auf die Langzeitvision ein?', text('vision')], ['Müssen Werte oder Leitziele angepasst werden?', text('values')]].filter(([, a]) => a).map(([q, a]) => `**${q}**\n${a}`).join('\n\n')),
      ...section('Notizen', notes), ...section('Bilanz', [bilanz, correction ? `Kurskorrektur nötig: **${correction.option ?? plain(correction.text)}**` : ''].filter(Boolean).join('\n\n')),
    ];
  }
  return { path: `${folderFor(sheet)}/${name}.md`, content: `${lines.join('\n')}\n` };
}
