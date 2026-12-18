// `vkb search` ranks tokenized text; `vkb context` scans literally, for what tokenization drops (`R&D`).
import { existsSync }         from 'fs';
import { relative }           from 'path';
import {
  CONTEXT_SEARCH_DEFAULTS,
  compileContextPattern,
  searchExtractedCorpus,
  type ContextSearchOptions
} from '../../lib/content/extraction/Context';
import { isImageDocument }                                                   from '../../lib/content/extraction/ImageReading';
import { LANGUAGE_CODES, type LanguageCode }                                 from '../../lib/content/language/Language';
import { documentPathOfWalkedFolder, loadManifest, walkedExtractionScopeOf } from '../../lib/corpus/Manifest';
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
  statisticsLanguageOf
} from '../../lib/knowledge/search/Bm25';
import { readExpansionTableIfCurrent } from '../../lib/knowledge/search/ExpansionTableFile';
import {
  densePortFor,
  hybridSearch,
  type HybridFallback,
  type HybridHit
} from '../../lib/knowledge/search/Hybrid';
import type { WeightedQueryToken } from '../../lib/knowledge/search/util/QueryExpansionUtil';
import { EXTRACTION_ROOT }         from '../../lib/platform/ExtractionLayout';
import {
  GLOSSARY_FILE,
  WORK_ROOT,
  categoryOf,
  requireConfig
} from '../../lib/platform/Paths';
import { toPosixPath }                            from '../../lib/platform/Platform';
import type { SearchJsonDocument }                from '../../lib/ui/Contracts';
import type { ArgumentParser }                    from '../arguments/ArgumentParser';
import { requireCorpusRelativePath }              from '../arguments/CorpusPathArgument';
import { describeSearchHit, matchedOnItsSummary } from './SearchHit';

const SEARCH_LANGUAGE_USAGE = LANGUAGE_CODES.map((code) => `[--${code} "<terms>"]...`).join(' ');
const SEARCH_USAGE = `vkb search ["<terms>"] ${SEARCH_LANGUAGE_USAGE} [--also "<terms>"]... [--top N] [--category X] [--lexical | --embedding-only] [--json]`;
// `hybrid` is still accepted: fusion is the default, and a script passing it must not be refused.
const SEARCH_OPTION_NAMES = [...LANGUAGE_CODES, 'also', 'top', 'category', 'hybrid', 'lexical', 'embedding-only', 'json'];

/** A state that leaves a search without a dense side, and the command that clears it. */
function denseUnavailability(fallback: Exclude<HybridFallback, 'none'>): { state: string; remedy: string } {
  switch (fallback) {
    case 'disabled':
      return {
        state:  'Dense retrieval is off for this corpus (embedding_model: none)',
        remedy: 'turn it on with `vkb config set embedding_model <id>`, `vkb embed install` and `vkb index`.',
      };
    case 'store-missing':
      return { state: 'This corpus has no dense index yet', remedy: 'build one with `vkb index`.' };
    case 'store-stale':
      return { state: 'The dense index is behind the corpus', remedy: 'rebuild it with `vkb index`.' };
    case 'tool-missing':
      return { state: 'The local embedding server is not installed', remedy: '`vkb embed status` names the tool and how to install it.' };
    case 'model-missing':
      return { state: 'The embedding model is not downloaded', remedy: 'run `vkb embed install`.' };
    case 'embedding-failed':
      return { state: 'The embedding server did not answer', remedy: '`vkb embed status` says whether the tool and the model are in place.' };
  }
}

/** The stderr line a fused search that fell back prints before answering lexically (exit 0). Shared with `vkb coverage`. */
export function hybridFallbackNotice(fallback: HybridFallback): string | null {
  if (fallback === 'none') return null;
  const { state, remedy } = denseUnavailability(fallback);
  return `${state} — searching lexically; ${remedy}`;
}

/** The line `--embedding-only` prints when there is no dense side, before exiting 1 with nothing on stdout. */
export function embeddingOnlyRefusal(fallback: HybridFallback): string {
  if (fallback === 'none') return '--embedding-only could not rank by dense retrieval; `vkb embed status` says what is in place.';
  const { state, remedy } = denseUnavailability(fallback);
  return `${state} — --embedding-only ranks by dense retrieval alone, so there is nothing to answer from; ${remedy}`;
}

