/**
 * `vkb glossary` and `vkb acronym`. `glossary add` is the one command that writes a file a person
 * owns; its exit codes: 0 written or already there, 1 nothing written, 2 nothing written because the
 * sense is undecided. Matching is exact after normalisation, so writers run `vkb acronym` first.
 */
import { join, relative }         from 'path';
import { eventsSinceReview }      from '../../lib/corpus/Changelog';
import { mergeEventsPerDocument } from '../../lib/corpus/PendingDocuments';
import type { AcronymEntry }      from '../../lib/knowledge/glossary/Acronyms';
import {
  loadIndex,
  queryTokensFor,
  search,
  type Bm25Index,
  type Hit
} from '../../lib/knowledge/search/Bm25';
import { EXTRACTION_ROOT } from '../../lib/platform/ExtractionLayout';
import {
  CORPUS_CONFIG,
  KB,
  WORK_ROOT,
  requireConfig
} from '../../lib/platform/Paths';
import { toPosixPath }                            from '../../lib/platform/Platform';
import type { ArgumentParser }                    from '../arguments/ArgumentParser';
import { requireCorpusRelativePath }              from '../arguments/CorpusPathArgument';
import { describeSearchHit, matchedOnItsSummary } from '../search/SearchHit';

const DOCUMENTS_SHOWN_PER_CANDIDATE = 4;

/** The subcommands `vkb glossary` accepts; the dispatch consults this list, so drift fails the completion check. */
export const GLOSSARY_SUBCOMMANDS = ['add', 'scan'] as const;

type GlossarySubcommand = (typeof GLOSSARY_SUBCOMMANDS)[number];

function isGlossarySubcommand(candidate: string | undefined): candidate is GlossarySubcommand {
  return GLOSSARY_SUBCOMMANDS.includes(candidate as GlossarySubcommand);
}

const GLOSSARY_USAGE = [
  'Usage: vkb glossary scan [<relpath>] [--pending] [--json]',
  '       vkb glossary add "<term>" "<meaning>" [--context "<text>"] [--new-sense] [--uncertain] [--section "<heading>"] [--json]',
].join('\n');

const GLOSSARY_ADD_USAGE = 'vkb glossary add "<term>" "<meaning>" [--context "<text>"] [--new-sense] [--uncertain] [--section "<heading>"] [--json]';
/**
 * The term already has a different meaning and the caller has not said whether theirs is a new
 * sense. Unlike 1, it is answered by a decision (drop a paraphrase or add `--new-sense`), not a retry.
 */
const GLOSSARY_UNDECIDED_SENSE_EXIT_CODE = 2;

async function glossaryAddCommand(commandArguments: ArgumentParser): Promise<void> {
  const {
    flag, option, positionals, rejectExtraPositionals, rejectUnknownOptions 
  } = commandArguments;
  // Checked first: a misspelled `--uncertain` would otherwise file an unsettled meaning as settled.
  rejectUnknownOptions(['context', 'new-sense', 'uncertain', 'section', 'json'], GLOSSARY_ADD_USAGE);
  const [, term, meaning] = positionals();
  const asJson = flag('json');
  // Under --json every outcome, refusal included, is JSON on stdout.
  const failWith: (message: string) => never = (message) => {
    if (asJson) console.log(JSON.stringify({ outcome: 'error', term: term ?? '', message }, null, 1));
    console.error(message);
    process.exit(1);
  };
  if (!term || !meaning) {
    failWith(`vkb glossary add needs a term and a meaning: vkb glossary add "TCO" "Total Cost of Ownership".\n${GLOSSARY_USAGE}`);
  }
  rejectExtraPositionals(3, GLOSSARY_ADD_USAGE);
  const { addGlossaryEntry, GlossaryWriteError } = await import('../../lib/knowledge/glossary/GlossaryWrite');
  const report = await addGlossaryEntry({
    term,
    meaning,
    context:   option('context'),
    uncertain: flag('uncertain'),
    section:   option('section'),
    newSense:  flag('new-sense'),
  }).catch((error: Error) => failWith(error instanceof GlossaryWriteError ? error.message : `Cannot write the glossary: ${error.message}`));

  if (asJson) {
    console.log(JSON.stringify(report, null, 1));
    if (report.outcome === 'undecided-sense') process.exit(GLOSSARY_UNDECIDED_SENSE_EXIT_CODE);
    return;
  }
  const inSection = report.section ? ` in "${report.section}"` : '';
  if (report.outcome === 'unchanged') {
    console.log(`Unchanged: ${report.reason} ("${report.term}"${inSection}).`);
    for (const existing of report.existingMeanings) console.log(`  already recorded: ${existing}`);
    return;
  }
  if (report.outcome === 'undecided-sense') {
    console.log(`Not written: "${report.term}" already has a different meaning${inSection}.`);
    for (const existing of report.existingMeanings) console.log(`  already recorded: ${existing}`);
    console.log('  If yours says the same thing in other words, write nothing — reuse the recorded wording.');
    console.log(`  If it is a different sense, add it again with --new-sense. (Exit code ${GLOSSARY_UNDECIDED_SENSE_EXIT_CODE}: nothing written, a decision owed.)`);
    process.exit(GLOSSARY_UNDECIDED_SENSE_EXIT_CODE);
  }
  if (report.outcome === 'another-meaning-added') {
    console.log(`Added "${report.term}"${inSection} as another meaning, beside the one(s) already recorded:`);
    for (const existing of report.existingMeanings) console.log(`  also means: ${existing}`);
    return;
  }
  console.log(`Added "${report.term}"${inSection}.`);
  // Something older about the same term is now stale; nothing is edited, but the reader is told.
  for (const stale of report.existingMeanings) console.log(`  ⚠ still listed as unresolved: ${stale}`);
  if (report.existingMeanings.length) console.log(`  ${report.reason}. Remove that row by hand once you are satisfied this meaning is right.`);
}

