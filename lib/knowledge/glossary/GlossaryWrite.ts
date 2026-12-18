/**
 * The one place vkb writes a file a person owns. Safe under concurrency via a lock around
 * read-decide-write plus an atomic replace; additive only — never edits or deletes a row, and a
 * different meaning is written only when the caller asserts a new sense.
 */
import { open, unlink } from 'fs/promises';
import { join }         from 'path';

import { resolveLanguagePack }                                         from '../../content/language/Language';
import { writeFileAtomically }                                         from '../../platform/AtomicFile';
import { CORPUS_CONFIG, KB }                                           from '../../platform/Paths';
import { normalizeAcronymKey, parseAcronymEntries, type AcronymEntry } from './Acronyms';

export function glossaryPath(): string {
  return join(KB, CORPUS_CONFIG.glossary_file ?? 'glossary.md');
}

export class GlossaryWriteError extends Error {}

export type GlossaryAddOutcome =
  | 'added'
  | 'another-meaning-added'
  /** Nothing written, and that is a success. */
  | 'unchanged'
  /** A different meaning exists and the caller did not assert `newSense`. Nothing written. */
  | 'undecided-sense';

export interface GlossaryAddRequest {
  term:       string;
  meaning:    string;
  context?:   string | undefined;
  uncertain?: boolean | undefined;
  section?:   string | undefined;
  /** The caller asserts a different sense, not a paraphrase of a recorded meaning. */
  newSense?:  boolean | undefined;
}

export interface GlossaryAddReport {
  outcome:          GlossaryAddOutcome;
  term:             string;
  section:          string;
  existingMeanings: string[];
  reason:           string | null;
}

/** Line breaks collapse; a pipe is refused, since the parser has no escape for it. */
function cellValue(raw: string, fieldName: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.includes('|')) {
    throw new GlossaryWriteError(`The ${fieldName} cannot contain "|" — it is the glossary table's column separator. Rewrite it without one.`);
  }
  return collapsed;
}

function sameMeaning(one: string, other: string): boolean {
  const normalize = (value: string) =>
    value
      .replace(/\*\*/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/[.;,]+$/, '');
  return normalize(one) === normalize(other);
}

interface GlossarySectionPlace {
  /** `""` for the table above every heading. */
  heading:           string;
  /** `null` when the section holds no table yet. */
  insertAtLine:      number | null;
  appendTableAtLine: number;
}

/**
 * Appends after the section's last row, never sorts: the ordering is the person's. A heading with no
 * table still matches, so a second section of the same name is never created.
 */