/** Two decimals with the trailing zero dropped: `0.5`, `0.35`. */
function formatExpansionWeight(weight: number): string {
  return String(Number(weight.toFixed(2)));
}

interface PrintedExpansionGroup {
  sourceSpelling: string;
  reason:         string;
  /** The glossary cell verbatim; null for a suffix or compound guess, which names no cell. */
  label:          string | null;
  weight:         number;
  tokens:         string[];
}

/**
 * The additions grouped by the spelling they came from and by the glossary cell that gave them, so
 * one sense's tokens are never printed under another sense's label.
 */
function expansionGroupsOf(query: string, expansions: readonly WeightedQueryToken[]): PrintedExpansionGroup[] {
  const groupsByAttribution = new Map<string, PrintedExpansionGroup>();
  for (const expansion of expansions) {
    const sourceSpelling = expansion.expandedFrom ?? query;
    const reason = expansion.reason ?? 'expansion';
    const label = expansion.label ?? null;
    // JSON rather than a joined string: a separator may occur inside a glossary cell.
    const attribution = JSON.stringify([sourceSpelling, reason, label]);
    const group = groupsByAttribution.get(attribution);
    if (group) group.tokens.push(expansion.token);
    else {
      groupsByAttribution.set(attribution, {
        sourceSpelling, reason, label, weight: expansion.weight, tokens: [expansion.token]
      });
    }
  }
  return [...groupsByAttribution.values()];
}

/**
 * `expanded "klanten avg": klanten → klant (suffix ×0.35); avg → algemene verordening gegevensbescherming
 * (glossary "Algemene Verordening Gegevensbescherming" ×0.5)`, or null when nothing was added.
 */
function expansionLineFor(query: string, expansions: readonly WeightedQueryToken[]): string | null {
  if (!expansions.length) return null;
  const groups = expansionGroupsOf(query, expansions).map((group) => {
    const source = group.label ? `${group.reason} "${group.label}"` : group.reason;
    return `${group.sourceSpelling} → ${group.tokens.join(' ')} (${source} ×${formatExpansionWeight(group.weight)})`;
  });
  return `expanded "${query}": ${groups.join('; ')}`;
}

