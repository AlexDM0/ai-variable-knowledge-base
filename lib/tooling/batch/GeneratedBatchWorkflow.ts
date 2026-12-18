/**
 * The batch fan-out script with the batch already in it — what `vkb batch prepare` writes.
 *
 * A Workflow script has no filesystem access, so text baked into the script file is the only route
 * to an agent's first message that costs the orchestrator nothing. A generated script is
 * `skill/process-batch.workflow.js` with only its `vkb:batch-header` data block replaced, so the
 * prompts exist in one file and cannot drift. This module reads nothing; the command does.
 */

/**
 * The stages a generated script runs (`both` is the shipped script's own value, never generated).
 * A card stage's unit is a document; a picture stage's is a key, since one picture in three decks is
 * one description.
 */
export type BatchStage = 'create' | 'describe' | 'verify-pictures';

/** The two stages whose items are pictures rather than documents. */
export const PICTURE_BATCH_STAGES = ['describe', 'verify-pictures'] as const;

export function isPictureBatchStage(stage: BatchStage): boolean {
  return (PICTURE_BATCH_STAGES as readonly string[]).includes(stage);
}

/**
 * The most one embedded packet may weigh, in UTF-8 bytes. A larger packet is never truncated: the
 * document falls back to fetching its own and is named in the manifest and on stdout.
 */
export const EMBEDDED_PACKET_LIMIT_BYTES = 200_000;

/**
 * The most one generated script may weigh, in UTF-8 bytes; a group closes on this or on its size,
 * whichever comes first. The runtime refuses a `scriptPath` file over 524 288 bytes and forbids
 * `import()`, so a script cannot be split across files.
 */
export const GENERATED_SCRIPT_BYTE_BUDGET = 512_000;

/** The first line of the block a generated script replaces; the template carries exactly one. */
const BATCH_HEADER_START_PATTERN = /^\/\/ vkb:batch-header /m;

/** The last line of that block, matched exactly. */
const BATCH_HEADER_END_LINE = '\n// vkb:batch-header-end\n';

export interface GeneratedBatchDocument {
  relpath:        string;
  /** Exactly as `vkb new` prints it: a path derived from the document's name opens another card. */
  cardPath:       string;
  extractionPath: string;
  metaPath:       string;
  cardState:      'stub' | 'adopted' | 'stale' | 'current';
  changed:        boolean;
  /**
   * This document's half of `vkb card packet`, composed with the batch's `shared` block at run time.
   * Absent when the packet is over `EMBEDDED_PACKET_LIMIT_BYTES` or the stored card holds authored
   * prose, which must never be written under `.vkb/batches/` where every agent can read it; the
   * agent then fetches its own packet.
   */
  packetParts?:   GeneratedBatchDocumentPacketParts | undefined;
}

/** One picture of a generated picture batch. The key is the item; `folders` is only reported. */
export interface GeneratedBatchPicture {
  key:           string;
  /** The twelve hex characters a card's prose cites the spliced picture by. */
  label:         string;
  /** What the document stores, not what the picture is of. Null where unstated. */
  kind:          string | null;
  documentCount: number;
  folders:       string[];
  /** Absolute, because the agent's `Read` needs it. Null when no crop was ever cut. */
  cropPath:      string | null;
  /** The whole of `vkb picture packet "<key>"`, or absent when over the embed limit. */
  packet?:       string | undefined;
  /**
   * The stored description, for `verify-pictures` only. The verifier gets the crop and this, never
   * the unit's text, which could agree with a wrong description.
   */
  description?:  GeneratedBatchPictureDescription | undefined;
}

export interface GeneratedBatchPictureDescription {
  kind:          string;
  description:   string;
  text:          string;
  describedFrom: string;
  describedAt:   string;
}

/**
 * Structurally duplicated from `CardPacketParts` in `cli/card/CardPacket.ts`, because `lib/` may not
 * import `cli/`.
 */
export interface GeneratedBatchDocumentPacketParts {
  header:      string;
  documentMap: string;
  writer:      {
    cardAsStored: string;
    glossary:     string;
    diff:         string;
    extraction:   string | null;
  };
}

/** What every packet of one corpus says identically, stated once per script. Duplicated from `CardPacketShared` for the same reason. */
export interface GeneratedBatchSharedText {
  fieldContract: string;
  conventions:   string | null;
}

export interface GeneratedBatch {
  workingDirectory: string;
  contentLanguage:  string;
  glossaryPath:     string;
  shared:           GeneratedBatchSharedText;
  /** Set to the script's own item count, so one generated script is one group. */
  groupSize:        number;
  /** A card stage's items; empty on a picture stage. */
  documents:        GeneratedBatchDocument[];
  /** A picture stage's items; absent on a card stage. */
  pictures?:        GeneratedBatchPicture[];
}

