/**
 * Abweichungsbericht des Schattenbetriebs (VCP-133): Geräte vergleichen ihren
 * Vault mit dem Stand im Cockpit, während noch Obsidian Sync abgleicht, und
 * melden, was abweicht (journal.report). Kurze Abweichungen sind normal, weil
 * Obsidian Sync etwas hinterherläuft; als Problem gilt erst, was über mehr
 * als `GRACE_MS` wiederholt gesehen wurde (VCP-150).
 *
 * Hier: die Teile für die Zustandsseite und der Export für die Auswertung
 * (Markdown für Mensch und KI, dazu JSON).
 */

export const GRACE_MS = 10 * 60_000;
/** Ohne Bericht seit so langer Zeit gilt ein Gerät als verstummt. */
export const STALE_MS = 24 * 3_600_000;

export const KIND_LABELS = { only_local: 'nur auf dem Gerät', only_server: 'nur im Cockpit', different: 'Inhalt verschieden' };

/**
 * Dateitypen, die Obsidian Sync überträgt (VCP-140): Notizen, Canvas, Bases,
 * Bilder, Audio, Video, PDF. Alles andere (`.txt`, `.json`, Skripte …) kommt
 * über Obsidian Sync nie an; eine Abweichung dort ist erwartet, kein Fehler im
 * eigenen Sync.
 */