export async function glossaryCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag, positionals, rejectExtraPositionals } = commandArguments;
  requireConfig();
  const [subcommand, documentPath] = positionals();
  if (!isGlossarySubcommand(subcommand)) {
    console.error(GLOSSARY_USAGE);
    process.exit(1);
  }
  if (subcommand === 'add') {
    await glossaryAddCommand(commandArguments);
    return;
  }
  if (subcommand !== 'scan') {
    // Unreachable while GLOSSARY_SUBCOMMANDS is {add, scan}: a new name without a branch fails to compile here.
    const unhandled: never = subcommand;
    throw new Error(`unhandled glossary subcommand: ${String(unhandled)}`);
  }
  rejectExtraPositionals(2, 'vkb glossary scan [<relpath>] [--pending] [--json]');
  const { MissingExtractionError, scanForAcronymCandidates } = await import('../../lib/knowledge/glossary/Glossary');
  // One named document, the documents pending review, or every extraction.
  let scopedDocuments: string[] | undefined;
  if (documentPath) scopedDocuments = [requireCorpusRelativePath(documentPath)];
  else if (flag('pending'))
    scopedDocuments = [...mergeEventsPerDocument(await eventsSinceReview()).entries()]
      .filter(([, pending]) => pending.type !== 'deleted')
      .map(([pendingPath]) => pendingPath);
  if (flag('pending') && !documentPath && !scopedDocuments?.length) {
    console.log('Nothing pending review — no documents to scan. (A bare `vkb glossary scan` covers the whole corpus.)');
    return;
  }
  const { candidates, documentsScanned } = await scanForAcronymCandidates(scopedDocuments, {
    // A pending document may have failed to extract; `vkb new` reports that, not this scan.
    ...(documentPath ? {} : { skipMissing: true }),
  }).catch((error: Error) => {
    console.error(error instanceof MissingExtractionError ? error.message : `Cannot scan: ${error.message}`);
    process.exit(1);
  });
  if (flag('json')) {
    console.log(JSON.stringify({ documentsScanned, candidates }, null, 1));
    return;
  }
  console.log(`Scanned ${documentsScanned} extraction(s): ${candidates.length} candidate term(s) the glossary does not list.`);
  for (const candidate of candidates) {
    const documentList =
      candidate.documents.slice(0, DOCUMENTS_SHOWN_PER_CANDIDATE).join(', ') +
      (candidate.documents.length > DOCUMENTS_SHOWN_PER_CANDIDATE ? `, …and ${candidate.documents.length - DOCUMENTS_SHOWN_PER_CANDIDATE} more` : '');
    console.log(`\n■ ${candidate.term}  ×${candidate.occurrences}  in ${candidate.documents.length} document(s)`);
    console.log(`  documents: ${documentList}`);
    if (candidate.meaningHint) console.log(`  hint (spelled out in the text, verify it): ${candidate.meaningHint}`);
    console.log(`  context: ${candidate.snippet}`);
  }
  if (candidates.length) {
    console.log(
      '\nNothing was written to the glossary — this is a to-resolve list.' +
        `\nFor each term: read the full context in ${toPosixPath(relative(WORK_ROOT, EXTRACTION_ROOT))}/ (\`vkb search\` finds the occurrences),` +
        '\nthen record what you worked out:' +
        '\n  vkb glossary add "<term>" "<meaning>" --context "<where it is used>"' +
        '\nA meaning the corpus never settles goes in with --uncertain rather than as a guess. The command is safe to run' +
        '\nfrom parallel agents: it locks the file and never overwrites a row. A term that already means something else is' +
        '\nwritten only with --new-sense, once you have checked it is not the recorded meaning in other words.',
    );
  }
}

