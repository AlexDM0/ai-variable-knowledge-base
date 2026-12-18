/**
 * The twins are pinned at compile time: each constant below is typed `AgreesExactly<Twin, Original>`
 * and assigned `true`, so `bun run typecheck` fails when a pair drifts. `bun test` checks no types.
 */
import { describe, expect, test }                         from 'bun:test';
import type { EmbeddingModelId }                          from '../content/Embedding';
import type { ExtractionCoverageGap, LayoutRiskPriority } from '../content/extraction/ExtractionMeta';
import type { ImageReadingState }                         from '../content/extraction/ImageReading';
import type { LanguageCode }                              from '../content/language/Language';
import type { Event }                                     from '../corpus/Changelog';
import type { ManifestRecord }                            from '../corpus/Manifest';
import type {
  LabelMode,
  LabelResolutionRoute,
  ReliabilityMode,
  ResolvedReliability,
  SourceLabel,
  SourceLabels
} from '../corpus/SourceLabels';
import type { AcronymEntry } from '../knowledge/glossary/Acronyms';
import type {
  CoverageCandidate,
  CoverageReport,
  CoverageSection,
  CoverageSectionVersion
} from '../knowledge/search/Coverage';
import type {
  HybridFallback,
  HybridHit,
  HybridSearchResults,
  Ranker
} from '../knowledge/search/Hybrid';
import {
  OperationRefusal,
  parseAddSourceRequest,
  parseCoverageRequest,
  parseDocumentFactsRequest,
  parseEmbedInstallRequest,
  parseEmptyRequest,
  parseLintRequest,
  parseOpenDocumentRequest,
  parseOrgchartLookupRequest,
  parseRemoveSourceRequest,
  parseRenderRequest,
  parseSearchRequest,
  parseSetConfigRequest,
  parseSyncRequest,
  type CoverageCandidateRow,
  type CoverageResponse,
  type CoverageSectionRow,
  type CoverageSectionVersionRow,
  type DenseFallbackReason,
  type DocumentManifestRecord,
  type EmbeddingModelName,
  type ExtractionCoverageGapFacts,
  type GlossaryEntry,
  type HistoryEvent,
  type HistoryEventType,
  type LabelCommitStageReport,
  type LanguageCodeName,
  type LayoutRiskPriorityName,
  type OperationProgress,
  type ResolutionRoute,
  type ResolvedReliabilityFacts,
  type SearchHit,
  type SearchRanker,
  type SearchResults,
  type WireImageReadingState,
  type WireLabelMode,
  type WireReliabilityMode,
  type WireSourceLabel,
  type WireSourceLabels,
} from './Contracts';

/** Tuples so a union is compared whole, not member by member. */
type BothWaysAssignable<Left, Right> = [Left] extends [Right] ? ([Right] extends [Left] ? true : false) : false;

/**
 * Also compares keys: an optional property may be absent on either side, so a renamed optional field
 * stays assignable both ways. Only the top-level keys are compared, so nested twins are pinned separately.
 */
type AgreesExactly<Left, Right> = BothWaysAssignable<Left, Right> extends true ? BothWaysAssignable<keyof Left, keyof Right> : false;

function expectRefusal(parse: () => unknown, expectedFragment: string): void {
  let caught: unknown = null;
  try {
    parse();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OperationRefusal);
  const refusal = caught as OperationRefusal;
  expect(refusal.status).toBe(400);
  expect(refusal.message).toContain(expectedFragment);
}

describe('OperationRefusal', () => {
  test('is an Error carrying the status the server answers with and a message safe to show', () => {
    const refusal = new OperationRefusal(409, 'A sync is already running.');
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal.status).toBe(409);
    expect(refusal.message).toBe('A sync is already running.');
    expect(refusal.name).toBe('OperationRefusal');
  });
});