export const OBSIDIAN_SYNC_TYPES = new Set([
  'md', 'canvas', 'base',
  'avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp',
  'flac', 'm4a', 'mp3', 'ogg', 'wav', 'webm', '3gp',
  'mkv', 'mov', 'mp4', 'ogv',
  'pdf',
]);
/** Zeichen, die Obsidian Sync in Namen nicht überträgt (verboten auf Windows/Android). */
const FORBIDDEN_NAME = /[\\:*?"<>|]/;

export const EXPECTED_LABELS = { type: 'Dateityp, den Obsidian Sync nicht überträgt', name: 'Name mit Zeichen, die Obsidian Sync nicht überträgt', hidden: 'versteckte Datei oder versteckter Ordner' };

/**
 * Warum eine Abweichung erwartet ist, oder `null`, wenn sie zählt: Obsidian
 * Sync überträgt die Datei gar nicht, also kann sie auf Gerät und Cockpit
 * auseinanderliegen, ohne dass der eigene Sync etwas falsch macht.
 */
export function expectedReason(path) {
  const parts = String(path).split('/');
  const name = parts.at(-1);
  if (parts.some((p) => p.startsWith('.'))) return 'hidden';
  if (parts.some((p) => FORBIDDEN_NAME.test(p))) return 'name';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return OBSIDIAN_SYNC_TYPES.has(ext) ? null : 'type';
}

const age = (iso, now) => now - Date.parse(iso);
/**
 * Wie lange eine Abweichung beobachtet wurde: vom ersten bis zum letzten
 * Bericht, der sie enthielt (VCP-150). Nicht bis jetzt, denn vergleicht das
 * Gerät nicht mehr (Obsidian zu, Mac schläft), weiß niemand, ob sie noch
 * besteht. Ohne `lastSeen` (ältere Daten) gilt sie als einmal gesehen.
 */
export const observed = (d) => Math.max(0, Date.parse(d.lastSeen ?? d.since) - Date.parse(d.since));
const minutes = (ms) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} Tage`;
};

/**
 * Offene Abweichungen eines Geräts: `expected` (Obsidian Sync überträgt die
 * Datei nicht, VCP-140), `counted` (alle übrigen), davon `problems` (über
 * mehr als `GRACE_MS` wiederholt gesehen, VCP-150). Eine Abweichung aus nur
 * einem Bericht ist nie ein Problem, wie alt sie auch ist.
 */
export function openDiffs(device) {
  const open = device.diffs.filter((d) => !d.resolvedAt);
  const expected = open.filter((d) => expectedReason(d.path));
  const counted = open.filter((d) => !expectedReason(d.path));
  return { open, expected, counted, problems: counted.filter((d) => observed(d) > GRACE_MS) };
}

const expectedNote = (n) => (n ? `; ${n} erwartete Abweichung${n === 1 ? '' : 'en'} (Obsidian Sync überträgt die Dateien nicht)` : '');

/** Je Gerät ein Teil für die Karte „Sync“ auf der Zustandsseite. */
export function shadowItems(shadow, now = Date.now()) {
  return (shadow ?? []).map((dev) => {
    const { counted, expected, problems } = openDiffs(dev);
    const stale = age(dev.at, now) > STALE_MS;
    const sample = problems
      .slice(0, 5)
      .map((d) => `${d.path} (${KIND_LABELS[d.kind] ?? d.kind}, ${minutes(observed(d))} lang gesehen)`)
      .join('; ');
    const summary = (problems.length
      ? `${problems.length} Abweichung${problems.length === 1 ? '' : 'en'} länger als ${minutes(GRACE_MS)}: ${sample}${problems.length > 5 ? ' …' : ''}`
      : stale
        ? 'kein Vergleich seit über einem Tag'
        : counted.length
          ? `${counted.length} Abweichung${counted.length === 1 ? '' : 'en'}, bisher nicht länger als ${minutes(GRACE_MS)} gesehen (Obsidian Sync läuft vermutlich noch), ${dev.compared} Dateien verglichen`
          : `keine Abweichungen, ${dev.compared} Dateien verglichen`) + expectedNote(expected.length);
    return {
      id: `sync-shadow-${dev.device}`,
      name: `Vergleich ${dev.name ?? dev.device}`,
      // Ein alter Vergleich sagt nichts über heute, auch wenn er Abweichungen fand.
      state: stale ? 'unknown' : problems.length ? 'error' : 'ok',
      summary,
      lastOkAt: problems.length ? null : dev.at,
      lastErrorAt: problems.length ? dev.at : null,
      lastError: null,
    };
  });
}

/**
 * Bericht als Markdown zum Weitergeben, etwa an Claude: was ist offen, was
 * hat sich nach wie langer Zeit aufgelöst, mit einer kurzen Anleitung.
 */
export function shadowMarkdown(shadow, { now = Date.now(), adapter = null } = {}) {
  const lines = [
    '# Abweichungsbericht Schattenbetrieb (Cockpit Sync)',
    '',
    `Stand: ${new Date(now).toISOString()}${adapter ? ` · Sync im Cockpit: ${adapter}` : ''}`,
    '',
    'Während Obsidian Sync den Vault abgleicht, vergleicht das Plugin „Cockpit Sync“ auf jedem Gerät den lokalen Vault mit dem Stand im Cockpit (SHA-256 je Datei) und meldet Abweichungen.',
    `Kurze Abweichungen sind normal (Obsidian Sync läuft hinterher); als Problem gilt, was über mehr als ${minutes(GRACE_MS)} in mehreren Vergleichen gesehen wurde.`,
    'Spalte „gesehen“: Zeit vom ersten bis zum letzten Vergleich, der die Abweichung enthielt. Spalte „aufgelöst nach“: Zeit bis zum ersten Vergleich ohne sie; dazwischen lag womöglich eine Pause (Obsidian zu, Gerät im Ruhezustand), aufgelöst war sie also womöglich früher.',
    'Arten: `only_local` = nur auf dem Gerät, `only_server` = nur im Cockpit, `different` = Inhalt verschieden.',
    'Spalte „erwartet“: Obsidian Sync überträgt die Datei nicht (`type` = Dateityp außer Notizen, Canvas, Bases, Bildern, Audio, Video, PDF; `name` = Zeichen wie `:` im Namen; `hidden` = versteckt). Solche Abweichungen zählen nicht als Problem.',
    '',
    'Für die Auswertung: Welche Abweichungen deuten auf Fehler im eigenen Sync hin (Pfade, Unicode-Normalisierung NFC/NFD, Groß-/Kleinschreibung, Anhänge, iOS-Eigenheiten), welche nur auf Verzug von Obsidian Sync? Ist der Umstieg vertretbar?',
  ];
  if (!shadow?.length) lines.push('', 'Noch kein Gerät hat einen Vergleich gemeldet.');
  for (const dev of shadow ?? []) {
    const { open, expected, problems } = openDiffs(dev);
    const resolved = dev.diffs.filter((d) => d.resolvedAt);
    lines.push('', `## ${dev.name ?? dev.device}`, '', `- Client: ${dev.client ?? 'unbekannt'}`, `- Letzter Vergleich: ${dev.at} (${dev.compared} Dateien)`, `- Offen: ${open.length}, davon erwartet: ${expected.length}, Probleme: ${problems.length}`, `- In 30 Tagen aufgelöst: ${resolved.length}`);
    if (open.length) {
      // Erwartete zuletzt, damit die echten oben stehen.
      const sorted = [...open].sort((a, b) => Boolean(expectedReason(a.path)) - Boolean(expectedReason(b.path)));
      lines.push('', '### Offen', '', '| Pfad | Art | seit | zuletzt gesehen | gesehen | erwartet |', '|---|---|---|---|---|---|');
      for (const d of sorted) lines.push(`| ${cell(d.path)} | ${d.kind} | ${d.since} | ${d.lastSeen ?? d.since} | ${minutes(observed(d))} | ${expectedReason(d.path) ?? ''} |`);
    }
    if (resolved.length) {
      // Nach beobachteter Dauer, nicht nach der bis zur Auflösung: die enthält Pausen zwischen den Vergleichen.
      const sorted = [...resolved].sort((a, b) => observed(b) - observed(a));
      lines.push('', '### Aufgelöst (am längsten gesehene zuerst)', '', '| Pfad | Art | seit | zuletzt gesehen | aufgelöst | gesehen | aufgelöst nach | erwartet |', '|---|---|---|---|---|---|---|---|');
      for (const d of sorted.slice(0, 500)) lines.push(`| ${cell(d.path)} | ${d.kind} | ${d.since} | ${d.lastSeen ?? d.since} | ${d.resolvedAt} | ${minutes(observed(d))} | ≤ ${minutes(Date.parse(d.resolvedAt) - Date.parse(d.since))} | ${expectedReason(d.path) ?? ''} |`);
      if (sorted.length > 500) lines.push('', `… und ${sorted.length - 500} weitere (vollständig im JSON-Export).`);
    }
  }
  return `${lines.join('\n')}\n`;
}

const cell = (text) => `\`${String(text).replace(/[|`]/g, (c) => `\\${c}`)}\``;

/** Geräte für den JSON-Export: alle Abweichungen, die erwarteten mit `expected` markiert. */
export function shadowJson(shadow) {
  return (shadow ?? []).map((dev) => ({ ...dev, diffs: dev.diffs.map((d) => ({ ...d, expected: expectedReason(d.path) })) }));
}
