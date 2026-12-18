// `vkb coverage`: a draft read as a set of queries. The draft is only ever a query, never a source.
import { existsSync, realpathSync } from 'fs';
import { isAbsolute, join }         from 'path';

import { LANGUAGE_CODES, type LanguageCode } from '../../lib/content/language/Language';
import {
  describeReliability,
  loadSourceLabels,
  reliabilityIsInUse,
  sourceLabelsFingerprint
} from '../../lib/corpus/SourceLabels';
import {
  buildIndex,
  loadIndex,
  searchIndexIsStale,
  type Bm25Index
} from '../../lib/knowledge/search/Bm25';
import {
  CoverageRefusedError,
  coverageOf,
  type CoverageCandidate,
  type CoverageDraftVersion,
  type CoverageReport
} from '../../lib/knowledge/search/Coverage';
import { readExpansionTableIfCurrent }                       from '../../lib/knowledge/search/ExpansionTableFile';
import { densePortFor, type DensePort, type HybridFallback } from '../../lib/knowledge/search/Hybrid';
import { GLOSSARY_FILE, WORK_ROOT, requireConfig }           from '../../lib/platform/Paths';
import {
  OperationRefusal,
  type CoverageJsonDocument,
  type CoverageReportOptions,
  type CoverageResponse
} from '../../lib/ui/Contracts';
import type { ArgumentParser }                    from '../arguments/ArgumentParser';
import { hybridFallbackNotice }                   from '../search/SearchCommand';
import { describeSearchHit, matchedOnItsSummary } from '../search/SearchHit';

const COVERAGE_LANGUAGE_USAGE = LANGUAGE_CODES.map((code) => `[--${code} <file>]`).join(' ');
const COVERAGE_USAGE =
  `vkb coverage [<file>] ${COVERAGE_LANGUAGE_USAGE} [--per-section N] [--depth N] [--category X] [--not-near] [--max-sections N] [--lexical] [--json]`;
// `hybrid` is still accepted, as `vkb search` accepts it; fusion is the default.
const COVERAGE_OPTION_NAMES = [...LANGUAGE_CODES, 'per-section', 'depth', 'category', 'not-near', 'max-sections', 'hybrid', 'lexical', 'json'];

/** One version of the draft as it was typed: the path, and the flag it came under (null for the bare file). */
interface WrittenVersion {
  language:    LanguageCode | null;
  writtenPath: string;
}

function asTyped(version: WrittenVersion): string {
  return version.language === null ? `"${version.writtenPath}"` : `--${version.language} "${version.writtenPath}"`;
}

// A ranking is not a judgement about the draft; this line says so under every table.
const CANDIDATES_NOT_FINDINGS =
  'these are candidates, not findings — a reader decides whether an uncited passage belongs';

export interface CoverageReportContext {
  /**
   * Build the index first when it is missing, label-stale or older than a card. Absent, a missing or
   * label-stale index is refused with a 503 naming `vkb index`: a route answering a query writes nothing.
   */
  rebuildStaleIndex?: boolean;
  /** `--max-sections`, which the page does not offer. */
  maxSections?:       number;
  /** The dense side; `vkb open` hands in the port of the embedder it holds. */
  densePortFor?:      (index: Bm25Index) => Promise<{ port: DensePort | null; fallback: HybridFallback }>;
}

/** A whole-number option, refused rather than defaulted: a NaN would silently search with the default. */
function requireWholeNumberOption(written: string | undefined, name: string): number | undefined {
  if (written === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(written)) {
    console.error(`--${name} takes a whole number of 1 or more; got "${written}".`);
    console.error(`  Usage: ${COVERAGE_USAGE}`);
    process.exit(1);
  }
  return Number(written);
}

/** `cited` / `UNCITED`, padded so the document paths line up under each other. */
function citationMarkerOf(candidate: CoverageCandidate): string {
  return candidate.cited ? 'cited   ' : 'UNCITED ';
}

/** A version's name on a printed line: its language, or `untagged` for the bare file. */
function languageLabelOf(language: LanguageCode | null): string {
  return language ?? 'untagged';
}