export async function searchCommand(commandArguments: ArgumentParser): Promise<void> {
  const {
    flag, joinedPositionalsFrom, option, optionValues, rejectUnknownOptions
  } = commandArguments;
  requireConfig();
  // Before the query is assembled: the value after an unknown `--flag` would otherwise join the query.
  rejectUnknownOptions(SEARCH_OPTION_NAMES, SEARCH_USAGE);
  const positionalQuery = joinedPositionalsFrom(0);
  const languagePhrasings = LANGUAGE_CODES.flatMap((language) => optionValues(language).map((text) => ({ text, language })));
  // An empty phrasing (an unset shell variable) is refused before the usage check.
  for (const phrasing of languagePhrasings) {
    if (phrasing.text.trim()) continue;
    console.error(`--${phrasing.language} takes search terms; got "${phrasing.text}".`);
    process.exit(1);
  }
  // With a language flag the terms are optional; `--also` alone is a phrasing of a question, not one.
  if (!positionalQuery && !languagePhrasings.length) {
    console.error(`Usage: ${SEARCH_USAGE}`);
    process.exit(1);
  }
  const sourceLabels = await loadSourceLabels();
  let index = await loadIndex();
  if (!index) {
    console.error('No index found — building first…');
    index = await buildIndex();
  } else if (index.sourceLabelsFingerprint !== sourceLabelsFingerprint(sourceLabels)) {
    // Every hit could otherwise come from a document the labels now ignore.
    console.error('Source labels changed since the index was built — rebuilding first…');
    index = await buildIndex();
  } else if (await searchIndexIsStale(index)) {
    // Cards are written between syncs and nothing on that path rebuilds the index.
    console.error('The index is behind the cards or the confidentiality markers — rebuilding first…');
    index = await buildIndex();
  }
  const categoryFilter = option('category');
  // Refused rather than defaulted: NaN, 0, negatives and fractions would all silently serve the default.
  const requestedTop = option('top');
  if (requestedTop !== undefined && !/^[1-9]\d*$/.test(requestedTop)) {
    console.error(`--top takes a whole number of 1 or more; got "${requestedTop}".`);
    process.exit(1);
  }
  // Fusion is the default, so the three flags name departures and are refused in pairs rather than by precedence.
  const hybridRequested = flag('hybrid');
  const lexicalRequested = flag('lexical');
  const embeddingOnlyRequested = flag('embedding-only');
  if (hybridRequested && embeddingOnlyRequested) {
    console.error('--hybrid and --embedding-only contradict each other: --hybrid fuses BM25 with dense retrieval, --embedding-only leaves BM25 out. Pass one of them.');
    process.exit(1);
  }
  if (lexicalRequested && embeddingOnlyRequested) {
    console.error('--lexical and --embedding-only contradict each other: one leaves the model out, the other leaves BM25 out. Pass one of them.');
    process.exit(1);
  }
  if (lexicalRequested && hybridRequested) {
    console.error('--lexical and --hybrid contradict each other: --lexical is BM25 alone, --hybrid fuses the model in (which is the default). Pass one of them.');
    process.exit(1);
  }
  // Read, never built: a query writes nothing. Keyed on the index's tokenizer, so read after the index.
  const expansion = await readExpansionTableIfCurrent(index);
  // Only when there is a glossary to expand from; not under `--embedding-only`, which consults no BM25.
  if (!expansion && !embeddingOnlyRequested && GLOSSARY_FILE && existsSync(GLOSSARY_FILE)) {
    console.error('Glossary expansions are not built for this index — run `vkb index`; searching without them.');
  }
  // An empty `--also` (an unset shell variable) would quietly re-rank the typed query.
  const alsoQueries = optionValues('also');
  for (const alsoQuery of alsoQueries) {
    if (alsoQuery.trim()) continue;
    console.error(`--also takes search terms; got "${alsoQuery}".`);
    process.exit(1);
  }
  // Bare terms, then each language's phrasings, then every `--also`; `queryLanguages` is read position by position.
  const queries = [...(positionalQuery ? [positionalQuery] : []), ...languagePhrasings.map((phrasing) => phrasing.text), ...alsoQueries];
  const queryLanguages: (LanguageCode | null)[] = [
    ...(positionalQuery ? [null] : []),
    ...languagePhrasings.map((phrasing) => phrasing.language),
    ...alsoQueries.map(() => null),
  ];
  const denseRequested = !lexicalRequested;
  const dense = denseRequested ? await densePortFor(index) : { port: null, fallback: 'none' as HybridFallback };
  const results = await hybridSearch(index, queries, {
    ...(requestedTop === undefined ? {} : { top: Number(requestedTop) }),
    ...(categoryFilter ? { category: categoryFilter } : {}),
    expansion,
    queryLanguages,
    hybrid:        denseRequested,
    embeddingOnly: embeddingOnlyRequested,
    dense:         dense.port,
    fallback:      dense.fallback,
  });
  // After the search: `embedding-failed` is only reachable there. `disabled` stays quiet unless `--hybrid` asked.
  if (!embeddingOnlyRequested && (hybridRequested || results.fallback !== 'disabled')) {
    const notice = hybridFallbackNotice(results.fallback);
    if (notice) console.error(notice);
  }
  // Refused rather than narrated: a lexical list must never be parsed as a dense one. Nothing on stdout, exit 1.
  if (embeddingOnlyRequested && results.ranking !== 'dense') {
    console.error(embeddingOnlyRefusal(results.fallback));
    process.exit(1);
  }
  if (flag('json')) {
    // Every key is always present, so a consumer never reads its own argv to learn the shape; `score` is absent when fused.
    console.log(JSON.stringify({ query: positionalQuery || queries[0]!, ...results } satisfies SearchJsonDocument, null, 1));
    return;
  }
  // Before the results: a hit reached by an expansion looks like a match on the query itself.
  for (const askedQuery of results.queries) {
    const line = expansionLineFor(askedQuery, results.expansionsPerQuery[askedQuery] ?? []);
    if (line) console.log(line);
  }
  const showLanguage = new Set(results.documents.map((hit) => statisticsLanguageOf(hit.language))).size > 1;

  // A fused run has a position and no score; a hybrid run is fused whatever the query count.
  const isHybrid = results.ranking === 'hybrid';
  const isDenseOnly = results.ranking === 'dense';
  // The queries the search ran, deduplicated: a text given twice is one query and keeps its BM25 score.
  const isFused = results.queries.length > 1 || isHybrid || isDenseOnly;

  // `klanttevredenheid [nl]`, `[en/nl]` for both; nothing for a phrasing with no language.
  const phrasingWithItsLanguages = (matchedQuery: string): string => {
    const languages = Object.hasOwn(results.languagesPerQuery, matchedQuery) ? results.languagesPerQuery[matchedQuery]! : [];
    return languages.length ? `${matchedQuery} [${languages.join('/')}]` : matchedQuery;
  };

  // Asked of the labels, not the hits, so a corpus that never rated anything prints exactly as before.
  const showReliability = reliabilityIsInUse(sourceLabels);

  const printHit = (hit: HybridHit) => {
    const { title } = describeSearchHit(hit);
    const languageTag = showLanguage ? `  ${hit.language}` : '';
    // A rating reorders without touching a score, so a rated corpus prints the position beside it.
    const scoreText = hit.score === undefined ? '' : `score ${hit.score.toFixed(1)}`;
    const positionText = hit.score === undefined || showReliability ? `#${hit.rank}` : '';
    const rankAndScore = [positionText, scoreText].filter(Boolean).join('  ');
    console.log(`\n■ ${title}  [${hit.category}]${languageTag}  ${rankAndScore}`);
    if (isFused) console.log(`  matched: ${hit.matchedQueries.map(phrasingWithItsLanguages).join(', ')}`);
    if (isHybrid) console.log(`  rankers: ${hit.matchedRankers.join(', ')}`);
    if (showReliability) console.log(`  reliability: ${describeReliability(hit.reliability)}`);
    if (hit.reading) console.log('  ⟨authored reading of an image — written by a reader, not extracted; verify against the picture⟩');
    if (hit.image) console.log(`  image: ${hit.image}  ⟨a reader's description of a picture here — written from the rendered page, not extracted⟩`);
    // A hit matched on the card quotes nothing: card prose can mislead, so the reader opens the document's own text.
    if (!matchedOnItsSummary(hit)) console.log(`  ${hit.snippet}`);
  };

  // Both counts are documents: a hit is a chunk, and up to three chunks per document are shown.
  const documentsShown = new Set(results.documents.map((hit) => hit.doc)).size;
  const rowCount = results.documents.length === documentsShown ? '' : ` (${results.documents.length} hits)`;
  // Omitted at zero.
  const denseOnlyNote = isHybrid && results.denseOnlyDocumentCount > 0
    ? ` (${results.denseOnlyDocumentCount} found only by meaning)`
    : '';
  const summary = results.documents.length
    ? `showing ${documentsShown} of ${results.documentMatchCount}${rowCount}${denseOnlyNote}`
    : categoryFilter
      ? `nothing in category "${categoryFilter}"`
      : 'nothing matched';
  console.log(`\nDOCUMENTS — ${summary}`);
  for (const hit of results.documents) printHit(hit);
  // The number changed meaning for this call, so a legend says which it got.
  if (isDenseOnly) {
    console.log('\n(#N is a rank by dense retrieval alone — BM25 was not consulted — not a score)');
  } else if (isHybrid) {
    console.log('\n(#N is a fused rank of BM25 and dense retrieval, not a score)');
  } else if (isFused) {
    console.log(`\n(#N is a fused rank across ${results.queries.length} queries, not a score; run one query for BM25 scores)`);
  }
}


