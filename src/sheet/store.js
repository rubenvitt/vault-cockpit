import { mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivate } from '../cockpit/settings.js';

/**
 * Bögen als JSON-Dateien, eine je Bogen: `2026-02-10-plan.json`, für die Woche unter ihrem Montag,
 * für die großen Rituale unter dem letzten Tag des Feuersturms, Zyklus oder Flugs. Wird ein Bogen neu erstellt,
 * bleibt der alte als `2026-02-10-plan~1.json` liegen; gelöscht wird nie.
 */
// `cycleRetro` gibt es nicht mehr, alte Bögen bleiben lesbar.
const KIND = 'plan|review|weekPlan|weekReview|stormReview|ashes|eraReview|stormPlan|flightPlan|cycleRetro';
const ID = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-(${KIND})$`);
const FILE = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-(${KIND})(~\\d+)?\\.json$`);

export const sheetId = (date, kind) => `${date}-${kind}`;

export function createSheetStore({ dir }) {
  mkdirSync(dir, { recursive: true });
  const files = () => readdirSync(dir).filter((f) => FILE.test(f)).sort();
  const pathOf = (id) => {
    if (!ID.test(String(id))) throw new Error('Unbekannter Bogen');
    return join(dir, `${id}.json`);
  };
  const read = (file) => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  };
  return {
    get: (id) => (ID.test(String(id)) ? read(pathOf(id)) : null),
    save(sheet) {
      writePrivate(pathOf(sheet.id), `${JSON.stringify(sheet)}\n`);
      return sheet;
    },
    /** Alle Bögen dieser Arten, auch ältere; ohne beiseitegelegte. */
    ofKinds: (kinds) => files().filter((f) => !f.includes('~') && kinds.some((k) => f.endsWith(`-${k}.json`))).map((f) => read(join(dir, f))),
    /** Legt den bisherigen Bogen beiseite, damit unter derselben ID ein neuer entstehen kann. */
    archive(id) {
      const taken = files();
      let n = 1;
      while (taken.includes(`${id}~${n}.json`)) n += 1;
      renameSync(pathOf(id), join(dir, `${id}~${n}.json`));
    },
    /** Abgeschickte Bögen vor `date`, neueste zuerst; `week` trennt Wochen- von Tagesbögen. */
    recent(date, limit, { week = false } = {}) {
      return files()
        .filter((f) => !f.includes('~') && (week ? /-week/ : /-(plan|review)\./).test(f) && f.slice(0, 10) < date)
        .reverse()
        .slice(0, limit * 2)
        .map((f) => read(join(dir, f)))
        .filter((s) => s?.submittedAt)
        .slice(0, limit);
    },
    snapshot: () => Buffer.from(JSON.stringify(Object.fromEntries(files().map((f) => [f, read(join(dir, f))])))),
    /** Aus einer Sicherung: Dateien darin ersetzen gleichnamige, andere bleiben. */
    replaceWith(buf) {
      const all = JSON.parse(buf.toString('utf8'));
      for (const [f, sheet] of Object.entries(all)) if (FILE.test(f)) writePrivate(join(dir, f), `${JSON.stringify(sheet)}\n`);
    },
  };
}