describe('the query-string parsers', () => {
  test('search takes a query, repeated phrasings, a count and a category', () => {
    const parameters = new URLSearchParams([['q', '  jaarplan VWO '], ['also', 'Example Agency'], ['also', 'EXA'], ['top', '5'], ['category', 'strategie']]);
    expect(parseSearchRequest(parameters)).toEqual({
      query: 'jaarplan VWO', also: ['Example Agency', 'EXA'], top: 5, category: 'strategie'
    });
    expect(parseSearchRequest(new URLSearchParams({ q: 'begroting' }))).toEqual({
      query: 'begroting', also: [], top: null, category: null
    });
  });

  test('search refuses what `vkb search` refuses, and what it does not know', () => {
    expectRefusal(() => parseSearchRequest(new URLSearchParams({ q: '   ' })), 'needs search terms');
    expectRefusal(() => parseSearchRequest(new URLSearchParams([['q', 'VWO'], ['also', ' ']])), 'also takes search terms');
    for (const badTop of ['0', 'abc', '2.5', '-3']) {
      expectRefusal(() => parseSearchRequest(new URLSearchParams({ q: 'VWO', top: badTop })), 'top takes a whole number');
    }
    expectRefusal(() => parseSearchRequest(new URLSearchParams([['q', 'VWO'], ['top', '3'], ['top', '4']])), 'takes "top" once');
    expectRefusal(() => parseSearchRequest(new URLSearchParams({ q: 'VWO', hybrid: '1' })), 'does not take "hybrid"');
  });

  test('a document path is NFC-normalised, so it is spelled as the manifest keys it', () => {
    const decomposed = 'Strategie/Café VWO.pptx';
    expect(parseDocumentFactsRequest(new URLSearchParams({ path: decomposed }))).toEqual({ path: 'Strategie/Café VWO.pptx' });
    expectRefusal(() => parseDocumentFactsRequest(new URLSearchParams()), 'needs "path"');
    expectRefusal(() => parseDocumentFactsRequest(new URLSearchParams({ path: 'a.pdf', card: 'x' })), 'does not take "card"');
  });

  test('lint is corpus-wide without a subfolder and scoped with one', () => {
    expect(parseLintRequest(new URLSearchParams())).toEqual({ subfolder: null });
    expect(parseLintRequest(new URLSearchParams({ subfolder: 'Strategie' }))).toEqual({ subfolder: 'Strategie' });
    expect(parseLintRequest(new URLSearchParams({ subfolder: 'Strategie/Sub' }))).toEqual({ subfolder: 'Strategie/Sub' });
    expectRefusal(() => parseLintRequest(new URLSearchParams({ subfolder: '' })), 'non-empty value');
  });

  test('lint refuses a subfolder that could climb out of the cards directory', () => {
    for (const escapingSubfolder of [
      '/etc/passwd',
      '\\Windows\\System32',
      'C:\\Users\\alex.example',
      'C:/Users/alex.example',
      '..',
      '../secrets',
      'Strategie/..',
      'Strategie/../../secrets',
      'Strategie\\..\\secrets',
    ]) {
      expectRefusal(() => parseLintRequest(new URLSearchParams({ subfolder: escapingSubfolder })), 'path inside the cards directory');
    }
  });

  test('removing a source reads purge bare, as true or as false, and nothing else', () => {
    expect(parseRemoveSourceRequest(new URLSearchParams({ mount: 'Strategie' }))).toEqual({ mount: 'Strategie', purge: false });
    expect(parseRemoveSourceRequest(new URLSearchParams('mount=Strategie&purge'))).toEqual({ mount: 'Strategie', purge: true });
    expect(parseRemoveSourceRequest(new URLSearchParams({ mount: 'Strategie', purge: 'true' }))).toEqual({ mount: 'Strategie', purge: true });
    expect(parseRemoveSourceRequest(new URLSearchParams({ mount: 'Strategie', purge: 'false' }))).toEqual({ mount: 'Strategie', purge: false });
    expectRefusal(() => parseRemoveSourceRequest(new URLSearchParams({ mount: 'Strategie', purge: 'yes' })), 'takes "purge" bare');
  });

  test('removing a source names its mount as a parameter, and the copy root is the empty one', () => {
    // No path segment can be empty, which is why the mount is a query parameter.
    expect(parseRemoveSourceRequest(new URLSearchParams('mount='))).toEqual({ mount: '', purge: false });
    expect(parseRemoveSourceRequest(new URLSearchParams({ mount: 'Café VWO' }))).toEqual({ mount: 'Café VWO', purge: false });
    expectRefusal(() => parseRemoveSourceRequest(new URLSearchParams()), 'needs "mount"');
    expectRefusal(() => parseRemoveSourceRequest(new URLSearchParams('mount=a&mount=b')), 'takes "mount" once');
    expectRefusal(() => parseRemoveSourceRequest(new URLSearchParams({ mount: 'Strategie', force: 'true' })), 'does not take "force"');
  });

  test('a person lookup needs a mount and a query', () => {
    expect(parseOrgchartLookupRequest('organogram', new URLSearchParams({ q: ' Alex Example ' }))).toEqual({ mount: 'organogram', query: 'Alex Example' });
    expectRefusal(() => parseOrgchartLookupRequest('organogram', new URLSearchParams({ q: '' })), 'non-empty value');
    expectRefusal(() => parseOrgchartLookupRequest(' ', new URLSearchParams({ q: 'Alex Example' })), 'needs the mount');
  });
});