function placeInSection(lines: readonly string[], matchesHeading: (heading: string) => boolean): GlossarySectionPlace | null {
  let heading: string | null = matchesHeading('') ? '' : null;
  let insertAtLine: number | null = null;
  let sectionEndsAtLine = lines.length;
  // Read exactly as `parseAcronymEntries` reads: code fences and CRLF.
  let insideCodeFence = false;
  for (const [lineIndex, rawLine] of lines.entries()) {
    const line = rawLine.replace(/\r$/, '');
    if (/^\s*(```|~~~)/.test(line)) {
      insideCodeFence = !insideCodeFence;
      if (heading !== null) sectionEndsAtLine = lineIndex + 1;
      continue;
    }
    if (insideCodeFence) {
      if (heading !== null) sectionEndsAtLine = lineIndex + 1;
      continue;
    }
    const headingMatch = line.match(/^##\s+(.+)/);
    if (headingMatch) {
      // First match wins, so a duplicated heading is appended to rather than multiplied.
      if (heading !== null) return { heading, insertAtLine, appendTableAtLine: sectionEndsAtLine };
      if (matchesHeading(headingMatch[1]!.trim())) {
        heading = headingMatch[1]!.trim();
        sectionEndsAtLine = lineIndex + 1;
      }
      continue;
    }
    if (heading === null) continue;
    if (/^\|/.test(line)) insertAtLine = lineIndex + 1;
    if (line.trim() !== '') sectionEndsAtLine = lineIndex + 1;
  }
  return heading === null ? null : { heading, insertAtLine, appendTableAtLine: sectionEndsAtLine };
}

function tableRow(term: string, meaning: string, context: string): string {
  return `| ${term} | ${meaning} | ${context} |`;
}

/** A row the parser drops (separator-like, header-like, too short) would be re-added forever, so parse it back. */
function assertRowIsReadableBack(row: string, termKey: string, headerRow: string): void {
  const [parsedBack] = parseAcronymEntries([headerRow, '|---|---|---|', row].join('\n'), CORPUS_CONFIG.content_language);
  if (parsedBack && parsedBack.variants.includes(termKey)) return;
  throw new GlossaryWriteError(
    `The glossary cannot store "${termKey}" as a term: a row spelled that way is not readable back ` +
      'as an entry, so it would never be found by `vkb acronym` and would be re-added on every run. ' +
      'A term needs at least two characters after dots are removed, and cannot be a table separator ' +
      'or a column heading. Nothing was written.',
  );
}

/**
 * Lock via exclusive create (`wx`). Taking over a dead holder's lock, the traps:
 *   - an empty or unparseable lock is ALIVE (the window between the create and writing the pid);
 *   - liveness is `kill(pid, 0)`, never file age, and `EPERM` means ALIVE (another user's process);
 *   - the pid is re-read right before stealing; the acquirer verifies its own pid, and release
 *     unlinks only a lock that still names us.
 * Known limit: two waiters stealing the same dead pid can still race in a microsecond window.
 */
const LOCK_ATTEMPT_INTERVAL_MILLISECONDS = 25;
const LOCK_ATTEMPTS = 400; // ~10 s

async function lockHolderProcessId(lockFilePath: string): Promise<number | null> {
  const holder = await Bun.file(lockFilePath)
    .text()
    .catch(() => null);
  if (holder === null) return null;
  const processId = Number.parseInt(holder.trim(), 10);
  return Number.isInteger(processId) && processId > 0 ? processId : null;
}

function processExists(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but is not ours to signal.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function withGlossaryLock<Result>(action: () => Promise<Result>): Promise<Result> {
  const lockFilePath = `${glossaryPath()}.lock`;
  const ourStamp = `${process.pid}\n`;
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    let lockFile;
    try {
      lockFile = await open(lockFilePath, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const holderProcessId = await lockHolderProcessId(lockFilePath);
      // Unreadable → assume alive and wait. Readable and gone → re-read, and steal only if the same
      // dead pid is still the one named.
      if (holderProcessId !== null && !processExists(holderProcessId)) {
        if ((await lockHolderProcessId(lockFilePath)) === holderProcessId) await unlink(lockFilePath).catch(() => {});
      }
      await Bun.sleep(LOCK_ATTEMPT_INTERVAL_MILLISECONDS);
      continue;
    }
    await lockFile.write(ourStamp);
    await lockFile.close();
    // Someone may have stolen it while the pid was being written.
    if ((await lockHolderProcessId(lockFilePath)) !== process.pid) {
      await Bun.sleep(LOCK_ATTEMPT_INTERVAL_MILLISECONDS);
      continue;
    }
    try {
      return await action();
    } finally {
      if ((await lockHolderProcessId(lockFilePath)) === process.pid) await unlink(lockFilePath).catch(() => {});
    }
  }
  throw new GlossaryWriteError(
    `The glossary has been locked by another vkb process for too long: ${lockFilePath}. ` +
      'Nothing was written. Retry; if it persists, check for a stopped vkb process and remove that file.',
  );
}

/** Every decision is made from the bytes read inside the lock. */
export async function addGlossaryEntry(request: GlossaryAddRequest): Promise<GlossaryAddReport> {
  const term = cellValue(request.term, 'term');
  const meaning = cellValue(request.meaning, 'meaning');
  const context = cellValue(request.context ?? '', 'context');
  const requestedSection = request.section === undefined ? null : cellValue(request.section, 'section');
  if (!term) throw new GlossaryWriteError('A glossary entry needs a term.');
  if (requestedSection !== null && !requestedSection) throw new GlossaryWriteError('--section needs a heading, not blank space.');
  if (!meaning) {
    throw new GlossaryWriteError(
      'A glossary entry needs a meaning. If the corpus never settles one, say so in the meaning and pass --uncertain, rather than filing an empty row.',
    );
  }
  if (request.newSense && request.uncertain) {
    throw new GlossaryWriteError('--new-sense and --uncertain cannot be combined: a new sense is a settled meaning, and --uncertain says there is none. Nothing was written.');
  }

  const languagePack = resolveLanguagePack(CORPUS_CONFIG.content_language);
  const isUncertainSection = (heading: string) => languagePack.uncertainSectionMarkers.some((marker) => heading.toLowerCase().includes(marker));
  // A legacy or hand-made conflicts section is still recognised: its rows claim meanings.
  const isConflictSection = (heading: string) => heading.toLowerCase().includes('conflict');

  return withGlossaryLock(async () => {
    const file = Bun.file(glossaryPath());
    if (!(await file.exists())) {
      throw new GlossaryWriteError(
        `No glossary file: ${CORPUS_CONFIG.glossary_file ?? 'glossary.md'} (expected in the KB directory). ` +
          'Nothing was written. Create it, or point vkb at another file: vkb config set glossary_file <name>',
      );
    }
    const markdown = await file.text();
    const entries = parseAcronymEntries(markdown, CORPUS_CONFIG.content_language);
    const termKey = normalizeAcronymKey(term);
    const existing = entries.filter((entry: AcronymEntry) => entry.variants.includes(termKey));

    if (existing.some((entry) => sameMeaning(entry.meaning, meaning))) {
      return {
        outcome:          'unchanged' as const,
        term,
        section:          existing.find((entry) => sameMeaning(entry.meaning, meaning))!.section,
        existingMeanings: [],
        reason:           'the glossary already records this term with this meaning',
      };
    }
    // Only an uncertain-section row claims no meaning.
    const competingMeanings = existing.filter((entry) => !isUncertainSection(entry.section) || isConflictSection(entry.section));
    if (request.uncertain && competingMeanings.length > 0) {
      return {
        outcome:          'unchanged' as const,
        term,
        section:          competingMeanings[0]!.section,
        existingMeanings: competingMeanings.map((entry) => entry.meaning),
        reason:           'the glossary already settles this term, so filing it as uncertain would undo that',
      };
    }

    const addsAnotherMeaning = competingMeanings.length > 0 && !request.uncertain;
    if (addsAnotherMeaning && !request.newSense) {
      return {
        outcome:          'undecided-sense' as const,
        term,
        section:          competingMeanings[0]!.section,
        existingMeanings: competingMeanings.map((entry) => entry.meaning),
        reason:
          'the glossary already records a different meaning for this term; if yours says the same thing in other words, ' +
          'reuse the recorded wording and write nothing, and if it is a different sense, add it again with --new-sense',
      };
    }
    // Settling an uncertain term is fine, but the now-stale uncertain row is reported, never removed.
    const shadowedUncertainMeanings = request.uncertain
      ? []
      : existing
        .filter((entry) => isUncertainSection(entry.section) && !isConflictSection(entry.section))
        .map((entry) => entry.meaning);
    const row = tableRow(term, meaning, context);
    // Written vocabulary comes from the pack's own fields, never the unioned parsing list `glossaryHeader`.
    const headerRow = `| ${languagePack.glossaryColumns.abbreviation} | ${languagePack.glossaryColumns.meaning} | ${languagePack.glossaryColumns.context} |`;
    assertRowIsReadableBack(row, termKey, headerRow);
    // Keep the file's own line ending.
    const lineEnding = markdown.includes('\r\n') ? '\r\n' : '\n';
    const lines = markdown.split(/\r?\n/);

    // Explicit `--section`; else, for an uncertain term, whatever section plays that role, then the
    // pack's heading; everything else goes into the opening table.
    const defaultHeading = request.uncertain ? languagePack.glossarySections.uncertain : null;
    const namedHeading = requestedSection ?? defaultHeading;
    // `uncertainSectionMarkers` also matches a conflicts section, which is never written into.
    const playsTheRole = request.uncertain ? (candidate: string) => isUncertainSection(candidate) && !isConflictSection(candidate) : null;
    const byRole = !requestedSection && playsTheRole ? placeInSection(lines, playsTheRole) : null;
    const byName =
      namedHeading === null
        ? placeInSection(lines, (candidate) => candidate === '')
        : placeInSection(lines, (candidate) => candidate.toLowerCase() === namedHeading.toLowerCase());
    const place = byRole ?? byName;

    let writtenSection: string;
    if (place !== null && place.insertAtLine !== null) {
      lines.splice(place.insertAtLine, 0, row);
      writtenSection = place.heading;
    } else {
      const table = [headerRow, '|---|---|---|', row];
      if (place) {
        lines.splice(place.appendTableAtLine, 0, '', ...table);
        writtenSection = place.heading;
      } else {
        writtenSection = namedHeading ?? '';
        while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
        lines.push('', ...(writtenSection ? [`## ${writtenSection}`, ''] : []), ...table);
      }
    }
    await writeGlossaryAtomically(lines.join(lineEnding).replace(/(\r?\n)*$/, lineEnding));

    return {
      outcome:          addsAnotherMeaning ? ('another-meaning-added' as const) : ('added' as const),
      term,
      section:          writtenSection,
      existingMeanings: addsAnotherMeaning ? competingMeanings.map((entry) => entry.meaning) : shadowedUncertainMeanings,
      reason:           !addsAnotherMeaning && shadowedUncertainMeanings.length > 0 ? 'an unresolved entry for this term is still listed and now reads as stale' : null,
    };
  });
}

async function writeGlossaryAtomically(content: string): Promise<void> {
  await writeFileAtomically(glossaryPath(), content);
}