/** Every input to the script this run will write; a batch's identity turns on all of it. */
export interface BatchIdentity {
  stage:          BatchStage;
  documents:      readonly GeneratedBatchDocument[];
  pictures?:      readonly GeneratedBatchPicture[];
  shared:         GeneratedBatchSharedText;
  /** The Workflow tool journals per script, so a different split is a different run to replay. */
  groupSize:      number;
  /** Hashed, not stored: an edit to the shipped prompts makes a different run. */
  scriptTemplate: string;
}

/**
 * A field's SHA-256, never the field itself: no separator character is safe, since extracted text
 * may contain any byte, but a fixed 64-hex digest cannot straddle fields.
 */
function hashOfField(value: string): string {
  return new Bun.CryptoHasher('sha256').update(value).digest('hex');
}

/**
 * The content hash that names a batch. No clock: unchanged inputs must give the same id so the
 * journal can replay, and every field that reaches a prompt must be hashed so changed inputs don't.
 */
export function batchContentHash(identity: BatchIdentity): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(hashOfField(identity.stage));
  hasher.update(hashOfField(`group-size:${identity.groupSize}`));
  hasher.update(hashOfField(identity.scriptTemplate));
  // Two fields, not one: a corpus's conventions may contain anything, including the field contract.
  hasher.update(hashOfField(identity.shared.fieldContract));
  hasher.update(hashOfField(identity.shared.conventions ?? 'no-conventions'));
  for (const document of identity.documents) {
    hasher.update(hashOfField(document.relpath));
    hasher.update(hashOfField(document.cardPath));
    hasher.update(hashOfField(document.extractionPath));
    hasher.update(hashOfField(document.metaPath));
    hasher.update(hashOfField(document.cardState));
    hasher.update(hashOfField(document.changed ? 'changed' : 'unchanged'));
    // JSON, so which parts are present is hashed too; no parts means the agent fetches at run time.
    hasher.update(hashOfField(document.packetParts ? JSON.stringify(document.packetParts) : 'fetch'));
  }
  for (const picture of identity.pictures ?? []) {
    hasher.update(hashOfField(picture.key));
    hasher.update(hashOfField(picture.cropPath ?? 'no-crop'));
    hasher.update(hashOfField(picture.packet ?? 'fetch'));
    hasher.update(hashOfField(picture.description ? JSON.stringify(picture.description) : 'no-description'));
  }
  return hasher.digest('hex').slice(0, 8);
}

/** The directory name of one prepared batch: `<stage>-<yyyymmdd>-<8 hex of the content hash>`. */
export function batchIdFor(identity: BatchIdentity, dateStamp: string): string {
  return `${identity.stage}-${dateStamp}-${batchContentHash(identity)}`;
}

/** `yyyymmdd` in local time — a label on a directory, never an input to a decision. */
export function batchDateStamp(now: Date): string {
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}${month}${day}`;
}

/**
 * The workflow-tool `meta` for one generated script — a pure literal, as the runtime requires. The
 * name carries the script number because the driver runs every group at once and the runtime groups
 * agents by name.
 */
function metaFor(stage: BatchStage, batchId: string, scriptNumber: number, scriptCount: number): Record<string, unknown> {
  const scriptOf = scriptCount > 1 ? ` (script ${scriptNumber} of ${scriptCount})` : '';
  if (stage === 'describe') {
    return {
      name:        `vkb-batch-${batchId}-${scriptNumber}`,
      description: `Describe the pictures of a prepared vkb batch, one opus agent per group of crops${scriptOf}`,
      whenToUse:   'Generated by `vkb batch prepare describe`, before the cards are written: a description is spliced '
        + 'into the joined text a card agent reads. One group of the batch: the batch\'s own driver script runs every '
        + 'group, so run this one directly only when just this group has to be redone. Then prepare and run '
        + '`verify-pictures`.',
      phases: [
        { title: 'Describe', detail: 'the crops of a whole group, packed into agents that write what the text layer cannot carry', model: 'opus' },
      ],
    };
  }
  if (stage === 'verify-pictures') {
    return {
      name:        `vkb-batch-${batchId}-${scriptNumber}`,
      description: `Check the stored picture descriptions of a prepared vkb batch against the crops themselves${scriptOf}`,
      whenToUse:   'Generated by `vkb batch prepare verify-pictures`, after the describe run has stored the descriptions. '
        + 'One group of the batch: the batch\'s own driver script runs every group, so run this one directly only when '
        + 'just this group has to be redone. Then the card stages.',
      phases: [
        { title: 'Check', detail: 'each stored description re-read against its own crop, by an agent that did not write it', model: 'opus' },
      ],
    };
  }
  return {
    name:        `vkb-batch-${batchId}-${scriptNumber}`,
    description: `Write the summary card for each document of a prepared vkb batch, one opus agent per document${scriptOf}`,
    whenToUse:   `Generated by \`vkb batch prepare ${stage}\`, after the picture stages have run. One group of the `
      + 'batch: the batch\'s own driver script runs every group, so run this one directly only when just this group has '
      + 'to be redone. Cards are search signals and nothing verifies them, so there is no stage after this one; the '
      + 'orchestrator still runs `vkb lint` and the checkpoint itself.',
    phases: [
      { title: 'Cards', detail: 'one agent per document: the packet is already in the prompt, the pages at once, one fill', model: 'opus' },
    ],
  };
}

