/**
 * The import direction as a mechanical check: (1) layers are ordered, (2) a feature does not import
 * a sibling feature except a `util/` leaf, (3) a layer's flat level imports none of its own features,
 * (4) nothing under `lib/` imports `cli/`, (5) nothing that ships imports the test harness; and
 * `lib/utils/` is pinned by exact contents.
 *
 * The allowlist pins today's edges by folder pair and is exact in both directions: a new edge fails,
 * and so does an entry whose edge is gone. Every rule first asserts its scan found something, since
 * a walk of the wrong directory finds no offences and passes.
 */
import { readFileSync }           from 'fs';
import { join, relative, sep }    from 'path';
import { describe, expect, test } from 'bun:test';
import { LIB_ROOT, TOOL_ROOT }    from './platform/ToolRoot';
import {
  COMPUTED_SPECIFIER_EXPLANATION,
  computedReferenceComplaint,
  moduleReferencesOf,
  moduleReferencesUnder
}                                    from './tooling/dev/ModuleReferences';
import { typeScriptSourceFilesUnder } from './tooling/dev/TypeScriptSourceFiles';

/**
 * The layer stack, lowest first; a layer may import only what is below it. Stated rather than
 * derived because it is a design decision (the root `CLAUDE.md`, not a `lib/CLAUDE.md`, states it).
 */
const LAYER_ORDER = [
  'constants',
  'utils',
  'platform',
  'corpus',
  'content',
  'knowledge',
  'publish',
  'ui',
  'pipeline',
  'tooling',
] as const;

/** The only sideways permission: a feature's `util/` leaf. */
const SHARED_LEAF_FOLDER_NAMES = new Set(['util', 'utils']);

/** A file directly under `lib/` has no layer; one directly under a layer has no feature. */
interface ModuleLocation {
  layer:   string | null;
  feature: string | null;
}

function locationOf(libraryRelativePath: string): ModuleLocation {
  const segments = libraryRelativePath.split(sep).slice(0, -1);
  return { layer: segments[0] ?? null, feature: segments[1] ?? null };
}

function folderNameOf(location: ModuleLocation): string {
  if (location.layer === null) return '(lib)';
  return location.feature === null ? `${location.layer}/(flat)` : `${location.layer}/${location.feature}`;
}

interface FolderEdge {
  from: ModuleLocation;
  to:   ModuleLocation;
  /** `lib/a/B.ts:12 -> lib/c/D` */
  site: string;
}

/**
 * Resolved lexically, not through the module resolver, which would silently answer null for a
 * specifier naming a deleted file. Null when the path leaves `lib/`.
 */
function libraryPathOfSpecifier(importingFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null; // a package, not a file of this repository
  const resolved = join(LIB_ROOT, importingFile, '..', specifier);
  const libraryRelative = relative(LIB_ROOT, resolved);
  return libraryRelative.startsWith('..') ? null : libraryRelative;
}

const ALL_REFERENCES = moduleReferencesUnder(LIB_ROOT);

const FOLDER_EDGES: FolderEdge[] = ALL_REFERENCES.literal.flatMap((reference) => {
  const target = libraryPathOfSpecifier(reference.file, reference.specifier);
  if (target === null) return [];
  const from = locationOf(reference.file);
  const to = locationOf(target);
  if (folderNameOf(from) === folderNameOf(to) && from.layer === to.layer) return [];
  return [{ from, to, site: `lib/${reference.file}:${reference.line} -> lib/${target}` }];
});

/**
 * `constants/` imports nothing, `lib/Config.ts` is reachable by design, and `tooling/dev/` is the
 * test harness, whose exemption rule 5 pays for.
 */
function isUniversallyReachable(to: ModuleLocation): boolean {
  if (to.layer === null || to.layer === 'constants') return true;
  return to.layer === 'tooling' && to.feature === 'dev';
}

function rankOfLayer(layer: string): number {
  const rank = LAYER_ORDER.indexOf(layer as (typeof LAYER_ORDER)[number]);
  // An unplaced new top-level folder must fail, not score as the bottom and import everything.
  expect(rank, `lib/${layer}/ is not placed in LAYER_ORDER`).toBeGreaterThanOrEqual(0);
  return rank;
}

