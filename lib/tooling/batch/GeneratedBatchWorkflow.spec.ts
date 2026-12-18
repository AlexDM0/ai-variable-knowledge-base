/**
 * The batch generator's emission: the emitted file parses, the batch survives becoming JavaScript
 * source, and a batch's identity moves with its content and never with the clock. What a generated
 * script does is pinned in `lib/ProcessBatchWorkflow.spec.ts`.
 */
import { readFileSync }           from 'fs';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { SKILL_ROOT }              from '../dev/CliProcess';
import {
  EMBEDDED_PACKET_LIMIT_BYTES,
  batchContentHash,
  batchDateStamp,
  batchIdFor,
  buildGeneratedBatchWorkflowScript,
  generatedPictureScriptByteSize,
  generatedScriptByteSize,
  groupDocumentsIntoScripts,
  groupItemsIntoScripts,
  groupPicturesIntoScripts,
  type BatchStage,
  type GeneratedBatch,
  type GeneratedBatchCorpusFacts,
  type GeneratedBatchDocument,
  type GeneratedBatchDocumentPacketParts,
  type GeneratedBatchPicture,
  type GeneratedBatchSharedText,
} from './GeneratedBatchWorkflow';

const scriptTemplate = readFileSync(join(SKILL_ROOT, 'process-batch.workflow.js'), 'utf8');

/**
 * Every character class that has broken an emitted script: a backtick, `${`, a backslash, a quote, a
 * lone brace and a line separator. Every part goes through the same escaping, so one field proves it.
 */
const HOSTILE_EXTRACTION = [
  '\n########## 6. THE EXTRACTION, IN FULL (/corpus/kb/_extracted/Finance/Report.pptx/text.txt) ##########',
  'Run `vkb card fill "kb/summaries/doc.json"` and never ${somethingElse}.',
  'A Windows path: C:\\Users\\Alex Example\\Report.pptx and a quote: "quoted".',
  'A line separator follows:\u2028and a paragraph separator:\u2029end.',
  '\n########## END OF EXTRACTION ##########',
].join('\n');

function partsWith(overrides: Partial<GeneratedBatchDocumentPacketParts> = {}): GeneratedBatchDocumentPacketParts {
  return {
    header:      'VKB CARD PACKET — everything needed to write this card.\nCard:        summaries/Finance/Report.json   (stub)',
    documentMap: 'Rendered pages: 2 under /corpus/kb/_extracted/Finance/Report.pptx/pages/page-<N>.png',
    writer:      {
      cardAsStored: '\n########## 1. THE CARD AS STORED — the shape to send back to `vkb card fill` ##########\n{\n "title": "Report"\n}',
      glossary:     '\n########## 3. GLOSSARY ##########\nAlready in the glossary and used here: none.',
      diff:         '',
      extraction:   HOSTILE_EXTRACTION,
    },
    ...overrides,
  };
}

function documentWith(overrides: Partial<GeneratedBatchDocument> = {}): GeneratedBatchDocument {
  return {
    relpath:        'Finance/Report.pptx',
    cardPath:       'summaries/Finance/Report.json',
    extractionPath: '_extracted/Finance/Report.pptx/text.txt',
    metaPath:       '_extracted/Finance/Report.pptx/meta.json',
    cardState:      'stub',
    changed:        false,
    packetParts:    partsWith(),
    ...overrides,
  };
}

/** The corpus-wide half of every packet, one copy per script. */
const SHARED: GeneratedBatchSharedText = {
  fieldContract: 'Field contract (what `vkb card fill` accepts):\n  title, purpose, keyPoints: string',
  conventions:   '\n########## 5. THIS CORPUS\'S OWN CONVENTIONS (CLAUDE.md, the part below vkb\'s managed region) ##########\nCite the quarter in every purpose.',
};

const CORPUS: GeneratedBatchCorpusFacts = {
  workingDirectory: '/corpus',
  contentLanguage:  'nl',
  glossaryPath:     '02 - Knowledgebase/glossary.md',
  shared:           SHARED,
};

function batchOf(documents: GeneratedBatchDocument[]): GeneratedBatch {
  return { ...CORPUS, groupSize: documents.length, documents };
}