describe('the body parsers', () => {
  test('every body must be a JSON object', () => {
    for (const notAnObject of [null, [], 'path', 3]) {
      expectRefusal(() => parseOpenDocumentRequest(notAnObject), 'takes a JSON object');
    }
  });

  test('a body with no keys to take takes exactly none', () => {
    expect(parseEmptyRequest({}, 'POST /api/operations/index')).toEqual({});
    expectRefusal(() => parseEmptyRequest({ force: true }, 'POST /api/worklist/checkpoint'), 'no keys at all');
  });

  test('opening a document takes its path, NFC-normalised', () => {
    expect(parseOpenDocumentRequest({ path: 'Strategie/Café VWO.pptx' })).toEqual({ path: 'Strategie/Café VWO.pptx' });
    expectRefusal(() => parseOpenDocumentRequest({}), 'needs "path"');
    expectRefusal(() => parseOpenDocumentRequest({ path: 'a.pdf', application: 'Preview' }), 'does not take "application"');
  });

  test('coverage defaults what the command defaults, and takes counts only as whole JSON numbers', () => {
    expect(parseCoverageRequest({ text: '# Jaarplan VWO\nVereniging Wonen en Omgeving' })).toEqual({
      text:       '# Jaarplan VWO\nVereniging Wonen en Omgeving',
      perSection: null,
      depth:      null,
      category:   null,
      notNear:    false,
      hybrid:     false,
    });
    expect(parseCoverageRequest({
      text: 'draft', perSection: 3, depth: 10, category: 'strategie', notNear: true, hybrid: true
    })).toEqual({
      text: 'draft', perSection: 3, depth: 10, category: 'strategie', notNear: true, hybrid: true
    });
    expectRefusal(() => parseCoverageRequest({ text: '  ' }), 'needs "text"');
    expectRefusal(() => parseCoverageRequest({ text: 'draft', perSection: '3' }), 'whole number of 1 or more');
    expectRefusal(() => parseCoverageRequest({ text: 'draft', depth: 0 }), 'whole number of 1 or more');
    expectRefusal(() => parseCoverageRequest({ text: 'draft', hybrid: 'yes' }), 'as true or false');
    expectRefusal(() => parseCoverageRequest({ text: 'draft', file: 'draft.md' }), 'does not take "file"');
  });

  test('coverage refuses notNear without a category, in the command\'s words', () => {
    expectRefusal(() => parseCoverageRequest({ text: 'draft', notNear: true }), 'unscoped it names most of the corpus on any draft');
  });

  test('adding a source takes either kind, and an org chart only with a mount of its own', () => {
    expect(parseAddSourceRequest({ kind: 'folder', path: '/example/VWO', mount: null })).toEqual({ kind: 'folder', path: '/example/VWO', mount: null });
    expect(parseAddSourceRequest({ kind: 'folder', path: '/example/VWO' })).toEqual({ kind: 'folder', path: '/example/VWO', mount: null });
    expect(parseAddSourceRequest({ kind: 'orgchart', path: '/example/exa.json', mount: 'organogram' }))
      .toEqual({ kind: 'orgchart', path: '/example/exa.json', mount: 'organogram' });
    expectRefusal(() => parseAddSourceRequest({ kind: 'orgchart', path: '/example/exa.json' }), 'needs a mount of its own');
    expectRefusal(() => parseAddSourceRequest({ kind: 'orgchart', path: '/example/exa.json', mount: '' }), 'needs a mount of its own');
    expectRefusal(() => parseAddSourceRequest({ kind: 'confluence', path: 'EXA' }), 'one of "folder", "orgchart"');
    expectRefusal(() => parseAddSourceRequest({ kind: 'folder', path: '' }), 'needs "path"');
    expectRefusal(() => parseAddSourceRequest({ kind: 'folder', path: '/example/VWO', mount: 7 }), 'as a string or null');
  });

  test('setting a config key takes a key and a value, and never source_root', () => {
    expect(parseSetConfigRequest({ key: 'corpus_name', value: 'VWO' })).toEqual({ key: 'corpus_name', value: 'VWO' });
    expectRefusal(() => parseSetConfigRequest({ key: 'source_root', value: '/example/VWO' }), 'Sources tab');
    expectRefusal(() => parseSetConfigRequest({ key: 'corpus_name' }), 'needs "value"');
  });

  test('a sync needs its mode and an explicit answer about deletions', () => {
    for (const mode of ['full', 'mirror-only', 'dry-run'] as const) {
      expect(parseSyncRequest({ mode, acceptDeletions: false })).toEqual({ mode, acceptDeletions: false });
    }
    expectRefusal(() => parseSyncRequest({ mode: 'full' }), 'needs "acceptDeletions"');
    expectRefusal(() => parseSyncRequest({ mode: 'fast', acceptDeletions: false }), 'one of "full", "mirror-only", "dry-run"');
    expectRefusal(() => parseSyncRequest({ mode: 'full', acceptDeletions: false, noCopy: true }), 'does not take "noCopy"');
  });

  test('rendering takes a path', () => {
    expect(parseRenderRequest({ path: 'Strategie/VWO Jaarplan 2026.pptx' })).toEqual({ path: 'Strategie/VWO Jaarplan 2026.pptx' });
    expectRefusal(() => parseRenderRequest({ path: 'a.pdf', page: 2 }), 'does not take "page"');
  });

  test('installing a model takes a model vkb knows, or none for the default', () => {
    expect(parseEmbedInstallRequest({})).toEqual({ model: null });
    expect(parseEmbedInstallRequest({ model: null })).toEqual({ model: null });
    expect(parseEmbedInstallRequest({ model: 'bge-m3' })).toEqual({ model: 'bge-m3' });
    expectRefusal(() => parseEmbedInstallRequest({ model: 'example-embedder' }), 'one of "qwen3-embedding-0.6b"');
  });
});