function printReport(
  report: CoverageReport,
  writtenVersions: readonly WrittenVersion[],
  isHybrid: boolean,
  showReliability: boolean,
): void {
  // Languages are named only when there are several, so a single draft prints as it always did.
  const severalVersions = writtenVersions.length > 1;
  const draftDescription = severalVersions
    ? writtenVersions.map((version) => `${version.writtenPath} [${languageLabelOf(version.language)}]`).join(' + ')
    : writtenVersions[0]!.writtenPath;
  console.log(
    `coverage of ${draftDescription} — ${report.sectionCount} section(s) against ${report.documentsInScope} document(s) in scope`,
  );
  if (report.citedDocuments.length) console.log(`cited in this draft: ${report.citedDocuments.join(', ')}`);

  for (const section of report.sections) {
    if (severalVersions) {
      const headings = section.versions.map((sectionVersion) =>
        `[${languageLabelOf(sectionVersion.language)}] ${sectionVersion.heading ?? '(no heading)'}  [${sectionVersion.characters} chars]`);
      console.log(`\n§${section.index + 1}  ${headings.join('  |  ')}`);
      if (section.pairing === 'heading') {
        console.log('  (paired by heading — the versions cut it into different numbers of sections, so each is searched whole)');
      }
      for (const sectionVersion of section.versions) console.log(`  [${languageLabelOf(sectionVersion.language)}] ${sectionVersion.excerpt}`);
    } else {
      console.log(`\n§${section.index + 1}  ${section.heading ?? '(no heading)'}  [${section.characters} chars]`);
      console.log(`  ${section.excerpt}`);
    }
    if (!section.candidates.length) {
      console.log('  (nothing in the corpus came near this section)');
      continue;
    }
    for (const candidate of section.candidates) {
      const { title } = describeSearchHit(candidate);
      // The ranking is deliberately blind to the rating, so this is the only place the rating enters the answer.
      const rating = showReliability ? `  ${describeReliability(candidate.reliability)}` : '';
      console.log(`  ${citationMarkerOf(candidate)} #${candidate.rank}  ${title}  [${candidate.category}]${rating}`);
      if (isHybrid) console.log(`    rankers: ${candidate.matchedRankers.join(', ')}`);
      if (severalVersions) console.log(`    languages: ${candidate.matchedLanguages.join(', ') || 'untagged'}`);
      if (candidate.reading)
        console.log('    ⟨authored reading of an image — written by a reader, not extracted; verify against the picture⟩');
      // A row matched on its card quotes nothing: card prose reaches no agent.
      if (!matchedOnItsSummary(candidate)) console.log(`    ${candidate.snippet}`);
    }
  }

  if (report.documentsNotNear) {
    console.log(`\nnot near — ${report.documentsNotNear.length} in-scope document(s) no section came near:`);
    for (const documentPath of report.documentsNotNear) console.log(`  ${documentPath}`);
  }
  console.log(`\n${CANDIDATES_NOT_FINDINGS}`);
}

/** The index a coverage run searches: rebuilt on demand when allowed, else refused when missing or label-stale. */
async function indexForCoverage(rebuildStaleIndex: boolean): Promise<{ index: Bm25Index; reliabilityInUse: boolean }> {
  const sourceLabels = await loadSourceLabels();
  const reliabilityInUse = reliabilityIsInUse(sourceLabels);
  let index = await loadIndex();
  if (!rebuildStaleIndex) {
    if (!index) throw new OperationRefusal(503, 'This corpus has no search index yet — run `vkb index`, then check coverage again.');
    if (index.sourceLabelsFingerprint !== sourceLabelsFingerprint(sourceLabels)) {
      throw new OperationRefusal(
        503,
        'The search index was built under different source labels, so a candidate could be a document the corpus has since left out — run `vkb index` first.',
      );
    }
    return { index, reliabilityInUse };
  }
  if (!index) {
    console.error('No index found — building first…');
    index = await buildIndex();
  } else if (index.sourceLabelsFingerprint !== sourceLabelsFingerprint(sourceLabels)) {
    console.error('Source labels changed since the index was built — rebuilding first…');
    index = await buildIndex();
  } else if (await searchIndexIsStale(index)) {
    console.error('The index is behind the cards or the confidentiality markers — rebuilding first…');
    index = await buildIndex();
  }
  return { index, reliabilityInUse };
}