function identityOf(
  stage: BatchStage,
  documents: GeneratedBatchDocument[],
  overrides: { groupSize?: number; scriptTemplate?: string; shared?: GeneratedBatchSharedText } = {},
) {
  return {
    stage,
    documents,
    groupSize:      overrides.groupSize ?? 20,
    scriptTemplate: overrides.scriptTemplate ?? scriptTemplate,
    shared:         overrides.shared ?? SHARED,
  };
}

function generate(stage: BatchStage, documents: GeneratedBatchDocument[]): string {
  return buildGeneratedBatchWorkflowScript({
    scriptTemplate,
    stage,
    batch:        batchOf(documents),
    batchId:      `${stage}-20260909-abcdef01`,
    scriptNumber: 1,
    scriptCount:  1,
  });
}

function metaNameOf(scriptText: string): string {
  const opening = 'export const meta = ';
  const literal = scriptText.slice(scriptText.indexOf(opening) + opening.length, scriptText.indexOf('\n\nconst STAGE'));
  return (JSON.parse(literal.replace(/;$/, '')) as { name: string }).name;
}

/** Parse the emitted script as the runtime does: top-level `await` and `return` both legal. */
function parseAsWorkflowScript(scriptText: string): void {
  const body = scriptText.replace(/^export const meta/m, 'const meta');
  // Constructed, never called: a parse gate only.
  new Function('args', 'agent', 'pipeline', 'parallel', 'budget', 'log', `return (async () => { ${body} })();`);
}