const ACRONYM_USAGE = 'vkb acronym "<abbreviation>" ["<abbreviation>" …] [--json]';

/** `vkb search` is the command for the rest. */
const ACRONYM_CORPUS_OCCURRENCES_SHOWN = 3;

const ACRONYM_SNIPPET_CHARACTERS = 200;

/** "Not attempted" is the glossary-hit case: a term the glossary knows is never searched for. */
type AcronymCorpusSearchState = 'not-attempted' | 'searched' | 'term-too-short' | 'no-index';

interface AcronymGlossaryMatch {
  abbreviation: string;
  meaning:      string;
  section:      string;
  context:      string;
}

/** Backs both the human listing and the `--json` array, so the two cannot drift. */
interface AcronymTermResult {
  term:            string;
  /**
   * `unknown` = the corpus was searched, for the term as written (no fallbacks), and has none;
   * `not-checked` = nothing was consulted (no usable tokens, or no readable index), so it says
   * nothing about the corpus.
   */
  outcome:         'glossary' | 'corpus' | 'unknown' | 'not-checked';
  glossaryMatches: AcronymGlossaryMatch[];
  nearMatches:     AcronymGlossaryMatch[];
  corpusSearch:    AcronymCorpusSearchState;
  documents:       Hit[];
}

function acronymGlossaryMatchOf(entry: AcronymEntry): AcronymGlossaryMatch {
  return {
    abbreviation: entry.abbreviation, meaning: entry.meaning, section: entry.section, context: entry.context 
  };
}

/**
 * `vkb acronym "<a>" "<b>" …` — many terms per call, so setup is paid once. The single-term human
 * output shows no per-term heading and no tally.
 */