/** An edge crossing layers is judged only by the layer rule; "feature" means nothing across layers. */
function ruleBrokenBy(edge: FolderEdge): 'layer-inversion' | 'sibling-feature' | 'flat-imports-feature' | null {
  if (isUniversallyReachable(edge.to)) return null;
  if (edge.from.layer === null) return null; // `lib/Config.ts` and the cross-cutting suites
  if (edge.to.layer === null) return null;
  if (edge.from.layer !== edge.to.layer) {
    return rankOfLayer(edge.from.layer) < rankOfLayer(edge.to.layer) ? 'layer-inversion' : null;
  }
  if (edge.to.feature === null) return null; // a feature reaching its own layer's flat level: upward
  if (edge.from.feature === edge.to.feature) return null;
  if (SHARED_LEAF_FOLDER_NAMES.has(edge.to.feature)) return null;
  return edge.from.feature === null ? 'flat-imports-feature' : 'sibling-feature';
}

/**
 * The edges that exist today, each with why. Adding one is a decision; the usual answer to "two
 * features need this" is a promotion, not an entry.
 */
const ALLOWED_FOLDER_EDGES: Record<string, string> = {
  // --- layer inversions -----------------------------------------------------------------------
  'corpus/label -> knowledge/card':
    'INVERSION, scoped as separate work. `label/LabelEnforcement.ts` and `label/server/LabelRoutes.ts` '
    + 'read `card.sources` — which documents a card '
    + 'rests on — and never what a card says; lib/corpus/CLAUDE.md states that as the tighter rule, '
    + 'and `server/LabelRoutes.ts` reaches `collectCards()` for the same kind of answer.',
  'corpus/label -> content/extraction':
    'INVERSION, scoped as separate work: `server/LabelRoutes.ts` asks `imageReadingFactsOf` and '
    + '`isImageDocument`, both facts about which file rather than about what it says.',
  'content/extraction -> knowledge/card':
    'INVERSION, spec only: `ImageReading.extraction.spec.ts` builds a card fixture. '
    + 'lib/content/CLAUDE.md names it, and production code in that folder imports nothing of the kind.',
  'content/extraction -> pipeline/(flat)':
    'INVERSION, spec only: `ExtractionMeta.spec.ts` imports `extractedPathsInOutput` from the module '
    + 'that runs the extraction stage. Also named in lib/content/CLAUDE.md.',

  // --- sibling features, within one layer -----------------------------------------------------
  'content/extraction -> content/language':
    'The language feature is what extraction measures text with: `Text.ts` tokenizes through '
    + '`Tokenize.ts` with the corpus language\'s stopwords, and `ExtractionMeta.ts` detects a document\'s '
    + 'language against the packs in `Language.ts`. Nothing in `language/` imports extraction back.',
  'knowledge/lint -> knowledge/card':
    '`Lint.ts` is the card check: it reads a card and compares what it cites against the anchors its '
    + 'sources have. The check is the feature; the card is what it checks.',
  'knowledge/search -> knowledge/card':
    '`buildIndex` indexes the cards alongside the extractions — a card is half the corpus collection, '
    + 'so the index cannot be built without reading one.',
  'knowledge/glossary -> knowledge/card': 'Spec only: `Acronyms.batch.spec.ts` builds a card fixture.',
  'publish/copilot -> publish/catalog':
    'A pack is built out of the catalog, which is also the export boundary — one implementation, '
    + 'because two would be two answers to what may leave a corpus.',
};

function complaintsFor(rule: ReturnType<typeof ruleBrokenBy>): string[] {
  const complaints: string[] = [];
  for (const edge of FOLDER_EDGES) {
    if (ruleBrokenBy(edge) !== rule) continue;
    const pair = `${folderNameOf(edge.from)} -> ${folderNameOf(edge.to)}`;
    if (pair in ALLOWED_FOLDER_EDGES) continue;
    complaints.push(`${pair}   (${edge.site})`);
  }
  return [...new Set(complaints)].sort();
}

function livePairs(): Set<string> {
  const live = new Set<string>();
  for (const edge of FOLDER_EDGES) {
    if (ruleBrokenBy(edge) === null) continue;
    live.add(`${folderNameOf(edge.from)} -> ${folderNameOf(edge.to)}`);
  }
  return live;
}