const CONTEXT_USAGE =
  'vkb context "<regex>" [--path "<relpath>"] [--category X] [--window N] [--max-hits N] [--per-file N] [--extracted-only] [-i] [--json]';
const CONTEXT_ANCHOR_USAGE = 'vkb context --anchor "slide 12" "<relpath>" [--extracted-only] [--json]';
/** Every option `vkb context` accepts, in both its forms — the sweep and the single anchor. */
const CONTEXT_OPTION_NAMES = ['path', 'category', 'window', 'max-hits', 'per-file', 'extracted-only', 'anchor', 'ignore-case', 'json'] as const;
/** `-i` is the one short flag vkb has. Kept apart from the long names so `--i` is not a spelling of it. */
const CONTEXT_SHORT_FLAGS = ['i'] as const;

/** A whole-number option or the default; NaN would silently produce empty snippets. */
function requireWholeNumberOption(commandArguments: ArgumentParser, name: string, defaultValue: number): number {
  const written = commandArguments.option(name);
  if (written === undefined) return defaultValue;
  const value = Number(written);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`--${name} needs a whole number of 1 or more; got "${written}".`);
    console.error(`  Usage: ${CONTEXT_USAGE}`);
    process.exit(1);
  }
  return value;
}

/** Compile the query, or stop with the engine's own complaint about it — never a silent no-match. */
function requireUsablePattern(pattern: string, ignoreCase: boolean): RegExp {
  try {
    return compileContextPattern(pattern, ignoreCase);
  } catch (error) {
    console.error(`Not a usable regular expression: ${pattern}`);
    console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    console.error('  A literal string with regex punctuation in it has to be escaped: "R&D \\(central\\)".');
    process.exit(1);
  }
}