describe('the generated batch workflow script', () => {
  test('parses, with a packet full of backticks, `${}` and backslashes', () => {
    expect(() => parseAsWorkflowScript(generate('create', [documentWith()]))).not.toThrow();
  });

  test('is the shipped script below the header block, byte for byte', () => {
    // Everything but the data block is the shipped file, so a generator that rewrote a prompt fails here.
    const generated = generate('create', [documentWith()]);
    const shippedTail = scriptTemplate.slice(scriptTemplate.indexOf('\n// vkb:batch-header-end\n') + '\n// vkb:batch-header-end\n'.length);
    expect(generated.endsWith(shippedTail)).toBe(true);
  });

  test('carries the batch and the stage it runs, with `meta` still a pure literal', () => {
    // The card and picture runs share every line and differ only in `STAGE`.
    const generated = generate('create', [documentWith()]);
    expect(generated).toContain('GENERATED by `vkb batch prepare create`');
    expect(generated).toContain('const STAGE = "create";');
    expect(generated).toMatch(/^export const meta = \{/m);
    // A literal: the runtime reads this block without evaluating the script.
    const metaLiteral = generated.slice(generated.indexOf('export const meta = ') + 'export const meta = '.length, generated.indexOf('\n\nconst STAGE'));
    const meta = JSON.parse(metaLiteral.replace(/;$/, '')) as { phases: { title: string }[] };
    expect(meta.phases.map((phase) => phase.title)).toEqual(['Cards']);
  });

  test('every script of one batch has a `meta.name` of its own', () => {
    // The runtime groups a script's agents by name, and the driver runs every group at once.
    const names = [1, 2, 3].map((scriptNumber) => metaNameOf(buildGeneratedBatchWorkflowScript({
      scriptTemplate,
      stage:       'create',
      batch:       batchOf([documentWith()]),
      batchId:     'create-20260909-abcdef01',
      scriptNumber,
      scriptCount: 3,
    })));
    expect(names).toEqual([
      'vkb-batch-create-20260909-abcdef01-1',
      'vkb-batch-create-20260909-abcdef01-2',
      'vkb-batch-create-20260909-abcdef01-3',
    ]);
  });

  test('round-trips a packet exactly, character for character', () => {
    const generated = generate('create', [documentWith()]);
    const embedded = readEmbeddedBatch(generated);
    expect(embedded.documents[0]!.packetParts!.writer!.extraction).toBe(HOSTILE_EXTRACTION);
    expect(generated).not.toContain('\u2028');
    expect(generated).not.toContain('\u2029');
  });

  test('states the corpus-wide half once for the whole script, however many documents it holds', () => {
    // The shared text is identical for every document, so it is embedded once.
    const generated = generate('create', [documentWith(), documentWith({ relpath: 'B.pptx', cardPath: 'summaries/B.json' })]);
    const embedded = readEmbeddedBatch(generated);
    expect(embedded.shared).toEqual(SHARED);
    // Counted on a distinctive line: the source is JSON, so a part's newlines are escaped.
    expect(generated.split('Field contract (what `vkb card fill` accepts)').length - 1).toBe(1);
    expect(generated.split('Cite the quarter in every purpose.').length - 1).toBe(1);
  });

  test('never truncates: the embedded packet is the packet, at any size', () => {
    // Multi-byte characters, so a limit counted in characters and one in bytes are far apart: the
    // packet is over the byte limit and under it in characters, and must still come back verbatim.
    const characters = Math.floor(EMBEDDED_PACKET_LIMIT_BYTES / 2);
    const longPacket = `${'€𝄞'.repeat(characters / 3)}\n########## END OF PACKET ##########`;
    expect(longPacket.length).toBeLessThan(EMBEDDED_PACKET_LIMIT_BYTES);
    expect(Buffer.byteLength(longPacket, 'utf8')).toBeGreaterThan(EMBEDDED_PACKET_LIMIT_BYTES);

    const parts = partsWith({ writer: { ...partsWith().writer!, extraction: longPacket } });
    const embedded = readEmbeddedBatch(generate('create', [documentWith({ packetParts: parts })]));
    expect(embedded.documents[0]!.packetParts!.writer!.extraction).toBe(longPacket);
  });

  test('a document with no packet is emitted without one, so the script falls back per document', () => {
    const embedded = readEmbeddedBatch(generate('create', [documentWith({ packetParts: undefined }), documentWith({ relpath: 'B.pptx', cardPath: 'summaries/B.json' })]));
    expect(embedded.documents[0]!.packetParts).toBeUndefined();
    expect(embedded.documents[1]!.packetParts!.writer!.extraction).toBe(HOSTILE_EXTRACTION);
  });

  test('refuses a template whose header block has been removed, rather than emitting a script that runs nothing', () => {
    expect(() =>
      buildGeneratedBatchWorkflowScript({
        scriptTemplate: 'export const meta = {};\nconst STAGE = "both";\nconst EMBEDDED_BATCH = null;\n',
        stage:          'create',
        batch:          batchOf([documentWith()]),
        batchId:        'create-20260909-abcdef01',
        scriptNumber:   1,
        scriptCount:    1,
      }),
    ).toThrow(/vkb:batch-header/);
  });
});

describe('a prepared batch\'s identity', () => {
  test('is the same for the same inputs, whatever the clock says', () => {
    const documents = [documentWith(), documentWith({ relpath: 'B.pptx', cardPath: 'summaries/B.json' })];
    const identity = identityOf('create', documents);
    expect(batchContentHash(identity)).toBe(batchContentHash(identityOf('create', documents)));
    // The date is only a label; the clock is not hashed, so the journal can replay a regenerated batch.
    expect(batchIdFor(identity, '20260909').endsWith(batchContentHash(identity))).toBe(true);
    expect(batchIdFor(identity, '20261231').endsWith(batchContentHash(identity))).toBe(true);
  });

  /** Every input that reaches an agent's prompt must move the id, one at a time. */
  const partsWithALongerExtraction = partsWith({ writer: { ...partsWith().writer!, extraction: `${HOSTILE_EXTRACTION}\nand one more sentence.` } });
  const sharedWithAnExtraContractLine: GeneratedBatchSharedText = { ...SHARED, fieldContract: `${SHARED.fieldContract}\n  language: "nl" | "en"` };

  const inputsThatMustMoveTheId: Array<[string, () => ReturnType<typeof identityOf>]> = [
    ['the card path', () => identityOf('create', [documentWith({ cardPath: 'summaries/Other.json' })])],
    ['the card state', () => identityOf('create', [documentWith({ cardState: 'stale' })])],
    ['the extraction in the packet', () => identityOf('create', [documentWith({ packetParts: partsWithALongerExtraction })])],
    ['the document map, which BOTH views carry', () => identityOf('create', [documentWith({ packetParts: partsWith({ documentMap: 'Rendered pages: none — no sidecar.' }) })])],
    ['the extraction path', () => identityOf('create', [documentWith({ extractionPath: '_extracted/Finance/Report.v2.pptx/text.txt' })])],
    ['the sidecar path', () => identityOf('create', [documentWith({ metaPath: '_extracted/Finance/Other.pptx/meta.json' })])],
    ['the group size', () => identityOf('create', [documentWith()], { groupSize: 4 })],
    ['the shipped script the batch is generated from', () => identityOf('create', [documentWith()], { scriptTemplate: `${scriptTemplate}\n// a reworded prompt\n` })],
    // Stated once rather than per document, so a hash around the document loop would miss it.
    ['the field contract every prompt carries', () => identityOf('create', [documentWith()], { shared: sharedWithAnExtraContractLine })],
    ['the corpus\'s own conventions', () => identityOf('create', [documentWith()], { shared: { ...SHARED, conventions: null } })],
  ];

  for (const [what, moved] of inputsThatMustMoveTheId) {
    test(`changes when ${what} changes`, () => {
      expect(batchContentHash(moved())).not.toBe(batchContentHash(identityOf('create', [documentWith()])));
    });
  }

  test('cannot be forged by moving text across a field boundary', () => {
    // Fields hash by their own digest: with a `\0` separator these two batches collided. The NUL is
    // built rather than typed, so `grep -r` does not treat this file as binary.
    const nulByte = String.fromCharCode(0);
    const runTogether = batchContentHash(identityOf('create', [documentWith({ relpath: `A${nulByte}B.pptx`, cardPath: 'summaries/C.json' })]));
    const splitDifferently = batchContentHash(identityOf('create', [documentWith({ relpath: 'A', cardPath: `B.pptx${nulByte}summaries/C.json` })]));
    expect(runTogether).not.toBe(splitDifferently);
  });

  test('stamps the date the caller states, zero-padded', () => {
    expect(batchDateStamp(new Date(2026, 0, 5))).toBe('20260105');
    expect(batchDateStamp(new Date(2026, 11, 31))).toBe('20261231');
  });
});

/** The file bound: a script the runtime declines to read is discovered only after the prepare succeeded. */
describe('splitting a batch into scripts', () => {
  const extractionOf = (filler: string) => `\n########## 6. THE EXTRACTION, IN FULL ##########\n${filler}\n########## END OF EXTRACTION ##########`;
  const documentNumber = (index: number, filler: string): GeneratedBatchDocument => documentWith({
    relpath:     `Finance/Report-${index}.pptx`,
    cardPath:    `summaries/Finance/Report-${index}.json`,
    packetParts: partsWith({ writer: { ...partsWith().writer!, extraction: extractionOf(filler) } }),
  });

  const sizeOf = (documents: GeneratedBatchDocument[]): number => generatedScriptByteSize({
    scriptTemplate, stage: 'create', batchId: 'create-20260909-abcdef01', corpus: CORPUS, documents
  });
  const split = (documents: GeneratedBatchDocument[], groupSize: number, scriptByteBudget: number) =>
    groupDocumentsIntoScripts({
      scriptTemplate, stage: 'create', batchId: 'create-20260909-abcdef01', corpus: CORPUS, documents, groupSize, scriptByteBudget
    });

  test('keeps a group that exactly fits the budget, and splits the one a single byte over it', () => {
    const first = documentNumber(1, 'a'.repeat(20_000));
    const second = documentNumber(2, 'a'.repeat(20_000));
    const exactlyTheBudget = sizeOf([first, second]);

    expect(split([first, second], 20, exactlyTheBudget).map((group) => group.items.length)).toEqual([2]);
    expect(split([first, second], 20, exactlyTheBudget - 1).map((group) => group.items.length)).toEqual([1, 1]);
    const oneByteLonger = documentNumber(2, `${'a'.repeat(20_000)}a`);
    expect(split([first, oneByteLonger], 20, exactlyTheBudget).map((group) => group.items.length)).toEqual([1, 1]);
  });

  test('gives a document that alone exceeds the budget its own script, and says so rather than dropping it', () => {
    // It cannot be split further, and leaving it out would drop a pending document silently.
    const alone = documentNumber(1, 'a'.repeat(20_000));
    const groups = split([alone], 20, sizeOf([alone]) - 1);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items.map((document) => document.relpath)).toEqual(['Finance/Report-1.pptx']);
    expect(groups[0]!.aloneOverBudget).toBe(true);
  });

  test('closes on the group size when that comes first, and reports each group\'s real size', () => {
    const documents = [1, 2, 3].map((index) => documentNumber(index, 'a'.repeat(100)));
    const generous = sizeOf(documents) * 2;
    expect(split(documents, 2, generous).map((group) => group.items.length)).toEqual([2, 1]);
    expect(split(documents, 1, generous).map((group) => group.items.length)).toEqual([1, 1, 1]);
    expect(split(documents, 20, generous).map((group) => group.items.length)).toEqual([3]);
    for (const group of split(documents, 2, generous)) {
      expect(group.scriptBytes).toBe(sizeOf(group.items));
      expect(group.aloneOverBudget).toBe(false);
    }
  });

  /** The split stays linear, and its running-total estimate may only over-estimate. */
  describe('the cost of splitting, and the estimate it rests on', () => {
    function countingSizeOf(measuredGroupSizes: number[]): (group: readonly GeneratedBatchDocument[]) => number {
      return (group) => {
        measuredGroupSizes.push(group.length);
        return generatedScriptByteSize({
          scriptTemplate, stage: 'create', batchId: 'create-20260909-abcdef01', corpus: CORPUS, documents: group
        });
      };
    }

    test('serialises a number of item-copies linear in the batch, not quadratic in the group', () => {
      const documents = [...Array(40).keys()].map((index) => documentNumber(index + 1, 'a'.repeat(100)));
      const measuredGroupSizes: number[] = [];
      const groups = groupItemsIntoScripts(documents, 20, Number.MAX_SAFE_INTEGER, countingSizeOf(measuredGroupSizes));

      expect(groups.map((group) => group.items.length)).toEqual([20, 20]);
      const itemCopiesSerialised = measuredGroupSizes.reduce((total, size) => total + size, 0);
      // One measurement per item, plus one per closed group for `scriptBytes`: 40 + 40.
      expect(itemCopiesSerialised).toBe(80);
      expect(itemCopiesSerialised).toBeLessThan(documents.length * documents.length / 2);
    });

    test('the running total never under-states the script it stands in for', () => {
      // Safe only as an over-estimate: an item measured alone pays an array separator it does not pay
      // beside a neighbour, and header counts growing by a digit eat into that slack.
      const documents = [...Array(30).keys()].map((index) => documentNumber(index + 1, 'a'.repeat(index * 37)));
      const sizeOfGroup = (group: readonly GeneratedBatchDocument[]): number => generatedScriptByteSize({
        scriptTemplate, stage: 'create', batchId: 'create-20260909-abcdef01', corpus: CORPUS, documents: group
      });
      const envelopeBytes = sizeOfGroup([]);

      for (const groupLength of [1, 2, 3, 10, 30]) {
        const group = documents.slice(0, groupLength);
        const runningTotal = group.reduce((total, document) => total + (sizeOfGroup([document]) - envelopeBytes), 0);
        expect(envelopeBytes + runningTotal, `a group of ${groupLength} was under-stated`).toBeGreaterThanOrEqual(sizeOfGroup(group));
      }
    });
  });

  test('measures the script in BYTES, so multi-byte text splits a group a character count would keep', () => {
    // Same character counts, three times the bytes in one pair.
    const asciiPair = [documentNumber(1, 'a'.repeat(20_000)), documentNumber(2, 'a'.repeat(20_000))];
    const multiBytePair = [documentNumber(1, '€'.repeat(20_000)), documentNumber(2, '€'.repeat(20_000))];
    const budgetACharacterCountWouldClear = sizeOf(asciiPair);

    expect(split(asciiPair, 20, budgetACharacterCountWouldClear).map((group) => group.items.length)).toEqual([2]);
    expect(split(multiBytePair, 20, budgetACharacterCountWouldClear).map((group) => group.items.length)).toEqual([1, 1]);
    expect(sizeOf(multiBytePair) - sizeOf(asciiPair)).toBe(80_000);
  });
});