describe('the scan itself', () => {
  /** Floors well under today's counts, meant only to fail a walk of the wrong directory. */
  test('it opened the library and found imports in it', () => {
    const filesWithImports = new Set(ALL_REFERENCES.literal.map((reference) => reference.file));
    expect(filesWithImports.size, 'files under lib/ that import something').toBeGreaterThan(60);
    expect(FOLDER_EDGES.length, 'imports crossing a folder boundary').toBeGreaterThan(150);
  });

  test('it can see the edges it is about, in every category', () => {
    // Without this the rules could pass by finding nothing; both categories have allowlisted members.
    const perRule = new Map<string, number>();
    for (const edge of FOLDER_EDGES) {
      const rule = ruleBrokenBy(edge);
      if (rule !== null) perRule.set(rule, (perRule.get(rule) ?? 0) + 1);
    }
    expect(perRule.get('layer-inversion'), 'layer inversions seen').toBeGreaterThan(0);
    expect(perRule.get('sibling-feature'), 'sibling-feature edges seen').toBeGreaterThan(0);
  });

  /**
   * Rule 3 has no members, so the classifier is handed one constructed edge of each shape instead of
   * counting offences.
   */
  test('rule 3 has no members left, so the classifier is checked directly instead', () => {
    const flatLevelOfALayer: ModuleLocation = { layer: 'corpus', feature: null };
    const aFeatureOfThatLayer: ModuleLocation = { layer: 'corpus', feature: 'label' };
    const site = 'a constructed edge, not one found in the tree';

    expect(ruleBrokenBy({ from: flatLevelOfALayer, to: aFeatureOfThatLayer, site })).toBe('flat-imports-feature');
    expect(ruleBrokenBy({ from: aFeatureOfThatLayer, to: flatLevelOfALayer, site })).toBe(null);
    // A feature's `util/` leaf stays reachable from the flat level.
    expect(ruleBrokenBy({ from: flatLevelOfALayer, to: { layer: 'corpus', feature: 'util' }, site })).toBe(null);

    const flatImportingItsOwnFeature = FOLDER_EDGES.filter((edge) => ruleBrokenBy(edge) === 'flat-imports-feature');
    expect(flatImportingItsOwnFeature.map((edge) => edge.site)).toEqual([]);
  });

  test('it reaches every layer of the stack', () => {
    // A walk that stopped at the first subfolder would satisfy the counts above.
    const layersSeen = new Set(FOLDER_EDGES.map((edge) => edge.from.layer));
    for (const layer of LAYER_ORDER) {
      if (layer === 'constants' || layer === 'utils') continue; // these import nothing, by rule
      expect(layersSeen.has(layer), `lib/${layer}/ was scanned`).toBe(true);
    }
  });

  test('no module reference under lib/ is computed', () => {
    // An unreadable specifier might be the forbidden edge, and there is no way to tell.
    const complaints = ALL_REFERENCES.computed
      .map((reference) => computedReferenceComplaint({ ...reference, file: `lib/${reference.file}` }));
    expect(complaints, COMPUTED_SPECIFIER_EXPLANATION).toEqual([]);
  });
});

describe('the import direction', () => {
  test('rule 1: a layer imports only layers below it', () => {
    expect(complaintsFor('layer-inversion')).toEqual([]);
  });

  test('rule 2: a feature imports no sibling feature except a util/ leaf', () => {
    expect(complaintsFor('sibling-feature')).toEqual([]);
  });

  test('rule 3: a layer\'s flat level imports none of its own features', () => {
    expect(complaintsFor('flat-imports-feature')).toEqual([]);
  });

  test('every allowlisted edge still exists', () => {
    const live = livePairs();
    const stale = Object.keys(ALLOWED_FOLDER_EDGES).filter((pair) => !live.has(pair)).sort();
    expect(stale, 'these edges are gone — delete the allowlist entries with them').toEqual([]);
  });

  test('every allowlist entry says why the edge exists', () => {
    const unexplained = Object.entries(ALLOWED_FOLDER_EDGES)
      .filter(([, reason]) => reason.trim().length < 40)
      .map(([pair]) => pair);
    expect(unexplained).toEqual([]);
  });
});