export async function acronymCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag, positionals, rejectUnknownOptions } = commandArguments;
  requireConfig();
  rejectUnknownOptions(['json'], ACRONYM_USAGE);
  // Not joined into one query: a multi-word term must be quoted.
  const terms = positionals();
  const asJson = flag('json');
  if (!terms.length) {
    console.error(`Usage: ${ACRONYM_USAGE}`);
    process.exit(1);
  }
  const { loadAcronyms, lookupAcronym } = await import('../../lib/knowledge/glossary/Acronyms');
  const glossaryFileName = CORPUS_CONFIG.glossary_file ?? 'glossary.md';
  // A missing glossary file stops here; an empty one falls through to the corpus-occurrence path.
  if (!(await Bun.file(join(KB, glossaryFileName)).exists())) {
    console.error(`No glossary file: ${glossaryFileName} (expected in the KB directory).`);
    console.error('  Create it with a header row, or point vkb at another file: vkb config set glossary_file <name>');
    process.exit(1);
  }
  const entries = await loadAcronyms();
  if (!entries.length && !asJson) console.log(`(${glossaryFileName} has no entries yet — searching the corpus instead.)`);

  // Loaded at most once, and only when a term needs it.
  let loadedIndex: Bm25Index | null | undefined;
  const indexForFallback = async (): Promise<Bm25Index | null> => {
    if (loadedIndex === undefined) loadedIndex = await loadIndex();
    return loadedIndex;
  };

  const results: AcronymTermResult[] = [];
  for (const term of terms) {
    const { exact, near } = lookupAcronym(entries, term);
    if (exact.length) {
      results.push({
        term, outcome: 'glossary', glossaryMatches: exact.map(acronymGlossaryMatchOf), nearMatches: [], corpusSearch: 'not-attempted', documents: [] 
      });
      continue;
    }
    const nearMatches = near.map(acronymGlossaryMatchOf);
    const index = await indexForFallback();
    if (!index) {
      // No readable index means the corpus was never consulted, which is not "no occurrences".
      results.push({
        term, outcome: 'not-checked', glossaryMatches: [], nearMatches, corpusSearch: 'no-index', documents: [] 
      });
      continue;
    }
    // "R&D"-style terms tokenize to nothing, which is not "no occurrences". Checked against the
    // index's own stopwords, which in a mixed-language corpus differ from the content language's.
    if (!queryTokensFor(index, term).length) {
      results.push({
        term, outcome: 'not-checked', glossaryMatches: [], nearMatches, corpusSearch: 'term-too-short', documents: [] 
      });
      continue;
    }
    // `fallbacks: false` — the one command that asks for it: this decides whether the corpus
    // contains the term at all, so a suffix-strip or compound-split guess must not answer.
    const { documents } = search(index, term, { top: ACRONYM_CORPUS_OCCURRENCES_SHOWN, fallbacks: false });
    results.push({
      term, outcome: documents.length ? 'corpus' : 'unknown', glossaryMatches: [], nearMatches, corpusSearch: 'searched', documents 
    });
  }

  if (asJson) {
    // Still v1: widening the union changes no existing value, while a bump would reject the whole payload.
    console.log(JSON.stringify({
      schemaVersion: 1, glossaryFile: glossaryFileName, glossaryEntryCount: entries.length, results 
    }, null, 1));
    return;
  }

  // Finding nothing is a lookup that worked: exit 0, as `vkb search` does.
  const showTermHeadings = results.length > 1;
  for (const [resultIndex, result] of results.entries()) {
    if (showTermHeadings) console.log(`\n─── "${result.term}"  (${resultIndex + 1} of ${results.length}) ───`);
    if (result.glossaryMatches.length) {
      for (const match of result.glossaryMatches) {
        console.log(`\n${match.abbreviation} — ${match.meaning}`);
        console.log(`  section: ${match.section}`);
        if (match.context) console.log(`  ${match.context}`);
      }
      if (result.glossaryMatches.length > 1) console.log(`\n(${result.glossaryMatches.length} meanings — context decides.)`);
      continue;
    }
    console.log(`Not in the glossary: "${result.term}".`);
    if (result.nearMatches.length) {
      console.log('\nClose matches:');
      for (const match of result.nearMatches) console.log(`  ${match.abbreviation} — ${match.meaning}  (${match.section})`);
    }
    if (result.corpusSearch === 'no-index') {
      console.log('\n(No readable search index, so the corpus was not searched. Run `vkb index` and try again.)');
      continue;
    }
    if (result.corpusSearch === 'term-too-short') {
      console.log('\n(Cannot search the corpus for this abbreviation — it is too short after tokenization.)');
      continue;
    }
    if (!result.documents.length) {
      console.log('\nNo corpus occurrences found either.');
      continue;
    }
    console.log('\nCorpus occurrences (via search index):');
    for (const hit of result.documents) {
      console.log(`  ■ ${describeSearchHit(hit).title}`);
      // A summary match has no snippet; an empty indented line would read as a quote of nothing.
      if (!matchedOnItsSummary(hit)) console.log(`    ${hit.snippet.slice(0, ACRONYM_SNIPPET_CHARACTERS)}`);
    }
    console.log('\nIf you work out the meaning, record it — the next reader should not have to repeat this search:');
    console.log(`  vkb glossary add ${JSON.stringify(result.term)} "<meaning>" --context "<where it is used>"`);
    console.log('  …or with --uncertain, if the corpus never actually spells it out.');
  }
  if (showTermHeadings) {
    const countOf = (outcome: AcronymTermResult['outcome']) => results.filter((result) => result.outcome === outcome).length;
    const tallyParts = [
      `${countOf('glossary')} in the glossary`,
      `${countOf('corpus')} with corpus occurrences only`,
      `${countOf('unknown')} unknown`,
    ];
    // Never folded into "unknown": with no readable index every term lands here.
    if (countOf('not-checked')) tallyParts.push(`${countOf('not-checked')} not checked against the corpus`);
    console.log(`\n${results.length} term(s): ${tallyParts.join(', ')}.`);
  }
}