function readEmbeddedBatch(scriptText: string): GeneratedBatch {
  const start = scriptText.indexOf('const EMBEDDED_BATCH = ');
  const end = scriptText.indexOf('\n// vkb:batch-header-end\n');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const literal = scriptText.slice(start + 'const EMBEDDED_BATCH = '.length, end).replace(/;$/, '');
  return JSON.parse(literal) as GeneratedBatch;
}

/** A picture batch: the same claims over keys instead of documents. */
const HOSTILE_PICTURE_PACKET = [
  '■ aaaa',
  '  crop: _extracted/Finance/Report.pptx/pictures/aaaa.png',
  'Run `vkb picture fill "aaaa"` and never ${somethingElse}.',
  'A Windows path: C:\\Users\\Alex Example\\Report.pptx and a quote: "quoted".',
  'A line separator follows:\u2028and a paragraph separator:\u2029end.',
].join('\n');

function pictureWith(overrides: Partial<GeneratedBatchPicture> = {}): GeneratedBatchPicture {
  const key = 'a'.repeat(64);
  return {
    key,
    label:         key.slice(0, 12),
    kind:          'raster',
    documentCount: 1,
    folders:       ['Finance/Report.pptx'],
    cropPath:      `/corpus/kb/_extracted/Finance/Report.pptx/pictures/${key}.png`,
    packet:        HOSTILE_PICTURE_PACKET,
    ...overrides,
  };
}