describe('the boundary with the command surface and the test harness', () => {
  /** Every `lib/` file's references, including the ones resolving outside `lib/`. */
  const referencesLeavingTheLibrary = ALL_REFERENCES.literal.filter(
    (reference) => reference.specifier.startsWith('.') && libraryPathOfSpecifier(reference.file, reference.specifier) === null,
  );

  test('rule 4: nothing under lib/ imports cli/, except the completion spec', () => {
    // The completion spec reads `COMMAND_TABLE` rather than scraping source; a module doing so would invert the layering.
    const reachesTheCommandSurface = referencesLeavingTheLibrary
      .filter((reference) => reference.specifier.includes('cli/'))
      .map((reference) => `lib/${reference.file}:${reference.line} imports ${reference.specifier}`);
    expect(reachesTheCommandSurface.length, 'the scan found the known cli/ imports').toBeGreaterThan(0);
    expect(reachesTheCommandSurface.filter((site) => !site.startsWith('lib/tooling/Completion.spec.ts:'))).toEqual([]);
  });

  /**
   * `eslint.config.js` lets `lib/tooling/dev/` import the `typescript` devDependency, which is not
   * installed for users, so no shipped module may reach it.
   */
  test('rule 5: nothing that ships imports the test harness', () => {
    const harnessImports: string[] = [];
    for (const reference of ALL_REFERENCES.literal) {
      if (/\.spec\.tsx?$/.test(reference.file)) continue;
      const target = libraryPathOfSpecifier(reference.file, reference.specifier);
      if (target === null || locationOf(target).layer !== 'tooling' || locationOf(target).feature !== 'dev') continue;
      if (locationOf(reference.file).layer === 'tooling' && locationOf(reference.file).feature === 'dev') continue;
      harnessImports.push(`lib/${reference.file}:${reference.line} imports lib/${target}`);
    }
    expect(harnessImports).toEqual([]);

    // The command surface ships too.
    const commandReferences = moduleReferencesUnder(join(TOOL_ROOT, 'cli'));
    expect(commandReferences.literal.length, 'the cli/ scan found imports').toBeGreaterThan(40);
    expect(commandReferences.computed.map(computedReferenceComplaint), COMPUTED_SPECIFIER_EXPLANATION).toEqual([]);
    const fromTheCommandSurface = commandReferences.literal
      .filter((reference) => !/\.spec\.tsx?$/.test(reference.file) && reference.specifier.includes('tooling/dev/'))
      .map((reference) => `cli/${reference.file}:${reference.line} imports ${reference.specifier}`);
    expect(fromTheCommandSurface).toEqual([]);
  });
});

/**
 * Pinned by exact contents so a promotion into the leaf is a deliberate edit, each module with its
 * spec. The pin moved here from `lib/knowledge/CardGraphStratification.spec.ts` when the graph went.
 */
describe('the global leaf lib/utils/', () => {
  const GLOBAL_LEAF_DIRECTORY = join(LIB_ROOT, 'utils');

  test('it holds exactly the modules that were promoted into it, each with its spec', () => {
    const contents = typeScriptSourceFilesUnder(GLOBAL_LEAF_DIRECTORY)
      .map((filePath) => relative(GLOBAL_LEAF_DIRECTORY, filePath))
      .sort();
    expect(contents).toEqual([
      'TemplateUtil.spec.ts',
      'TemplateUtil.ts',
    ]);
  });

  test('every module in it imports nothing but lib/constants/', () => {
    const modules = typeScriptSourceFilesUnder(GLOBAL_LEAF_DIRECTORY).filter((filePath) => !filePath.includes('.spec.'));
    // Prove the scan found the modules before concluding anything from their lack of imports.
    const scanned = modules.map((filePath) => relative(GLOBAL_LEAF_DIRECTORY, filePath)).sort();
    expect(scanned).toEqual(['TemplateUtil.ts']);

    const offenders: string[] = [];
    for (const filePath of modules) {
      const moduleName = relative(GLOBAL_LEAF_DIRECTORY, filePath);
      const references = moduleReferencesOf(readFileSync(filePath, 'utf8'), moduleName);
      // A computed `import()` counts as an import.
      offenders.push(...references.computed.map(computedReferenceComplaint));
      offenders.push(
        ...references.literal
          .filter((entry) => !entry.specifier.startsWith('../constants/'))
          .map((entry) => `${moduleName}:${entry.line} imports ${entry.specifier}`),
      );
    }
    expect(offenders, COMPUTED_SPECIFIER_EXPLANATION).toEqual([]);
  });
});