/**
 * `JSON.stringify`, never template interpolation: packets are full of backticks and `${`. U+2028 and
 * U+2029 are escaped too, as older parsers treat them as line terminators.
 */
function javaScriptLiteral(value: unknown): string {
  return JSON.stringify(value, null, 1).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** The shipped script with its header block replaced by this batch's `meta` and items. */
export function buildGeneratedBatchWorkflowScript(generation: {
  scriptTemplate: string;
  stage:          BatchStage;
  batch:          GeneratedBatch;
  batchId:        string;
  scriptNumber:   number;
  scriptCount:    number;
}): string {
  const {
    scriptTemplate, stage, batch, batchId, scriptNumber, scriptCount
  } = generation;
  const startIndex = scriptTemplate.search(BATCH_HEADER_START_PATTERN);
  const endIndex = scriptTemplate.indexOf(BATCH_HEADER_END_LINE);
  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    throw new Error(
      'skill/process-batch.workflow.js no longer carries the `vkb:batch-header` block `vkb batch prepare` ' +
        'replaces. Restore the two marker lines, or repoint this generator: a batch cannot be prepared from a ' +
        'template it cannot find the data block in, and generating one without the markers would produce a ' +
        'script that silently ran the shipped defaults over no documents.',
    );
  }

  const itemWord = isPictureBatchStage(stage) ? 'picture' : 'document';
  const itemCount = isPictureBatchStage(stage) ? (batch.pictures ?? []).length : batch.documents.length;
  const embeddedCount = isPictureBatchStage(stage)
    ? (batch.pictures ?? []).filter((picture) => picture.packet !== undefined).length
    : batch.documents.filter((document) => document.packetParts !== undefined).length;
  const header = [
    `// vkb:batch-header — GENERATED by \`vkb batch prepare ${stage}\`. Do not edit this block; regenerate the`,
    '// batch instead. Everything below it is the shipped fan-out script, byte for byte, so the prompts here are',
    '// the prompts in `skill/process-batch.workflow.js` and cannot have drifted from them.',
    `// Batch ${batchId}, script ${scriptNumber} of ${scriptCount}: ${itemCount} ${itemWord}(s), ` +
      `${embeddedCount} with the packet embedded.`,
    `export const meta = ${javaScriptLiteral(metaFor(stage, batchId, scriptNumber, scriptCount))};`,
    '',
    `const STAGE = ${javaScriptLiteral(stage)};`,
    '',
    `const EMBEDDED_BATCH = ${javaScriptLiteral(batch)};`,
    '// vkb:batch-header-end',
  ].join('\n');

  return `${scriptTemplate.slice(0, startIndex)}${header}\n${scriptTemplate.slice(endIndex + BATCH_HEADER_END_LINE.length)}`;
}

export type GeneratedBatchCorpusFacts = Omit<GeneratedBatch, 'groupSize' | 'documents' | 'pictures'>;

/** Measuring at three digits over-estimates the header for any batch under a thousand scripts, which is the safe direction. */
const MEASUREMENT_SCRIPT_ORDINAL = 999;

/** What one group's generated script weighs, in UTF-8 bytes — never an under-estimate. */
export function generatedScriptByteSize(measurement: {
  scriptTemplate: string;
  stage:          BatchStage;
  batchId:        string;
  corpus:         GeneratedBatchCorpusFacts;
  documents:      readonly GeneratedBatchDocument[];
}): number {
  const script = buildGeneratedBatchWorkflowScript({
    scriptTemplate: measurement.scriptTemplate,
    stage:          measurement.stage,
    batchId:        measurement.batchId,
    scriptNumber:   MEASUREMENT_SCRIPT_ORDINAL,
    scriptCount:    MEASUREMENT_SCRIPT_ORDINAL,
    batch:          {
      ...measurement.corpus,
      groupSize: measurement.documents.length,
      documents: [...measurement.documents],
    },
  });
  return Buffer.byteLength(script, 'utf8');
}