const pictureNumbered = (index: number, packet = HOSTILE_PICTURE_PACKET): GeneratedBatchPicture => {
  const key = index.toString(16).padStart(64, '0');
  return pictureWith({ key, label: key.slice(0, 12), packet });
};

function generatePictures(stage: BatchStage, pictures: GeneratedBatchPicture[]): string {
  return buildGeneratedBatchWorkflowScript({
    scriptTemplate,
    stage,
    batch: {
      ...CORPUS, groupSize: pictures.length, documents: [], pictures
    },
    batchId:      `${stage}-20260911-abcdef01`,
    scriptNumber: 1,
    scriptCount:  1,
  });
}

function pictureIdentityOf(stage: BatchStage, pictures: GeneratedBatchPicture[]) {
  return {
    stage, documents: [], pictures, groupSize: 320, scriptTemplate, shared: CORPUS.shared
  };
}

describe('a generated picture script', () => {
  test('parses, names its stage, and carries the keys rather than documents', () => {
    const scriptText = generatePictures('describe', [pictureNumbered(1), pictureNumbered(2)]);
    parseAsWorkflowScript(scriptText);

    expect(scriptText).toContain('const STAGE = "describe";');
    expect(metaNameOf(scriptText)).toBe('vkb-batch-describe-20260911-abcdef01-1');
    const embedded = readEmbeddedBatch(scriptText);
    expect(embedded.documents).toEqual([]);
    expect(embedded.pictures!.map((picture) => picture.key)).toEqual([pictureNumbered(1).key, pictureNumbered(2).key]);
    expect(scriptText).toContain('2 picture(s), 2 with the packet embedded.');
  });

  test('round-trips a hostile packet character for character', () => {
    const embedded = readEmbeddedBatch(generatePictures('describe', [pictureWith()]));
    expect(embedded.pictures![0]!.packet).toBe(HOSTILE_PICTURE_PACKET);
  });

  test('emits a key whose packet did not fit without one, so the script falls back per key', () => {
    const embedded = readEmbeddedBatch(generatePictures('describe', [pictureNumbered(1), pictureNumbered(2)].map(
      (picture, index) => (index === 0 ? { ...picture, packet: undefined } : picture),
    )));
    expect(embedded.pictures![0]!.packet).toBeUndefined();
    expect(embedded.pictures![1]!.packet).toBe(HOSTILE_PICTURE_PACKET);
  });

  test('the checking stage carries the stored description and the describe stage does not', () => {
    const described = pictureWith({
      description: {
        kind: 'chart', description: 'Omzet per kwartaal.', text: 'Q1 Q2', describedFrom: 'crop', describedAt: '2026-09-11T09:00:00.000Z'
      },
    });
    const checking = readEmbeddedBatch(generatePictures('verify-pictures', [described]));
    expect(checking.pictures![0]!.description!.description).toBe('Omzet per kwartaal.');
    const describing = readEmbeddedBatch(generatePictures('describe', [pictureWith()]));
    expect(describing.pictures![0]!.description).toBeUndefined();
  });
});