describe('the structural twins agree with the types they mirror', () => {
  test('in both directions — a compile-time pin, failed by `bun run typecheck` and not by this runtime', () => {
    const searchResultsAgree: AgreesExactly<SearchResults, HybridSearchResults> = true;
    const searchHitsAgree: AgreesExactly<SearchHit, HybridHit> = true;
    const fallbackReasonsAgree: AgreesExactly<DenseFallbackReason, HybridFallback> = true;
    const rankersAgree: AgreesExactly<SearchRanker, Ranker> = true;
    const embeddingModelsAgree: AgreesExactly<EmbeddingModelName, EmbeddingModelId> = true;
    const languageCodesAgree: AgreesExactly<LanguageCodeName, LanguageCode> = true;
    const coverageReportsAgree: AgreesExactly<CoverageResponse, CoverageReport> = true;
    const coverageSectionsAgree: AgreesExactly<CoverageSectionRow, CoverageSection> = true;
    const coverageSectionVersionsAgree: AgreesExactly<CoverageSectionVersionRow, CoverageSectionVersion> = true;
    const coverageCandidatesAgree: AgreesExactly<CoverageCandidateRow, CoverageCandidate> = true;
    const manifestRecordsAgree: AgreesExactly<DocumentManifestRecord, ManifestRecord> = true;
    const historyEventsAgree: AgreesExactly<HistoryEvent, Event> = true;
    const historyEventTypesAgree: AgreesExactly<HistoryEventType, Event['type']> = true;
    const resolvedReliabilitiesAgree: AgreesExactly<ResolvedReliabilityFacts, ResolvedReliability> = true;
    const resolutionRoutesAgree: AgreesExactly<ResolutionRoute, LabelResolutionRoute> = true;
    const layoutRiskPrioritiesAgree: AgreesExactly<LayoutRiskPriorityName, LayoutRiskPriority> = true;
    const coverageGapsAgree: AgreesExactly<ExtractionCoverageGapFacts, ExtractionCoverageGap> = true;
    const sourceLabelsAgree: AgreesExactly<WireSourceLabel, SourceLabel> = true;
    const labelModesAgree: AgreesExactly<WireLabelMode, LabelMode> = true;
    const reliabilityModesAgree: AgreesExactly<WireReliabilityMode, ReliabilityMode> = true;
    const labelFilesAgree: AgreesExactly<WireSourceLabels, SourceLabels> = true;
    const readingStatesAgree: AgreesExactly<WireImageReadingState, ImageReadingState> = true;
    const progressShapesAgree: AgreesExactly<OperationProgress, LabelCommitStageReport> = true;
    // The glossary row adds two computed flags and drops the match keys.
    const glossaryRowsAgree: AgreesExactly<Omit<GlossaryEntry, 'uncertain' | 'disputed'>, Omit<AcronymEntry, 'variants'>> = true;

    expect([
      searchResultsAgree,
      searchHitsAgree,
      fallbackReasonsAgree,
      rankersAgree,
      embeddingModelsAgree,
      languageCodesAgree,
      coverageReportsAgree,
      coverageSectionsAgree,
      coverageSectionVersionsAgree,
      coverageCandidatesAgree,
      manifestRecordsAgree,
      historyEventsAgree,
      historyEventTypesAgree,
      resolvedReliabilitiesAgree,
      resolutionRoutesAgree,
      layoutRiskPrioritiesAgree,
      coverageGapsAgree,
      sourceLabelsAgree,
      labelModesAgree,
      reliabilityModesAgree,
      labelFilesAgree,
      readingStatesAgree,
      progressShapesAgree,
      glossaryRowsAgree,
    ].every(Boolean)).toBe(true);
  });
});