async function runCoverage(
  draftVersions: readonly CoverageDraftVersion[],
  options: CoverageReportOptions,
  context: CoverageReportContext,
): Promise<{ report: CoverageReport; reliabilityInUse: boolean }> {
  // Refused here too, for every caller: unscoped, "not near" names most of the corpus on any draft.
  if (options.notNear && options.category === null) {
    throw new OperationRefusal(400, '"notNear" needs "category": unscoped it names most of the corpus on any draft, which says nothing about the draft.');
  }
  const { index, reliabilityInUse } = await indexForCoverage(context.rebuildStaleIndex === true);

  // Read, never built: a query writes nothing.
  const expansion = await readExpansionTableIfCurrent(index);
  if (!expansion && GLOSSARY_FILE && existsSync(GLOSSARY_FILE)) {
    console.error('Glossary expansions are not built for this index — run `vkb index`; searching without them.');
  }

  const dense = options.hybrid ? await (context.densePortFor ?? densePortFor)(index) : { port: null, fallback: 'none' as HybridFallback };

  try {
    const report = await coverageOf(index, draftVersions, {
      ...(options.perSection === null ? {} : { perSection: options.perSection }),
      ...(options.depth === null ? {} : { depth: options.depth }),
      ...(context.maxSections === undefined ? {} : { maxSections: context.maxSections }),
      ...(options.category === null ? {} : { category: options.category }),
      notNear:  options.notNear,
      expansion,
      hybrid:   options.hybrid,
      dense:    dense.port,
      fallback: dense.fallback,
    });
    return { report, reliabilityInUse };
  } catch (error) {
    // 413: the one refusal a route can meet is the size of what was sent.
    if (error instanceof CoverageRefusedError) throw new OperationRefusal(413, error.message);
    throw error;
  }
}

/** Pasted text read as a set of queries: the `vkb coverage --json` document without its `file` key. */
export async function coverageReport(text: string, options: CoverageReportOptions, context: CoverageReportContext = {}): Promise<CoverageResponse> {
  return (await runCoverage([{ language: null, text }], options, context)).report;
}