describe('a picture batch\'s identity', () => {
  const base = () => pictureIdentityOf('describe', [pictureWith()]);

  test('stands still when nothing moves', () => {
    expect(batchContentHash(base())).toBe(batchContentHash(base()));
    expect(batchIdFor(base(), '20260911')).not.toBe(batchIdFor(base(), '20261231'));
    expect(batchIdFor(base(), '20260911').endsWith(batchContentHash(base()))).toBe(true);
  });

  const inputsThatMustMoveAPictureId: Array<[string, () => ReturnType<typeof pictureIdentityOf>]> = [
    ['the stage', () => pictureIdentityOf('verify-pictures', [pictureWith()])],
    ['the key', () => pictureIdentityOf('describe', [pictureWith({ key: 'b'.repeat(64) })])],
    ['the packet', () => pictureIdentityOf('describe', [pictureWith({ packet: `${HOSTILE_PICTURE_PACKET}\nand one more line.` })])],
    ['the crop path', () => pictureIdentityOf('describe', [pictureWith({ cropPath: '/corpus/kb/_extracted/Other.pptx/pictures/a.png' })])],
    ['whether the packet fits at all', () => pictureIdentityOf('describe', [pictureWith({ packet: undefined })])],
    ['the stored description under test', () => pictureIdentityOf('verify-pictures', [pictureWith({
      description: {
        kind: 'chart', description: 'Omzet per kwartaal.', text: '', describedFrom: 'crop', describedAt: '2026-09-11T09:00:00.000Z'
      },
    })])],
  ];

  for (const [what, moved] of inputsThatMustMoveAPictureId) {
    test(`changes when ${what} changes`, () => {
      expect(batchContentHash(moved())).not.toBe(batchContentHash(base()));
    });
  }

  test('a picture batch and a card batch of the same size are never the same batch', () => {
    expect(batchContentHash(pictureIdentityOf('describe', [pictureWith()]))).not.toBe(
      batchContentHash(identityOf('create', [documentWith()])),
    );
  });
});