export function generatedPictureScriptByteSize(measurement: {
  scriptTemplate: string;
  stage:          BatchStage;
  batchId:        string;
  corpus:         GeneratedBatchCorpusFacts;
  pictures:       readonly GeneratedBatchPicture[];
}): number {
  const script = buildGeneratedBatchWorkflowScript({
    scriptTemplate: measurement.scriptTemplate,
    stage:          measurement.stage,
    batchId:        measurement.batchId,
    scriptNumber:   MEASUREMENT_SCRIPT_ORDINAL,
    scriptCount:    MEASUREMENT_SCRIPT_ORDINAL,
    batch:          {
      ...measurement.corpus,
      groupSize: measurement.pictures.length,
      documents: [],
      pictures:  [...measurement.pictures],
    },
  });
  return Buffer.byteLength(script, 'utf8');
}

/** One group of items, and what the script carrying them weighs. */
export interface GeneratedScriptGroup<Item = GeneratedBatchDocument> {
  /** Documents on a card stage, pictures on a picture one. */
  items:           Item[];
  scriptBytes:     number;
  /** A single item whose own script is over budget, emitted anyway and reported. */
  aloneOverBudget: boolean;
}

/**
 * Split a batch's items into scripts, closing a group at `groupSize` items or when the next item would
 * push the script past `scriptByteBudget`. A running per-item total pre-filters (it only
 * over-estimates), and `sizeOf` is measured for real before a group closes, so the split stays linear
 * and the boundaries exact.
 */
export function groupItemsIntoScripts<Item>(
  items: readonly Item[],
  groupSize: number,
  scriptByteBudget: number,
  sizeOf: (group: readonly Item[]) => number,
): GeneratedScriptGroup<Item>[] {
  const closeGroup = (group: Item[]): GeneratedScriptGroup<Item> => {
    // Re-measured: the manifest publishes the real file size, not the estimate.
    const scriptBytes = sizeOf(group);
    return { items: group, scriptBytes, aloneOverBudget: group.length === 1 && scriptBytes > scriptByteBudget };
  };

  const envelopeBytes = sizeOf([]);
  const itemBytesOf = (item: Item): number => sizeOf([item]) - envelopeBytes;

  const groups: GeneratedScriptGroup<Item>[] = [];
  let current: Item[] = [];
  let currentItemBytes = 0;
  for (const item of items) {
    const itemBytes = itemBytesOf(item);
    const wouldExceedTheByteBudget = (): boolean =>
      envelopeBytes + currentItemBytes + itemBytes > scriptByteBudget && sizeOf([...current, item]) > scriptByteBudget;
    // A single item over either bound has no smaller group, so it becomes its own script.
    if (current.length && (current.length + 1 > groupSize || wouldExceedTheByteBudget())) {
      groups.push(closeGroup(current));
      current = [item];
      currentItemBytes = itemBytes;
      continue;
    }
    current.push(item);
    currentItemBytes += itemBytes;
  }
  if (current.length) groups.push(closeGroup(current));
  return groups;
}

/** The card stages' grouping. `scriptByteBudget` is a parameter so a test can drive the boundary. */
export function groupDocumentsIntoScripts(grouping: {
  scriptTemplate:    string;
  stage:             BatchStage;
  batchId:           string;
  corpus:            GeneratedBatchCorpusFacts;
  documents:         readonly GeneratedBatchDocument[];
  groupSize:         number;
  scriptByteBudget?: number;
}): GeneratedScriptGroup<GeneratedBatchDocument>[] {
  const {
    scriptTemplate, stage, batchId, corpus, documents, groupSize
  } = grouping;
  return groupItemsIntoScripts(
    documents,
    groupSize,
    grouping.scriptByteBudget ?? GENERATED_SCRIPT_BYTE_BUDGET,
    (group) => generatedScriptByteSize({
      scriptTemplate, stage, batchId, corpus, documents: group
    }),
  );
}

/** The picture stages' grouping, on exactly the same two bounds. */
export function groupPicturesIntoScripts(grouping: {
  scriptTemplate:    string;
  stage:             BatchStage;
  batchId:           string;
  corpus:            GeneratedBatchCorpusFacts;
  pictures:          readonly GeneratedBatchPicture[];
  groupSize:         number;
  scriptByteBudget?: number;
}): GeneratedScriptGroup<GeneratedBatchPicture>[] {
  const {
    scriptTemplate, stage, batchId, corpus, pictures, groupSize
  } = grouping;
  return groupItemsIntoScripts(
    pictures,
    groupSize,
    grouping.scriptByteBudget ?? GENERATED_SCRIPT_BYTE_BUDGET,
    (group) => generatedPictureScriptByteSize({
      scriptTemplate, stage, batchId, corpus, pictures: group
    }),
  );
}