export async function coverageCommand(commandArguments: ArgumentParser): Promise<void> {
  const {
    flag, option, optionValues, positionals, rejectUnknownOptions
  } = commandArguments;
  requireConfig();
  // Before the positionals are read: the value after an unknown `--flag` would otherwise read as a second file.
  rejectUnknownOptions(COVERAGE_OPTION_NAMES, COVERAGE_USAGE);
  const fileArguments = positionals();
  const languageVersions: WrittenVersion[] = [];
  for (const language of LANGUAGE_CODES) {
    const writtenPaths = optionValues(language);
    // One version per language: two Dutch drafts are two drafts, and reading one would report the other as checked.
    if (writtenPaths.length > 1) {
      console.error(`--${language} was given ${writtenPaths.length} times; coverage reads one version of the draft per language.`);
      console.error(`  Usage: ${COVERAGE_USAGE}`);
      process.exit(1);
    }
    for (const writtenPath of writtenPaths) {
      // An unset shell variable would otherwise resolve to the working directory itself.
      if (!writtenPath.trim()) {
        console.error(`--${language} takes the path of one version of the draft; got "${writtenPath}".`);
        process.exit(1);
      }
      languageVersions.push({ language, writtenPath });
    }
  }
  if (fileArguments.length > 1 || (!fileArguments.length && !languageVersions.length)) {
    console.error(`Usage: ${COVERAGE_USAGE}`);
    console.error('  Reads one outline or draft — or one version of it per language — and asks the corpus, per section, what it should have opened.');
    if (fileArguments.length > 1) console.error('  A path containing spaces has to be quoted.');
    process.exit(1);
  }
  // The bare file first, then `LANGUAGE_CODES` order: the first version is the one `file` and each section report.
  const writtenVersions: WrittenVersion[] = [
    ...fileArguments.map((writtenPath): WrittenVersion => ({ language: null, writtenPath })),
    ...languageVersions,
  ];
  const perSection = requireWholeNumberOption(option('per-section'), 'per-section');
  const depth = requireWholeNumberOption(option('depth'), 'depth');
  const maxSections = requireWholeNumberOption(option('max-sections'), 'max-sections');
  const categoryFilter = option('category');
  const notNear = flag('not-near');
  if (notNear && categoryFilter === undefined) {
    console.error('--not-near needs --category: unscoped it names most of the corpus on any draft, which says nothing about the draft.');
    console.error(`  Usage: ${COVERAGE_USAGE}`);
    process.exit(1);
  }

  // Resolved against the working directory, not the process's own.
  const draftFilePaths = writtenVersions.map((version) => {
    const draftFilePath = isAbsolute(version.writtenPath) ? version.writtenPath : join(WORK_ROOT, version.writtenPath);
    if (!existsSync(draftFilePath)) {
      console.error(`No such file: ${version.writtenPath}`);
      console.error('  The path is taken relative to the working directory, the way `vkb new` prints one.');
      process.exit(1);
    }
    return draftFilePath;
  });
  // By real path, so `draft.md`, `./draft.md` and a symlink to it are one file.
  const realPaths = draftFilePaths.map((draftFilePath) => realpathSync(draftFilePath));
  for (const [laterPosition, realPath] of realPaths.entries()) {
    const earlierPosition = realPaths.indexOf(realPath);
    if (earlierPosition === laterPosition) continue;
    console.error(
      `${asTyped(writtenVersions[earlierPosition]!)} and ${asTyped(writtenVersions[laterPosition]!)} are the same file; ` +
        'coverage would read one text twice and report it as checked in two languages. Give each version its own file.',
    );
    process.exit(1);
  }
  const draftVersions = await Promise.all(writtenVersions.map(async (version, position) => ({
    language: version.language,
    text:     await Bun.file(draftFilePaths[position]!).text(),
  })));

  const hybridRequested = flag('hybrid');
  const lexicalRequested = flag('lexical');
  if (lexicalRequested && hybridRequested) {
    console.error('--lexical and --hybrid contradict each other: --lexical is BM25 alone, --hybrid fuses the model in (which is the default). Pass one of them.');
    process.exit(1);
  }
  let coverage: { report: CoverageReport; reliabilityInUse: boolean };
  try {
    coverage = await runCoverage(
      draftVersions,
      {
        perSection: perSection ?? null,
        depth:      depth ?? null,
        category:   categoryFilter ?? null,
        notNear,
        hybrid:     !lexicalRequested,
      },
      { rebuildStaleIndex: true, ...(maxSections === undefined ? {} : { maxSections }) },
    );
  } catch (error) {
    if (!(error instanceof OperationRefusal)) throw error;
    console.error(error.message);
    process.exit(1);
  }
  const { report, reliabilityInUse } = coverage;

  // After the run: `embedding-failed` is only reachable there. `disabled` stays quiet unless `--hybrid` asked.
  if (!lexicalRequested && (hybridRequested || report.fallback !== 'disabled')) {
    const notice = hybridFallbackNotice(report.fallback);
    if (notice) console.error(notice);
  }

  if (flag('json')) {
    // `file` is the path as typed, so a consumer gets its own spelling back.
    const { schemaVersion, ...restOfReport } = report;
    const versions = report.versions.map((version, position) => ({
      language:     version.language,
      file:         writtenVersions[position]!.writtenPath,
      sectionCount: version.sectionCount,
    }));
    console.log(JSON.stringify({
      schemaVersion, file: writtenVersions[0]!.writtenPath, ...restOfReport, versions
    } satisfies CoverageJsonDocument, null, 1));
    return;
  }
  printReport(report, writtenVersions, report.ranking === 'hybrid', reliabilityInUse);
}