describe('splitting a picture batch into scripts', () => {
  const sizeOfPictures = (pictures: GeneratedBatchPicture[]): number => generatedPictureScriptByteSize({
    scriptTemplate, stage: 'describe', batchId: 'describe-20260911-abcdef01', corpus: CORPUS, pictures
  });
  const splitPictures = (pictures: GeneratedBatchPicture[], groupSize: number, scriptByteBudget: number) =>
    groupPicturesIntoScripts({
      scriptTemplate, stage: 'describe', batchId: 'describe-20260911-abcdef01', corpus: CORPUS, pictures, groupSize, scriptByteBudget
    });

  test('closes on the group size, and on the byte budget when that comes first', () => {
    const pictures = [1, 2, 3].map((index) => pictureNumbered(index, 'a'.repeat(100)));
    const generous = sizeOfPictures(pictures) * 2;
    expect(splitPictures(pictures, 2, generous).map((group) => group.items.length)).toEqual([2, 1]);
    expect(splitPictures(pictures, 320, generous).map((group) => group.items.length)).toEqual([3]);

    const heavy = [1, 2].map((index) => pictureNumbered(index, 'a'.repeat(20_000)));
    const exactlyTheBudget = sizeOfPictures(heavy);
    expect(splitPictures(heavy, 320, exactlyTheBudget).map((group) => group.items.length)).toEqual([2]);
    expect(splitPictures(heavy, 320, exactlyTheBudget - 1).map((group) => group.items.length)).toEqual([1, 1]);
  });

  test('gives a key that alone exceeds the budget its own script, and says so rather than dropping it', () => {
    const alone = pictureNumbered(1, 'a'.repeat(20_000));
    const groups = splitPictures([alone], 320, sizeOfPictures([alone]) - 1);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items.map((picture) => picture.key)).toEqual([alone.key]);
    expect(groups[0]!.aloneOverBudget).toBe(true);
  });
});