/** `vkb context --anchor "slide 12" "<relpath>"`: one anchor's text, cut at the offsets the join reports for that unit. */
async function printOneAnchor(documentPath: string, requestedAnchor: string, extractedOnly: boolean, asJson: boolean): Promise<void> {
  requireCorpusRelativePath(documentPath);
  const { anchorTextOfJoin, fullTextStructureOf } = await import('../../lib/content/extraction/FullText');
  const joined = await fullTextStructureOf(documentPath, { withoutDescriptions: extractedOnly });
  if (joined === null) {
    console.error(`No extraction for ${documentPath}.`);
    console.error('  Run `vkb sync` first — this command reads the extractions, not the source documents.');
    process.exit(1);
  }
  const slice = anchorTextOfJoin(joined, requestedAnchor);
  if (!slice) {
    const available = joined.units.flatMap((unit) => (unit.anchor === null ? [] : [unit.anchor]));
    // The anchors that do exist are named, since a wrong anchor is usually one word from the right one.
    if (asJson) {
      console.log(JSON.stringify({
        schemaVersion: 1, documentPath, anchor: requestedAnchor, found: false, availableAnchors: available 
      }, null, 1));
      // Non-zero under `--json` too, so `|| handle-failure` still sees the failure.
      process.exit(1);
    }
    console.error(`${documentPath} has no anchor "${requestedAnchor}".`);
    console.error(
      available.length
        ? `  It offers ${available.length}: ${available.slice(0, AVAILABLE_ANCHORS_SHOWN).join(', ')}${available.length > AVAILABLE_ANCHORS_SHOWN ? ', …' : ''}.`
        : `  It offers none at all — a Word document, an e-mail and an image carry no page boundaries to cite.${
          isImageDocument(documentPath) ? `\n  An image is one unit: read its whole extraction, or sweep it with \`vkb context "<regex>" --path "${documentPath}"\`.` : ''
        }`,
    );
    process.exit(1);
  }
  if (asJson) {
    console.log(JSON.stringify({
      schemaVersion: 1, documentPath, anchor: slice.anchor, found: true, text: slice.text 
    }, null, 1));
    return;
  }
  console.log(`■ ${documentPath}, ${slice.anchor}  [${categoryOf(documentPath)}]`);
  console.log(slice.text || '(this anchor has no text — the page carries only images; render it to see it)');
}

// A 300-page PDF would otherwise print its whole anchor universe as an error message.
const AVAILABLE_ANCHORS_SHOWN = 12;

export async function contextCommand(commandArguments: ArgumentParser): Promise<void> {
  const {
    flag, option, positionals, rejectUnknownOptions, shortFlag 
  } = commandArguments;
  requireConfig();
  // Before any option is read: the value after an unknown `--flag` would otherwise join the pattern.
  rejectUnknownOptions(CONTEXT_OPTION_NAMES, CONTEXT_USAGE, CONTEXT_SHORT_FLAGS);
  // Dropped before the `--` separator only, so `vkb context -- "-i"` sweeps for the literal pattern.
  const patternArguments = positionals(['-i']);
  // Handled before the pattern is validated: the anchor form takes a document path, not a pattern.
  const requestedAnchor = option('anchor');
  if (requestedAnchor !== undefined) {
    const scopeOptionsGiven = ['path', 'category'].filter((name) => option(name) !== undefined);
    if (scopeOptionsGiven.length) {
      const verb = scopeOptionsGiven.length > 1 ? 'scope' : 'scopes';
      console.error(`--${scopeOptionsGiven.join(' and --')} ${verb} a corpus sweep; --anchor already names one document.`);
      console.error(`  Usage: ${CONTEXT_ANCHOR_USAGE}`);
      process.exit(1);
    }
    // Against the `-i`-filtered list, so `-i` does not take the path's slot.
    if (patternArguments.length > 1) {
      console.error(`Unexpected extra argument(s): ${patternArguments.slice(1).map((argument) => `"${argument}"`).join(', ')}.`);
      console.error('  An argument containing spaces has to be quoted.');
      console.error(`  Usage: ${CONTEXT_ANCHOR_USAGE}`);
      process.exit(1);
    }
    const documentPath = patternArguments[0];
    if (!documentPath) {
      console.error(`Usage: ${CONTEXT_ANCHOR_USAGE}`);
      console.error('  Prints one anchor\'s text, so verifying a single claim costs a slice rather than a whole document.');
      process.exit(1);
    }
    await printOneAnchor(documentPath, requestedAnchor, flag('extracted-only'), flag('json'));
    return;
  }
  const pattern = patternArguments.length ? patternArguments.join(' ') : undefined;
  if (!pattern) {
    console.error(`Usage: ${CONTEXT_USAGE}`);
    console.error('  Exact and regex occurrences with their slide/page anchor. For ranked, tokenized results use `vkb search`.');
    process.exit(1);
  }
  const ignoreCase = flag('ignore-case') || shortFlag('i');
  // A scope reaching outside the working copy is refused rather than turned into a prefix.
  const scopePath = option('path');
  if (scopePath !== undefined) requireCorpusRelativePath(scopePath);
  const scopeCategory = option('category');
  const extractionScope = walkedExtractionScopeOf(await loadManifest());
  const options: ContextSearchOptions = {
    windowCharacters:           requireWholeNumberOption(commandArguments, 'window', CONTEXT_SEARCH_DEFAULTS.windowCharacters),
    maximumHits:                requireWholeNumberOption(commandArguments, 'max-hits', CONTEXT_SEARCH_DEFAULTS.maximumHits),
    maximumHitsPerDocument:     requireWholeNumberOption(commandArguments, 'per-file', CONTEXT_SEARCH_DEFAULTS.maximumHitsPerDocument),
    ignoreCase,
    // No picture description anywhere, so a claim resting on a picture is checked against the crop instead.
    extractedOnly:              flag('extracted-only'),
    ...(scopePath === undefined ? {} : { documentPathPrefix: scopePath }),
    ...(scopeCategory === undefined ? {} : { category: scopeCategory }),
    // A held deletion's folder outlives its document until the review checkpoint; the sweep leaves it out.
    excludedDocumentPaths:      extractionScope.deletedDocuments,
    documentPathOfWalkedFolder: (walkedDocumentPath) => documentPathOfWalkedFolder(extractionScope, walkedDocumentPath),
  };
  const asJson = flag('json');

  if (!existsSync(EXTRACTION_ROOT)) {
    console.error(`No extracted texts yet (looked in ${toPosixPath(relative(WORK_ROOT, EXTRACTION_ROOT))}/).`);
    console.error('  Run `vkb sync` first — this command reads the extractions, not the source documents.');
    process.exit(1);
  }

  const result = await searchExtractedCorpus(EXTRACTION_ROOT, requireUsablePattern(pattern, ignoreCase), options);

  // A given scope naming nothing never looked, so it must not answer "no occurrences". Gated on a scope
  // having been given: an unscoped sweep of an empty corpus still emits its JSON document at exit 0.
  const scopeDescriptions = [
    ...(scopePath === undefined ? [] : [`--path "${scopePath}"`]),
    ...(scopeCategory === undefined ? [] : [`--category ${scopeCategory}`]),
  ];
  if (scopeDescriptions.length && result.documentsInScope === 0) {
    console.error(`No document matches ${scopeDescriptions.join(' and ')} — nothing was swept.`);
    console.error('  --path takes a corpus-relative document or folder path, exactly as `vkb new` and `vkb search` print it.');
    console.error('  It scopes over the *extracted* texts, so a document that has no extraction yet is not in any scope.');
    console.error('  Version archives are excluded unless --path names one outright, and are listed by neither `vkb new` nor');
    console.error('  `vkb doc` — find them as <name>.v<N>.txt beside the extraction, or ask `vkb diff` what changed instead.');
    console.error('  `vkb status` lists the categories; `vkb new --json --all` lists every document path and its extraction.');
    process.exit(1);
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          schemaVersion:            1,
          pattern,
          ignoreCase,
          window:                   options.windowCharacters,
          maxHits:                  options.maximumHits,
          perFile:                  options.maximumHitsPerDocument,
          // A folder scope is a path prefix of the hits, so join on `startsWith`, never on equality.
          scopePath:                scopePath ?? null,
          resolvedScopePath:        result.resolvedScopePath,
          scopeCategory:            scopeCategory ?? null,
          hitCount:                 result.hits.length,
          extractionsScanned:       result.extractionsScanned,
          documentsInScope:         result.documentsInScope,
          documentsWithHits:        result.documentsWithHits,
          stoppedAtMaxHits:         result.stoppedAtMaximumHits,
          documentsCappedByPerFile: result.documentsCappedByPerDocumentLimit,
          hits:                     result.hits,
        },
        null,
        1,
      ),
    );
    return;
  }

  // The corpus's own spelling, so the footer and the hit paths above it agree.
  const scopeSuffix = [
    ...(scopePath === undefined ? [] : [`under ${result.resolvedScopePath ?? scopePath}`]),
    ...(scopeCategory === undefined ? [] : [`in category ${scopeCategory}`]),
  ].join(' ');
  const scopeNote = scopeSuffix ? ` ${scopeSuffix}` : '';

  if (!result.hits.length) {
    console.log(`No occurrences of /${pattern}/${ignoreCase ? 'i' : ''} in ${result.extractionsScanned} extracted text(s)${scopeNote}.`);
    console.log(`  This is a literal scan — for ranked results over cards and texts: \`vkb search "${pattern}"\`.`);
    return;
  }
  for (const hit of result.hits) {
    console.log(`\n■ ${hit.documentPath}${hit.anchor ? `, ${hit.anchor}` : ''}  [${hit.category}]${hit.reading ? '  ⟨authored reading⟩' : ''}`);
    console.log(`  ${hit.precededByMoreText ? '…' : ''}${hit.snippet}${hit.followedByMoreText ? '…' : ''}`);
    // Per hit: a snippet is pasted out of the sweep, so the warning travels with it.
    if (hit.reading)
      console.log('    ⟨this text was written by a reader looking at the image, not extracted from it — verify against the picture, not against this⟩');
    if (hit.crossesAnchorBoundary) console.log('    ⟨the match continues past this anchor; the snippet stops at the boundary⟩');
  }
  console.log(`\n${result.hits.length} hit(s) in ${result.documentsWithHits} document(s), ${result.extractionsScanned} scanned${scopeNote}.`);
  // A cap that does not announce itself reads as an exhaustive answer.
  if (result.stoppedAtMaximumHits) console.log(`  Stopped at --max-hits ${options.maximumHits}; there are more.`);
  if (result.documentsCappedByPerDocumentLimit.length)
    console.log(
      `  ${result.documentsCappedByPerDocumentLimit.length} document(s) had more than --per-file ` +
        `${options.maximumHitsPerDocument} occurrence(s): ${result.documentsCappedByPerDocumentLimit.join(', ')}.`,
    );
}
