/**
 * The shipped fan-out script, `skill/process-batch.workflow.js`, compiled with `new Function` and run
 * against fake runtime globals — the only way to reach its failure paths without spending agents.
 * It pins the turn budget the prompts are shaped around, and that every document leaves in exactly
 * one named state: never started must never read as dropped mid-edit.
 */
import { createHash } from 'crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { PICTURE_DESCRIPTION_KINDS }                             from './content/extraction/PictureStore';
import { EXTRACTION_SIDECAR_BASENAME, EXTRACTION_TEXT_BASENAME } from './platform/ExtractionLayout';
import { NEXT_STEPS_AFTER_A_BATCH, buildBatchDriverScript }      from './tooling/batch/BatchDriverScript';
import {
  buildGeneratedBatchWorkflowScript,
  type BatchStage,
  type GeneratedBatchDocument,
  type GeneratedBatchDocumentPacketParts,
  type GeneratedBatchPicture,
  type GeneratedBatchSharedText,
} from './tooling/batch/GeneratedBatchWorkflow';
import { SKILL_ROOT, runVkb }              from './tooling/dev/CliProcess';
import { cardStating, writeScratchCorpus } from './tooling/dev/CompileScratchCorpus';
import { commandModulePath }               from './tooling/dev/LibraryModule';

const WORKFLOW_PATH = join(SKILL_ROOT, 'process-batch.workflow.js');
const workflowSource = readFileSync(WORKFLOW_PATH, 'utf8');

interface RunOptions {
  documents:                             Array<Record<string, unknown>>;
  pictures?:                             Array<Record<string, unknown>>;
  /** Output tokens the fake budget reports as already spent, per agent call. */
  outputPerAgent?:                       number;
  budgetTotal?:                          number | null;
  groupSize?:                            number;
  /** Relpaths whose card agent should resolve to null, as a dead agent does. */
  cardAgentDiesFor?:                     string[];
  /** Relpaths whose card agent should THROW, as `agent()` does when the budget is spent. */
  cardAgentThrowsFor?:                   string[];
  /** A live agent that wrote no card: `blocked`, never `dropped`, never absent. */
  cardAgentReportsNoCardFor?:            string[];
  /** Called with each agent's label as it is spawned, before it answers. */
  onAgentSpawned?:                       (label: string) => void;
  /** Picture keys whose agent resolves to null, as a dead agent does — it takes its whole wave. */
  pictureAgentDiesFor?:                  string[];
  /** Picture keys the agent reports as blocked rather than done, with a reason of its own. */
  pictureAgentReportsBlockedFor?:        string[];
  /** Picture keys a `verify-pictures` agent records a NOT-sound verdict for. */
  pictureVerdictUnsoundFor?:             string[];
  /** Picture keys the agent simply leaves out of its result, as a malformed answer does. */
  pictureAgentOmitsElementFor?:          string[];
  /**
   * Fail every call passing `agentType` as a runtime does when the definition is not in its registry,
   * which is read only at session start.
   */
  agentTypeDoesNotResolve?:              boolean;
  /** A real failure must never be misread as an unresolvable type, silently downgrading the batch. */
  agentTypeCallsFailWithUnrelatedError?: boolean;
  /** Deliver `args` JSON-encoded, as the runtime has been observed doing with a large batch. */
  encodeArgumentsAsJsonString?:          boolean;
  /** Handed to the script as `args` verbatim, for the transport-tolerance failure paths. */
  rawArgumentsOverride?:                 unknown;
  /** A generated script's text, driven through the same fake runtime as the shipped file. */
  scriptSource?:                         string;
}

/** Every key of the workflow's return value, which the driver-agreement pin relies on. */
interface WorkflowResult {
  batchSize:           number;
  documentsWritten:    string[];
  documentsBlocked:    Array<{ relpath: string; reason: string }>;
  documentsDropped:    string[];
  documentsNotStarted: string[];
  unverifiableClaims:  Array<{ relpath: string; claim: string }>;
  turnsUsed:           { card: Array<number | null> };
  pagesOpened:         Array<{ relpath: string; card: string[] }>;
  glossary:            { termsRecorded: Array<{ term: string; outcome: string }>; termsGivenAnotherMeaning: Array<{ term: string; outcome: string }> };
  nextSteps:           string[];
}

interface PictureWorkflowResult {
  batchSize:               number;
  stage:                   string;
  picturesDescribed:       string[];
  picturesVerified:        string[];
  picturesReportedUnsound: string[];
  picturesBlocked:         Array<{ key: string; reason: string }>;
  picturesDropped:         string[];
  picturesNotStarted:      string[];
  unresolvedFindings:      Array<{ key: string; finding: string }>;
  turnsUsed:               { describe: number[]; verifyPictures: number[] };
  nextSteps:               string[];
}

/** Pinned as the whole set, so a verification state reintroduced under any name fails. */
const WRITTEN_CARD_SUMMARY_KEYS = [
  'batchSize',
  'documentsBlocked',
  'documentsDropped',
  'documentsNotStarted',
  'documentsWritten',
  'glossary',
  'nextSteps',
  'pagesOpened',
  'turnsUsed',
  'unverifiableClaims',
];

interface RunOutcome {
  result:              WorkflowResult;
  prompts:             string[];
  logs:                string[];
  /** One entry per `agent()` call, in call order. */
  agentTypesRequested: Array<string | undefined>;
  pictureBatches:      string[][];
  pictureResult:       PictureWorkflowResult;
  agentLabels:         string[];
  agentPhases:         Array<string | undefined>;
}

async function runWorkflow(options: RunOptions): Promise<RunOutcome> {
  const prompts: string[] = [];
  const logs: string[] = [];
  let spent = 0;
  const outputPerAgent = options.outputPerAgent ?? 0;
  const budgetTotal = options.budgetTotal ?? null;

  const agentTypesRequested: Array<string | undefined> = [];
  const pictureBatches: string[][] = [];
  const agentLabels: string[] = [];
  const agentPhases: Array<string | undefined> = [];
  const agent = async (prompt: string, agentOptions: { label?: string; agentType?: string; phase?: string }) => {
    prompts.push(prompt);
    agentTypesRequested.push(agentOptions?.agentType);
    agentLabels.push(agentOptions?.label ?? '');
    agentPhases.push(agentOptions?.phase);
    options.onAgentSpawned?.(agentOptions?.label ?? '');
    if (agentOptions?.agentType) {
      if (options.agentTypeDoesNotResolve) {
        // Verbatim shape of the real runtime error, since the workflow reads the message.
        throw new Error(`Agent type '${agentOptions.agentType}' not found. Available agents: general-purpose, Explore, Plan`);
      }
      if (options.agentTypeCallsFailWithUnrelatedError) throw new Error('token budget exhausted');
    }
    spent += outputPerAgent;
    if (budgetTotal !== null && spent >= budgetTotal) throw new Error('token budget exhausted');

    const label = agentOptions?.label ?? '';
    const relpath = label.slice(label.indexOf(':') + 1);

    // A picture agent carries up to twenty keys, so its assignment is read back out of its prompt.
    if (label.startsWith('describe') || label.startsWith('verify-pictures')) {
      const keys = [...prompt.matchAll(/^ {2}Key: {4}([0-9a-f]{64})$/gm)].map(([, key]) => key!);
      pictureBatches.push(keys);
      if (keys.some((key) => (options.pictureAgentDiesFor ?? []).includes(key))) return null;
      const checking = label.startsWith('verify-pictures');
      return {
        pictures: keys
          .filter((key) => !(options.pictureAgentOmitsElementFor ?? []).includes(key))
          .map((key) => {
            const blocked = (options.pictureAgentReportsBlockedFor ?? []).includes(key);
            if (!checking) {
              return blocked
                ? { key, described: false, blockedReason: 'no crop on disk for this picture' }
                : { key, described: true, kind: 'chart' };
            }
            if (blocked) return {
              key, checked: false, sound: false, blockedReason: 'no crop on disk for this picture'
            };
            const sound = !(options.pictureVerdictUnsoundFor ?? []).includes(key);
            return {
              key, checked: true, sound, unresolved: sound ? [] : ['the 2024 bar is unlabelled']
            };
          }),
        turnsUsed: 3,
      };
    }

    if (label.startsWith('card')) {
      if ((options.cardAgentThrowsFor ?? []).includes(relpath)) throw new Error('token budget exhausted');
      if ((options.cardAgentDiesFor ?? []).includes(relpath)) return null;
      if ((options.cardAgentReportsNoCardFor ?? []).includes(relpath)) {
        return {
          relpath,
          cardPath:           `cards/${relpath}.md`,
          cardWritten:        false,
          blockedReason:      'the packet reports the extraction MISSING',
          glossaryTerms:      [],
          unverifiableClaims: [],
          pagesOpened:        [],
          turnsUsed:          1,
        };
      }
      return {
        relpath,
        cardPath:      `cards/${relpath}.md`,
        cardWritten:   true,
        glossaryTerms: [
          { term: `TERM-${relpath}`, meaning: '…', outcome: 'added' },
          { term: `SENSE-${relpath}`, meaning: '…', outcome: 'another-meaning-added' },
          { term: `UNDECIDED-${relpath}`, meaning: '…', outcome: 'undecided-sense' },
        ],
        unverifiableClaims: [],
      };
    }
    // An unknown label fails loudly rather than letting the run look complete.
    throw new Error(`the fake runtime has no agent behind the label ${JSON.stringify(label)}`);
  };

  // Per item with no barrier; a throwing stage drops that item to null rather than rejecting.
  const pipeline = async (
    items: unknown[],
    ...stages: Array<(previous: unknown, item: unknown, index: number) => unknown>
  ) =>
    Promise.all(
      items.map(async (item, index) => {
        let carried: unknown = undefined;
        for (const stage of stages) {
          try {
            carried = await stage(carried, item, index);
          } catch {
            return null;
          }
          // The runtime also drops an item whose stage resolves to null; a more forgiving double
          // cannot fail for the reason production does.
          if (carried === null || carried === undefined) return null;
        }
        return carried;
      }),
    );

  const budget = {
    total:     budgetTotal,
    spent:     () => spent,
    remaining: () => (budgetTotal === null ? Infinity : Math.max(0, budgetTotal - spent)),
  };

  const batchArguments = {
    workingDirectory: '/corpus',
    contentLanguage:  'nl',
    glossaryPath:     'kb/glossary.md',
    groupSize:        options.groupSize,
    documents:        options.documents,
    ...(options.pictures ? { pictures: options.pictures } : {}),
  };
  const args =
    'rawArgumentsOverride' in options
      ? options.rawArgumentsOverride
      : options.encodeArgumentsAsJsonString
        ? JSON.stringify(batchArguments)
        : batchArguments;

  const body = (options.scriptSource ?? workflowSource).replace(/^export const meta/m, 'const meta');
  const run = new Function(
    'args',
    'agent',
    'pipeline',
    'parallel',
    'budget',
    'log',
    `return (async () => { ${body} })();`,
  );
  // A barrier; a throwing thunk resolves to null in the result array rather than rejecting.
  const parallel = async (thunks: Array<() => Promise<unknown>>) =>
    Promise.all(thunks.map((thunk) => Promise.resolve().then(thunk).catch(() => null)));

  const result = (await run(
    args,
    agent,
    pipeline,
    parallel,
    budget,
    (message: string) => logs.push(message),
  )) as WorkflowResult;
  return {
    result,
    prompts,
    logs,
    agentTypesRequested,
    pictureBatches,
    pictureResult: result as unknown as PictureWorkflowResult,
    agentLabels,
    agentPhases,
  };
}

const documentAt = (index: number) => ({
  relpath:        `Docs/doc-${index}.pptx`,
  cardPath:       `kb/summaries/doc-${index}.md`,
  extractionPath: `kb/_extracted/doc-${index}.pptx/${EXTRACTION_TEXT_BASENAME}`,
  cardState:      'stub',
  changed:        false,
});

/*
 * A large batch has been delivered JSON-encoded as a single string, so both shapes must reach the
 * same batch, and a string that is not a batch must fail saying what arrived.
 */
describe('process-batch.workflow.js args transport', () => {
  test('accepts the batch as an object', async () => {
    const { result } = await runWorkflow({ documents: [documentAt(1), documentAt(2)] });
    expect(result.batchSize).toBe(2);
    expect(result.documentsWritten).toEqual(['Docs/doc-1.pptx', 'Docs/doc-2.pptx']);
  });

  test('accepts the same batch JSON-encoded as a string, and reaches the same outcome', async () => {
    const documents = [documentAt(1), documentAt(2)];
    const asObject = await runWorkflow({ documents });
    const asJsonString = await runWorkflow({ documents, encodeArgumentsAsJsonString: true });

    expect(asJsonString.result.batchSize).toBe(2);
    expect(asJsonString.result.documentsWritten).toEqual(asObject.result.documentsWritten);
    expect(asJsonString.prompts).toEqual(asObject.prompts);
  });

  test('blames the transport, not the caller, when args is a string that is not JSON', async () => {
    const notJson = 'workingDirectory=/corpus, documents=[…]';
    const failure = runWorkflow({ documents: [], rawArgumentsOverride: notJson });
    await expect(failure).rejects.toThrow(/transport/);
    await expect(failure).rejects.toThrow(/received a string/);
    await expect(failure).rejects.toThrow(/workingDirectory=\/corpus/);
  });

  test('truncates a huge unparseable string rather than pasting it into the error', async () => {
    const oversized = `not json ${'x'.repeat(5_000)}`;
    const failure = runWorkflow({ documents: [], rawArgumentsOverride: oversized });
    await expect(failure).rejects.toThrow(/5009 characters in total/);
    const thrown = await failure.then(
      () => new Error('the workflow accepted a string that is not JSON'),
      (error: Error) => error,
    );
    expect(thrown.message.length).toBeLessThan(1_000);

    // Reconstruct the preview exactly, so the 200-character limit cannot drift unnoticed.
    const expectedPreview = `${oversized.slice(0, 200)}… (5009 characters in total)`;
    expect(thrown.message).toContain(expectedPreview);
    expect(thrown.message).not.toContain(`${oversized.slice(0, 201)}…`);
  });

  test('truncation cuts between characters, never through one', async () => {
    // A cut at 200 lands inside the emoji's surrogate pair, which would leave malformed Unicode.
    const endsWithEmojiAtTheCut = `${'a'.repeat(199)}😀 and then some more text that is not json`;
    const failure = runWorkflow({ documents: [], rawArgumentsOverride: endsWithEmojiAtTheCut });
    const thrown = await failure.then(
      () => new Error('the workflow accepted a string that is not JSON'),
      (error: Error) => error,
    );
    expect(thrown.message.isWellFormed()).toBe(true);
    expect(thrown.message).toContain(`${'a'.repeat(199)}😀…`);
  });

  test('describes a hostile value instead of throwing a second time while explaining itself', async () => {
    // Each defeats both `JSON.stringify` and `String()`, so a naive fallback throws on the error path.
    const nullPrototypeWithCycle: Record<string, unknown> = Object.create(null);
    nullPrototypeWithCycle['itself'] = nullPrototypeWithCycle;
    const nullPrototypeWithBigInt: Record<string, unknown> = Object.create(null);
    nullPrototypeWithBigInt['amount'] = 1n;
    const hostileProxy = new Proxy(
      {},
      {
        get() {
          throw new TypeError('hostile proxy');
        },
        ownKeys() {
          throw new TypeError('hostile proxy');
        },
      },
    );

    for (const hostileValue of [nullPrototypeWithCycle, nullPrototypeWithBigInt, hostileProxy]) {
      const failure = runWorkflow({ documents: [], rawArgumentsOverride: hostileValue });
      await expect(failure).rejects.toThrow(/needs args/);
      await expect(failure).rejects.toThrow(/received a object: a value that cannot be described/);
    }
  });

  test('accepts a batch behind a byte-order mark rather than blaming the transport', async () => {
    // A BOM is legal before UTF-8 but illegal in JSON, and JSON.parse names it with an invisible character.
    const documents = [documentAt(1), documentAt(2)];
    const withByteOrderMark = await runWorkflow({
      documents,
      rawArgumentsOverride: `﻿${JSON.stringify({
        workingDirectory: '/corpus',
        contentLanguage:  'nl',
        glossaryPath:     'kb/glossary.md',
        documents,
      })}`,
    });
    expect(withByteOrderMark.result.batchSize).toBe(2);
    expect(withByteOrderMark.result.documentsWritten).toEqual(['Docs/doc-1.pptx', 'Docs/doc-2.pptx']);
  });

  test('unwraps a double-encoded batch instead of reporting a string that looks like an object', async () => {
    const documents = [documentAt(1), documentAt(2)];
    const asObject = await runWorkflow({ documents });
    const doubleEncoded = await runWorkflow({
      documents,
      rawArgumentsOverride: JSON.stringify(
        JSON.stringify({
          workingDirectory: '/corpus',
          contentLanguage:  'nl',
          glossaryPath:     'kb/glossary.md',
          documents,
        }),
      ),
    });
    expect(doubleEncoded.result.batchSize).toBe(2);
    expect(doubleEncoded.result.documentsWritten).toEqual(asObject.result.documentsWritten);
  });

  test('says the value decoded to another string, rather than printing it as if it were an object', async () => {
    // Decoding bottoms out at a string that is not JSON; the message must not look like a good object.
    const failure = runWorkflow({
      documents:            [],
      rawArgumentsOverride: JSON.stringify('{"documents":[1]} but not really json'),
    });
    await expect(failure).rejects.toThrow(/decoded to ANOTHER string/);
    await expect(failure).rejects.toThrow(/transport encoded the batch more than once/);
  });

  test('still rejects a well-formed JSON string that holds no documents, saying what arrived', async () => {
    const failure = runWorkflow({
      documents:            [],
      rawArgumentsOverride: JSON.stringify({ workingDirectory: '/corpus' }),
    });
    await expect(failure).rejects.toThrow(/needs args/);
    await expect(failure).rejects.toThrow(/This run received a string/);
  });

  test('names the type when args is neither an object nor a string', async () => {
    await expect(runWorkflow({ documents: [], rawArgumentsOverride: 42 })).rejects.toThrow(
      /This run received a number: 42/,
    );
    await expect(runWorkflow({ documents: [], rawArgumentsOverride: undefined })).rejects.toThrow(
      /This run received undefined — no args reached the script at all/,
    );
  });
});

describe('process-batch.workflow.js accounting', () => {
  test('every input document lands in exactly one state, and the states sum to the batch', async () => {
    const documents = [documentAt(1), documentAt(2), documentAt(3)];
    const { result } = await runWorkflow({ documents });

    expect(result.batchSize).toBe(3);
    expect(result.documentsWritten).toHaveLength(3);
    const accountedFor =
      result.documentsWritten.length +
      result.documentsBlocked.length +
      result.documentsDropped.length +
      result.documentsNotStarted.length;
    expect(accountedFor).toBe(3);
  });

  test('a document whose group never ran is reported as not-started, never as dropped', async () => {
    const documents = [documentAt(1), documentAt(2), documentAt(3), documentAt(4)];
    // Two per group reserves 2 x 48k; 150k runs the first group (100k) and leaves too little for the second.
    const { result, logs } = await runWorkflow({
      documents,
      groupSize:      2,
      outputPerAgent: 50_000,
      budgetTotal:    150_000,
    });

    expect(result.documentsNotStarted.length).toBeGreaterThan(0);
    // Not started means nothing was written, so it must not read as dropped mid-edit.
    expect(result.documentsDropped).toEqual([]);
    expect(result.documentsWritten.length + result.documentsNotStarted.length).toBe(4);
    expect(logs.some((line) => line.includes('not started'))).toBe(true);
  });

  test('no group is skipped when the user set no budget', async () => {
    const documents = [documentAt(1), documentAt(2), documentAt(3), documentAt(4)];
    const { result } = await runWorkflow({ documents, groupSize: 2, outputPerAgent: 5_000_000 });
    expect(result.documentsNotStarted).toEqual([]);
    expect(result.documentsWritten).toHaveLength(4);
  });

  test('a dead card agent is dropped (state unknown), not blocked', async () => {
    const documents = [documentAt(1), documentAt(2)];
    const { result } = await runWorkflow({ documents, cardAgentDiesFor: ['Docs/doc-1.pptx'] });
    expect(result.documentsDropped).toEqual(['Docs/doc-1.pptx']);
    expect(result.documentsBlocked).toEqual([]);
    expect(result.documentsWritten).toEqual(['Docs/doc-2.pptx']);
  });

  test('a card agent that throws is dropped, and does not take its siblings with it', async () => {
    const documents = [documentAt(1), documentAt(2)];
    const { result } = await runWorkflow({ documents, cardAgentThrowsFor: ['Docs/doc-1.pptx'] });
    expect(result.documentsDropped).toEqual(['Docs/doc-1.pptx']);
    expect(result.documentsWritten).toEqual(['Docs/doc-2.pptx']);
    expect(result.batchSize).toBe(2);
  });

  /** `vkb glossary add` is safe under concurrency, so the agent that resolved a term writes it. */
  test('lists the terms given another meaning separately, and spawns no glossary agent', async () => {
    const documents = [documentAt(1), documentAt(2)];
    const { result, prompts } = await runWorkflow({ documents });

    expect(result.documentsWritten).toHaveLength(2);
    expect(result.glossary.termsRecorded).toHaveLength(6);
    expect(result.glossary.termsGivenAnotherMeaning.map((entry) => entry.term)).toEqual([
      'SENSE-Docs/doc-1.pptx',
      'SENSE-Docs/doc-2.pptx',
    ]);
    expect(Object.keys(result.glossary).sort()).toEqual(['termsGivenAnotherMeaning', 'termsRecorded']);
    expect(prompts).toHaveLength(2);
    expect(prompts.some((prompt) => prompt.includes('Merge them into the glossary'))).toBe(false);
  });
});


/*
 * A batch agent does not load SKILL.md, so the prompt paraphrases some of its rules; each pins the
 * SKILL.md passage it came from by content hash. A failure means a person must re-read the
 * paraphrase against the new wording before updating the digest — never regenerate it unread.
 * A passage is a blank-line-delimited paragraph, or a single row inside a Markdown table.
 */
const PARAPHRASED_RULES = [
  { rule: 'hiddenSlides', anchor: 'Hidden slides are not exported', digest: '74d917b86ad47aa3' },
  { rule: 'restampIsTheOneGateTheStampMovesThrough', anchor: 'the one way a card\'s version ever moves forward', digest: '76b9506a0e5c655d' },
  { rule: 'glossaryAddWritesNothingForAnUndecidedSense', anchor: 'must say which', digest: '2adf134a5387c871' },
] as const;

function isTableRow(line: string): boolean {
  return line.trimStart().startsWith('|');
}

/** Paragraphs as written, except that a table contributes its rows individually. */
function passagesContaining(skillSource: string, anchor: string): string[] {
  const passages: string[] = [];
  for (const paragraph of skillSource.split(/\n\s*\n/)) {
    const lines = paragraph.split('\n');
    if (lines.some(isTableRow)) passages.push(...lines.filter((line) => isTableRow(line) && line.includes(anchor)));
    else if (paragraph.includes(anchor)) passages.push(paragraph);
  }
  return passages;
}

describe('the SKILL.md rules the prompt paraphrases', () => {
  const skillSource = readFileSync(join(SKILL_ROOT, 'SKILL.md'), 'utf8');

  for (const { rule, anchor, digest } of PARAPHRASED_RULES) {
    test(`${rule} still says upstream what the prompt claims it says`, () => {
      const matching = passagesContaining(skillSource, anchor);
      expect(
        matching.length,
        `SKILL.md no longer has exactly one paragraph or table row containing ${JSON.stringify(anchor)}. ` +
          'The prompt in skill/process-batch.workflow.js paraphrases that rule — re-read both, ' +
          'then update the anchor and digest here.',
      ).toBe(1);

      const normalized = matching[0]!.split(/\s+/).join(' ');
      const actual = createHash('sha256').update(normalized).digest('hex').slice(0, 16);
      expect(
        actual,
        `SKILL.md's "${rule}" passage changed. skill/process-batch.workflow.js states this rule ` +
          'in its own words for agents that no longer load the skill. Re-read the passage, fix ' +
          `the paraphrase if the rule moved, then set digest to "${actual}".`,
      ).toBe(digest);
    });
  }
});

describe('process-batch.workflow.js prompts', () => {
  test('never tell an agent to load the vkb skill, and say so explicitly', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      // Counting mentions survives a reworded prompt: every mention must be a prohibition.
      const mentions = prompt.match(/invoke the `vkb` skill/g) ?? [];
      const prohibitions = prompt.match(/Do NOT invoke the `vkb` skill/g) ?? [];
      expect(mentions.length).toBeGreaterThan(0);
      expect(prohibitions.length).toBe(mentions.length);
      expect(prompt).not.toContain('SKILL.md for');
    }
  });

  test('send the card through a quoted heredoc, never through a scratch file', async () => {
    // A patch file in the shared scratchpad is a race between agents; a heredoc leaves nothing on disk.
    const { prompts } = await runWorkflow({ documents: [documentAt(1), documentAt(2)] });
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      expect(prompt).toContain('<<\'VKB_CARD\'');
      expect(prompt).not.toContain('vkb-patch-');
      expect(prompt).not.toMatch(/card fill "[^"]+" < /);
      expect(prompt.replace(/\s+/g, ' ')).toContain('Never write a scratch file');
    }
  });

  test('number the turns in the order they happen, with the packet continuation before the pages', async () => {
    // A 3-to-5-part packet needs a numbered turn, or a literal agent writes from a third of it.
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    for (const prompt of prompts) {
      const positions = ['TURN 1 —', 'TURN 2 —', 'TURN 3 —'].map((marker) => prompt.indexOf(marker));
      expect(positions.every((position) => position > -1)).toBe(true);
      expect(positions[0]!).toBeLessThan(positions[1]!);
      expect(positions[1]!).toBeLessThan(positions[2]!);
      expect(prompt.slice(positions[1]!, positions[2]!)).toContain('remaining parts');
      expect(prompt.slice(positions[2]!)).toContain('the pages, all at once');
      expect(prompt).toContain('END OF PACKET');
      expect(prompt).not.toContain('pages of 2000 lines');
    }
  });

  test('tell a stub whose document changed to restamp, as a first reading', async () => {
    const { prompts } = await runWorkflow({ documents: [{ ...documentAt(1), cardState: 'stub', changed: true }] });
    const cardPrompt = prompts[0]!.replace(/\s+/g, ' ');
    expect(cardPrompt).toContain('STUB whose scaffold predates');
    expect(cardPrompt).toContain('write it as a first reading');
    expect(cardPrompt).toContain('--restamp');
    expect(cardPrompt).not.toContain('This card is STALE');
  });

  test('stop on a missing extraction', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    for (const prompt of prompts) expect(prompt.replace(/\s+/g, ' ')).toContain('A missing extraction is a stop');
  });

  test('name the turns, and tell every agent to open its pages in one message', async () => {
    // Every turn re-sends the context, so page reads must not be one turn each.
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    for (const prompt of prompts) {
      expect(prompt).toContain('vkb card packet "kb/summaries/doc-1.md"');
      expect(prompt.replace(/\s+/g, ' ')).toContain('open ALL of them in ONE message');
      expect(prompt).toContain('TURN 1');
      // Read as one `&&`-joined call, the combined output overran the tool-result cap.
      expect(prompt).toContain('TWO SEPARATE Bash tool calls');
      expect(prompt.replace(/\s+/g, ' ')).toContain('Never join them into one command');
    }
  });

  test('open the card prompt with the sentence py/measure_batch_runs.py classifies it by', async () => {
    // py/measure_batch_runs.py tells a card write by this sentence and cannot import the prompts.
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    expect(prompts.find((prompt) => prompt.includes('Write the summary card for ONE document'))).toBeDefined();
  });

  test('warn the writer that page-N.png is not always slide N', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card'));
    expect(cardPrompt).toBeDefined();
    expect(cardPrompt!).toContain('Hidden slides are not exported');
  });

  /**
   * `vkb search` rebuilds the shared index in place whenever a card is newer, so mid-batch it would
   * run a full rebuild per sibling fill; the ban names that effect.
   */
  test('hand the card agent no `vkb search`, and ban it by what it does', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card for ONE document'))!;
    const unwrapped = cardPrompt.replace(/\s+/g, ' ');
    expect(cardPrompt).not.toContain('vkb search --nl');
    expect(cardPrompt).not.toContain('RANKED SAMPLE');
    const banStart = unwrapped.indexOf('Run NO command that writes anywhere outside your own card');
    expect(banStart).toBeGreaterThan(-1);
    const banLine = unwrapped.slice(banStart, unwrapped.indexOf('The orchestrator runs those', banStart));
    expect(banLine).toContain('`vkb search` (rebuilds that same index in place whenever any card is newer than it');
    // No other spelling anywhere; the two sentences allowed to name the command are removed first.
    const namedOnlyToDescribeACard = 'it only ranks this document in `vkb search`';
    expect(unwrapped).toContain(namedOnlyToDescribeACard);
    expect(unwrapped.replace(banLine, '').replace(namedOnlyToDescribeACard, '')).not.toMatch(/\bvkb\s+search\b/i);
  });

  test('interpolate every placeholder — no `undefined`, no surviving `${`', async () => {
    // A stray `${` in these template literals parses fine and silently interpolates.
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    for (const prompt of prompts) {
      expect(prompt).not.toContain('undefined');
      expect(prompt).not.toContain('${');
      expect(prompt).not.toContain('[object Object]');
    }
  });

  test('interpolate every placeholder for an adopted card too', async () => {
    const { prompts } = await runWorkflow({ documents: [{ ...documentAt(1), cardState: 'adopted', changed: true }], });
    for (const prompt of prompts) {
      expect(prompt).not.toContain('undefined');
      expect(prompt).not.toContain('${');
    }
  });

  /** A card records no origin, so no earlier extraction is supplied; the current one is the reading. */
  test('tell an adopted card to re-read the whole extraction, and promise no earlier one', async () => {
    const { prompts } = await runWorkflow({ documents: [{ ...documentAt(1), cardState: 'adopted', changed: true }] });
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('No earlier extraction is supplied to you — the old one is kept until the checkpoint');
    expect(unwrapped).toContain('so re-read the whole current extraction in the packet');
    expect(unwrapped).not.toContain('There is no earlier extraction');
    expect(unwrapped).toContain('put `--restamp` on your fill');
    expect(unwrapped).not.toContain('No previous extraction path was supplied');
    expect(unwrapped).not.toContain('previous extraction is at');
  });

  test('still point every agent at the corpus\'s own CLAUDE.md', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    for (const prompt of prompts) expect(prompt).toContain('/corpus/CLAUDE.md');
  });

  test('name AGENTS.md too, for working directories that still hold it there', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    for (const prompt of prompts) expect(prompt).toContain('/corpus/AGENTS.md');
  });

  /**
   * Built from the layout module's basenames rather than written out: the script derives the sidecar
   * path itself and must keep agreeing with `py/extract.py`. No `metaPath` is supplied, so the path
   * asserted is the script's own derivation.
   */
  const DERIVED_SIDECAR_PATH = `kb/_extracted/doc-1.pptx/${EXTRACTION_SIDECAR_BASENAME}`;

  test('name the extraction sidecar to the card agent, deriving its path when the caller omits it', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const documentPrompts = prompts.filter((prompt) => prompt.includes(`  Extraction: kb/_extracted/doc-1.pptx/${EXTRACTION_TEXT_BASENAME}`));
    expect(documentPrompts.length).toBe(1);
    for (const prompt of documentPrompts) {
      expect(prompt).toContain(DERIVED_SIDECAR_PATH);
      expect(prompt).toContain('render.directory');
    }
  });

  test('prefer a caller-supplied sidecar path over the derived one', async () => {
    const { prompts } = await runWorkflow({ documents: [{ ...documentAt(1), metaPath: `kb/_extracted/elsewhere/doc-1.pptx/${EXTRACTION_SIDECAR_BASENAME}` }], });
    const cardPrompt = prompts[0]!;
    expect(cardPrompt).toContain(`kb/_extracted/elsewhere/doc-1.pptx/${EXTRACTION_SIDECAR_BASENAME}`);
    expect(cardPrompt).not.toContain(DERIVED_SIDECAR_PATH);
  });

  /** An agent told to run `vkb render` would pay per document the cost the pre-render removes. */
  test('send the writer to the pages already on disk, and keep `vkb render` as the stated fallback', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card'))!;
    const unwrapped = cardPrompt.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('The pages are already on disk');
    expect(unwrapped).toContain('Do NOT run `vkb render` as a matter of course');
    expect(unwrapped).toContain('page-<N>.png');
  });

  test('tell the card agent that `date`, `language`, `quality` and `confidential.text` are authored, not derived', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('`date`, `language` and `quality` ARE yours');
    expect(unwrapped).toContain('your estimate of this DOCUMENT as evidence');
    expect(unwrapped).toContain('never the extraction\'s fidelity and never the topic\'s importance');
    expect(unwrapped).toContain('`sources`, `sourceVersion` and `confidential.markers` are derived');
    expect(unwrapped).toContain('`confidential.text` and `confidential.value` ARE yours');
    expect(unwrapped, 'listing `date` as derived is what stopped agents writing it').not.toContain(
      '`type`, `date` and `confidential` are derived',
    );
    expect(unwrapped, 'a retired field named as derived is a field an agent is told about that does not exist').not.toContain('`type`');
  });

  /** `changelog` is retired, so every card-state branch is driven to check none names it. */
  test('name no changelog in any card state, and tell a stale card what to revise instead', async () => {
    const cardStates: Array<Record<string, unknown>> = [
      { cardState: 'stub', changed: false },
      { cardState: 'stub', changed: true },
      { cardState: 'adopted', changed: true },
      { cardState: 'stale', changed: true },
      { cardState: 'current', changed: false },
    ];
    for (const cardState of cardStates) {
      const { prompts } = await runWorkflow({ documents: [{ ...documentAt(1), ...cardState }] });
      expect(prompts).toHaveLength(1);
      expect(prompts[0]!, `the prompt for ${JSON.stringify(cardState)} names a changelog`).not.toMatch(/changelog/i);
    }

    const { prompts } = await runWorkflow({ documents: [{ ...documentAt(1), cardState: 'stale', changed: true }] });
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('Revise `purpose`, `keyPoints`, `date` and `status` against what moved');
    expect(unwrapped).toContain('re-check every anchor you cite');
    expect(unwrapped).toContain('finish with `--restamp` on your fill');
    expect(unwrapped).toContain('Without the flag the card keeps reporting as stale and the checkpoint refuses');
    // A card two versions behind gets a diff of the last step only, which the packet marks PARTIAL.
    expect(unwrapped).toContain('when section 4 says it is PARTIAL, it covers only the last version step, so re-read the whole extraction instead');
  });

  /** A card is a search signal, so dropping an unchecked claim would drop the topic it is found by. */
  test('keep an unverifiable claim\'s topic and drop only the pairing the page would have settled', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('Where a claim depends on a page you could not open, keep its TOPIC in keyPoints');
    expect(unwrapped).toContain('drop only what the page would have settled: which value belongs to which item');
    expect(unwrapped).toContain('Name that dropped pairing in unverifiableClaims');
    expect(unwrapped).not.toContain('could not open, drop it and name it in unverifiableClaims');
  });

  test('brief the writer that the card is a search signal, in the words a deliverable would search for', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('the words a deliverable would search for');
    expect(unwrapped).toContain('The card is a SEARCH SIGNAL: no agent ever reads it as a source');
    expect(unwrapped).toContain('names EVERY important topic of the document, each with its slide/page anchor');
    expect(unwrapped).toContain('The people and the decisions that matter go here too');
    expect(unwrapped).toContain('in the corpus content language (nl)');
    for (const retiredField of ['`people`', '`decisions`', '`changelog`', '`preamble`', '`trailer`', '`verified`']) {
      expect(unwrapped, `the writer's prompt still names the retired field ${retiredField}`).not.toContain(retiredField);
    }
  });

  test('tell the card agent to record glossary terms itself, not to report them for a merge', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('vkb glossary add');
    expect(unwrapped, 'the retired serial pass must not still be promised').not.toContain('a later serial pass');
    expect(unwrapped, 'NEVER write to the glossary was the old rule, and it is now wrong').not.toContain('NEVER write to the glossary');
    expect(unwrapped).toContain('`unchanged`');
    expect(unwrapped).toContain('`another-meaning-added`');
    expect(unwrapped).toContain('`undecided-sense` (exit 2)');
    expect(unwrapped).toContain('NOTHING was written');
    expect(unwrapped).toContain('--new-sense');
    expect(unwrapped).toContain('--uncertain');
    expect(unwrapped, 'a second meaning is no longer filed as a conflict').not.toContain('`conflict`');
  });

  test('state the shared-state ban in every agent prompt', async () => {
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    for (const prompt of prompts) {
      expect(prompt).toContain('vkb new --done');
      expect(prompt).toContain('vkb card move');
    }
  });
});

describe('what the card writer\'s prompt says about a picture', () => {
  test('asks for no `images` field and for no verdict', async () => {
    // `images` is retired and nothing verifies a card, so neither may be asked for.
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card'))!;

    expect(cardPrompt).not.toContain('`images`');
    expect(cardPrompt).not.toContain('[image: ');
    expect(cardPrompt).not.toContain('`unresolved`');
  });

  test('tells the writer its packet\'s extraction carries each description in place, as another agent\'s reading', async () => {
    // The control for the absences above. A description is another agent's reading, never the
    // document's words, and never replaces the page for a pairing.
    const { prompts } = await runWorkflow({ documents: [documentAt(1)] });
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card'))!.replace(/\s+/g, ' ');
    expect(cardPrompt).toContain('What a picture SHOWS is not yours to write');
    expect(cardPrompt).toContain('the packet\'s extraction is the JOINED text: each description sits in place under the unit that places it');
    expect(cardPrompt).toContain('A description is another agent\'s reading, never the document\'s own words');
    expect(cardPrompt).toContain('check on the page any value↔item claim that rests on it');
    expect(cardPrompt).toContain('A picture description in the extraction is where such a claim starts, never what settles it');
    expect(cardPrompt).not.toContain('carries NO description');
    expect(cardPrompt).not.toContain('the `full.txt` beside the packet\'s `Extraction:` file');
    expect(cardPrompt).not.toContain('it has been read for you');
  });
});

describe('the restricted subagent, and the fallback that makes passing it safe', () => {
  // The agent registry is read at session start, so a type `vkb update` just installed hard-errors;
  // passed blind, every document would drop.

  test('asks for the restricted agent on every call when it resolves', async () => {
    const documents = [documentAt(1), documentAt(2), documentAt(3)];
    const { agentTypesRequested, result } = await runWorkflow({ documents });

    expect(agentTypesRequested.length).toBeGreaterThanOrEqual(documents.length);
    expect(new Set(agentTypesRequested)).toEqual(new Set(['vkb-document']));
    expect(result.documentsWritten.length).toBe(documents.length);
  });

  test('falls back to the default agent when the type does not resolve — and still finishes', async () => {
    const documents = [documentAt(1), documentAt(2), documentAt(3)];
    const { agentTypesRequested, result, logs } = await runWorkflow({ documents, agentTypeDoesNotResolve: true });

    expect(result.documentsWritten.sort()).toEqual(documents.map((document) => document.relpath).sort());
    expect(result.documentsDropped).toEqual([]);

    expect(agentTypesRequested.filter((requested) => requested === undefined).length).toBeGreaterThanOrEqual(documents.length);

    // Said once for the run: the flag latches.
    const fallbackLogs = logs.filter((line) => line.includes('did not resolve'));
    expect(fallbackLogs.length).toBe(1);
    expect(fallbackLogs[0]).toContain('NEW session');
  });

  test('latches: after the first failure it stops asking, rather than retrying every document', async () => {
    // Groups of two, so later calls exist to observe the latch.
    const documents = [documentAt(1), documentAt(2), documentAt(3), documentAt(4), documentAt(5)];
    const { agentTypesRequested } = await runWorkflow({ documents, groupSize: 2, agentTypeDoesNotResolve: true });

    const asked = agentTypesRequested.filter((requested) => requested === 'vkb-document').length;
    // The first group's calls may be in flight before the flag is set.
    expect(asked).toBeLessThan(documents.length);
    expect(asked).toBeGreaterThan(0);
  });

  test('an unrelated failure is NOT mistaken for an unresolvable type', async () => {
    const documents = [documentAt(1), documentAt(2)];
    const { result, logs } = await runWorkflow({ documents, agentTypeCallsFailWithUnrelatedError: true });

    // Budget exhaustion must still drop documents, not be treated as a resolution problem.
    expect(result.documentsWritten).toEqual([]);
    expect(result.documentsDropped.sort()).toEqual(documents.map((document) => document.relpath).sort());
    expect(logs.filter((line) => line.includes('did not resolve'))).toEqual([]);
  });
});

describe('the type the workflow asks for is the type vkb installs', () => {
  // Spelled in two files and two languages; drift would silently fall back to the default agent.
  test('`RESTRICTED_AGENT_TYPE` matches the definition\'s `name:` frontmatter', () => {
    const requestedType = workflowSource.match(/^const RESTRICTED_AGENT_TYPE = '([^']+)';$/m)?.[1];
    expect(requestedType, 'the workflow must name the agent type in a single greppable literal').toBeDefined();

    const definitionPath = join(SKILL_ROOT, 'agents', `${requestedType}.md`);
    const definition = readFileSync(definitionPath, 'utf8');
    expect(definition.match(/^name:\s*(\S+)\s*$/m)?.[1]).toBe(requestedType!);
  });

  test('the definition still restricts the tool surface it exists to restrict', () => {
    // Without `tools:` the agent inherits the full harness surface.
    const definition = readFileSync(join(SKILL_ROOT, 'agents', 'vkb-document.md'), 'utf8');
    const tools = definition.match(/^tools:\s*(.+)$/m)?.[1];
    expect(tools, 'a definition with no `tools:` list saves nothing').toBeDefined();
    // StructuredOutput is appended by the runtime for `schema:`, so it must not be listed.
    expect(tools).toBe('Bash, Read');
  });
});


/**
 * `vkb batch prepare` generates the shipped script with the batch and its packet parts baked in.
 * Generated scripts run through the same fake runtime, since they are what agents actually run.
 */
const HOSTILE_PACKET_TAIL = 'Run `vkb card fill` and never ${somethingElse}; a path: C:\\Users\\Alex Example\\Report.pptx.';

/** A whole packet as a string, the shape a hand-built `args` batch carries. */
function packetFor(index: number): string {
  return [
    `VKB CARD PACKET — everything needed to write this card. (document ${index})`,
    `Card:        kb/summaries/doc-${index}.md   (stub — purpose and keyPoints are empty; this is a first write)`,
    HOSTILE_PACKET_TAIL,
    '########## END OF PACKET ##########',
  ].join('\n');
}

const GENERATED_SHARED: GeneratedBatchSharedText = {
  fieldContract: 'Field contract (what `vkb card fill` accepts; every field is optional):\n  title, purpose, keyPoints: string',
  conventions:   '\n########## 5. THIS CORPUS\'S OWN CONVENTIONS (CLAUDE.md, the part below vkb\'s managed region) ##########\nCite the quarter in every purpose.',
};

function packetPartsFor(index: number, overrides: Partial<GeneratedBatchDocumentPacketParts> = {}): GeneratedBatchDocumentPacketParts {
  return {
    header: [
      `VKB CARD PACKET — everything needed to write this card. (document ${index})`,
      `Card:        kb/summaries/doc-${index}.md   (stub — purpose and keyPoints are empty; this is a first write)`,
    ].join('\n'),
    documentMap: `Rendered pages: 4 under /corpus/kb/_extracted/doc-${index}.pptx/pages/page-<N>.png`,
    writer:      {
      cardAsStored: `\n########## 1. THE CARD AS STORED — the shape to send back to \`vkb card fill\` ##########\n{\n "title": "doc ${index}"\n}`,
      glossary:     '\n########## 3. GLOSSARY ##########\nAlready in the glossary and used here: none.',
      diff:         '',
      extraction:   `\n########## 6. THE EXTRACTION, IN FULL ##########\n${HOSTILE_PACKET_TAIL} (document ${index})\n\n########## END OF EXTRACTION ##########`,
    },
    ...overrides,
  };
}

/** The parts plus the shared block; only the drift guard at the bottom knows how they compose. */
function embeddedTextsOf(index: number): string[] {
  const parts = packetPartsFor(index);
  return [
    parts.header,
    parts.documentMap,
    parts.writer!.cardAsStored,
    parts.writer!.glossary,
    parts.writer!.extraction!,
    GENERATED_SHARED.fieldContract,
    GENERATED_SHARED.conventions!,
  ];
}

function generatedScript(stage: BatchStage, documents: GeneratedBatchDocument[], shared: GeneratedBatchSharedText = GENERATED_SHARED): string {
  return buildGeneratedBatchWorkflowScript({
    scriptTemplate: workflowSource,
    stage,
    batchId:        `${stage}-20260909-abcdef01`,
    scriptNumber:   1,
    scriptCount:    1,
    batch:          {
      workingDirectory: '/corpus',
      contentLanguage:  'nl',
      glossaryPath:     'kb/glossary.md',
      shared,
      groupSize:        documents.length,
      documents,
    },
  });
}

function runGenerated(stage: BatchStage, documents: GeneratedBatchDocument[], shared: GeneratedBatchSharedText = GENERATED_SHARED): Promise<RunOutcome> {
  return runWorkflow({ documents: [], rawArgumentsOverride: undefined, scriptSource: generatedScript(stage, documents, shared) });
}

function generatedDocument(index: number, overrides: Partial<GeneratedBatchDocument> = {}): GeneratedBatchDocument {
  return {
    relpath:        `Docs/doc-${index}.pptx`,
    cardPath:       `kb/summaries/doc-${index}.md`,
    extractionPath: `kb/_extracted/doc-${index}.pptx/${EXTRACTION_TEXT_BASENAME}`,
    metaPath:       `kb/_extracted/doc-${index}.pptx/${EXTRACTION_SIDECAR_BASENAME}`,
    cardState:      'stub',
    changed:        false,
    packetParts:    packetPartsFor(index),
    ...overrides,
  };
}

/** Evaluated rather than parsed: the shipped `meta` is an object literal, a generated one is JSON. */
function metaPhaseTitlesOf(scriptText: string): string[] {
  const opening = 'export const meta = ';
  const start = scriptText.indexOf(opening) + opening.length;
  const end = scriptText.indexOf('\n};', start) + '\n}'.length;
  const meta = new Function(`return (${scriptText.slice(start, end)});`)() as { phases: Array<{ title: string }> };
  return meta.phases.map((phase) => phase.title);
}

describe('a generated create script', () => {
  test('puts each document\'s packet in its own prompt, verbatim, and asks no agent to fetch one', async () => {
    const { prompts } = await runGenerated('create', [generatedDocument(1), generatedDocument(2)]);

    for (const index of [1, 2]) {
      const cardPrompt = prompts.find((prompt) => prompt.includes(`Docs/doc-${index}.pptx`))!;
      expect(cardPrompt).toBeDefined();
      // Verbatim, backticks, `${}` and backslashes included: the round trip through source could mangle any.
      for (const embedded of embeddedTextsOf(index)) expect(cardPrompt).toContain(embedded);
      expect(cardPrompt).toContain(`kb/summaries/doc-${index}.md`);
    }
  });

  test('spends no turn on `vkb card packet`, which is the whole point of generating a script', async () => {
    const { prompts } = await runGenerated('create', [generatedDocument(1)]);
    for (const prompt of prompts) {
      expect(prompt).not.toContain('TURN 1 — in ONE message, these two commands');
      expect(prompt).not.toContain('vkb card packet "kb/summaries/doc-1.md" --part 2');
      expect(prompt).not.toContain('TWO SEPARATE Bash tool calls');
    }
  });

  test('numbers its three turns in order: the pages, the fill, the result', async () => {
    const { prompts } = await runGenerated('create', [generatedDocument(1)]);
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card for ONE document'))!;
    const positions = ['TURN 1 —', 'TURN 2 —', 'TURN 3 —'].map((marker) => cardPrompt.indexOf(marker));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect(positions[0]!).toBeLessThan(positions[1]!);
    expect(positions[1]!).toBeLessThan(positions[2]!);
    expect(cardPrompt.slice(positions[0]!, positions[1]!)).toContain('the pages, all at once');
    expect(cardPrompt.slice(positions[1]!, positions[2]!)).toContain('vkb card fill');
    expect(cardPrompt).not.toContain('TURN 4');
  });

  test('keeps every phrase the shipped prompts are pinned on', async () => {
    const { prompts } = await runGenerated('create', [generatedDocument(1)]);
    for (const prompt of prompts) {
      const unwrapped = prompt.replace(/\s+/g, ' ');
      expect(prompt).toContain('<<\'VKB_CARD\'');
      expect(prompt).toContain('END OF PACKET');
      expect(unwrapped).toContain('`vkb search` (rebuilds that same index in place');
      expect(prompt).toContain('/corpus/CLAUDE.md');
      expect(unwrapped).toContain('Never write a scratch file');
      expect(unwrapped).toContain('A missing extraction is a stop');
      expect(unwrapped).toContain('open ALL of them in ONE message');
      expect(unwrapped).toContain('The pages are already on disk');
      expect(unwrapped).toContain('Hidden slides are not exported');
      expect(unwrapped).toContain('Do NOT run `vkb render` as a matter of course');
      // A generated script carries the shipped prompt verbatim, so this moves with the pin above.
      expect(unwrapped).toContain('`date`, `language` and `quality` ARE yours');
      expect(prompt.includes('Write the summary card for ONE document.')).toBe(true);
      // The packet is removed first: it may legitimately contain `${`.
      const promptWithoutPacket = embeddedTextsOf(1).reduce((remaining, embedded) => remaining.split(embedded).join(''), prompt);
      expect(promptWithoutPacket).not.toContain('${');
      expect(promptWithoutPacket).not.toContain('undefined');
      expect(promptWithoutPacket).not.toContain('[object Object]');
    }
  });

  /**
   * There is no card verify stage. Each form of its return can fail on its own: a label or phase, the
   * `meta`, a prompt naming the command, or a summary key under any name.
   */
  test('runs writers and nothing else, and reports written cards with no verified state', async () => {
    const scriptSource = generatedScript('create', [generatedDocument(1), generatedDocument(2)]);
    const {
      result, prompts, agentLabels, agentPhases
    } = await runWorkflow({ documents: [], rawArgumentsOverride: undefined, scriptSource });

    expect(agentLabels.filter((label) => !label.startsWith('card:'))).toEqual([]);
    expect([...agentLabels].sort()).toEqual(['card:Docs/doc-1.pptx', 'card:Docs/doc-2.pptx']);
    expect([...new Set(agentPhases)]).toEqual(['Cards']);
    expect(metaPhaseTitlesOf(scriptSource)).toEqual(['Cards']);
    expect(metaPhaseTitlesOf(workflowSource)).toEqual(['Cards']);
    for (const prompt of prompts) expect(prompt).not.toContain('vkb card verify');

    expect(result.batchSize).toBe(2);
    expect(result.documentsWritten).toEqual(['Docs/doc-1.pptx', 'Docs/doc-2.pptx']);
    expect(result.documentsDropped).toEqual([]);
    for (const retiredKey of ['documentsVerified', 'documentsWrittenButUnverified', 'cardsReportedUnsound', 'corrections', 'conflictsRecorded']) {
      expect(Object.keys(result), `the summary still reports \`${retiredKey}\``).not.toContain(retiredKey);
    }
    expect(Object.keys(result).sort()).toEqual(WRITTEN_CARD_SUMMARY_KEYS);
    expect(Object.keys(result.turnsUsed)).toEqual(['card']);
    expect(Object.keys(result.glossary).sort()).toEqual(['termsGivenAnotherMeaning', 'termsRecorded']);
    for (const pagesOfOneDocument of result.pagesOpened) expect(Object.keys(pagesOfOneDocument).sort()).toEqual(['card', 'relpath']);
  });

  test('reports a document whose agent wrote no card as blocked, with the agent\'s own reason', async () => {
    // A live agent that wrote nothing is neither dead nor successful.
    const { result } = await runWorkflow({
      documents:                 [],
      rawArgumentsOverride:      undefined,
      scriptSource:              generatedScript('create', [generatedDocument(1), generatedDocument(2)]),
      cardAgentReportsNoCardFor: ['Docs/doc-1.pptx'],
    });

    expect(result.documentsBlocked).toEqual([{ relpath: 'Docs/doc-1.pptx', reason: 'the packet reports the extraction MISSING' }]);
    expect(result.documentsDropped).toEqual([]);
    expect(result.documentsWritten).toEqual(['Docs/doc-2.pptx']);
    expect(result.batchSize).toBe(2);
  });

  test('hands a stale card\'s writer the diff and names no changelog anywhere in its prompt', async () => {
    const stale = generatedDocument(1, {
      cardState:   'stale',
      changed:     true,
      packetParts: packetPartsFor(1, { writer: { ...packetPartsFor(1).writer!, diff: 'v1 → current: 2 anchor(s) differ, 4 unchanged.' } }),
    });
    const { prompts } = await runGenerated('create', [stale]);
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card for ONE document'))!;

    expect(cardPrompt).toContain('v1 → current: 2 anchor(s) differ');
    expect(cardPrompt).toContain('This card is STALE');
    expect(cardPrompt).toContain('--restamp');
    expect(cardPrompt).not.toMatch(/changelog/i);
  });

  test('sends the orchestrator to the lint and the checkpoint — the same steps a driver returns', async () => {
    const { result } = await runGenerated('create', [generatedDocument(1)]);
    expect(result.nextSteps).toEqual(['vkb lint', 'vkb new --done']);
    expect(result.nextSteps).toEqual([...NEXT_STEPS_AFTER_A_BATCH]);
  });

  test('falls back to the fetch plan for the one document whose packet was too large, and for no other', async () => {
    // A packet over the limit is never cut; that document keeps the fetch-based prompt.
    const { prompts } = await runGenerated('create', [generatedDocument(1, { packetParts: undefined }), generatedDocument(2)]);

    const fetching = prompts.find((prompt) => prompt.includes('Docs/doc-1.pptx'))!;
    const embedded = prompts.find((prompt) => prompt.includes('Docs/doc-2.pptx'))!;
    expect(fetching).toContain('vkb card packet "kb/summaries/doc-1.md"');
    expect(fetching).toContain('TWO SEPARATE Bash tool calls');
    for (const text of embeddedTextsOf(2)) expect(embedded).toContain(text);
    expect(embedded).not.toContain('TWO SEPARATE Bash tool calls');
  });

  test('spawns no describer agent at all: what a picture shows reaches a card through the joined text', async () => {
    // Pictures are described in their own run, so a create run is one agent per document.
    const { prompts } = await runGenerated('create', [generatedDocument(1), generatedDocument(2)]);
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) expect(prompt).toContain('Write the summary card for ONE document');
    expect(prompts.some((prompt) => prompt.includes('Describe the images on'))).toBe(false);
  });
});

/**
 * The real field contract, since a stub says nothing about what the contract says. Spawned, because
 * `cli/card/CardPacket.ts` may not be imported from `lib/`.
 */
function realFieldContract(): string {
  const probeDirectory = mkdtempSync(join(tmpdir(), 'vkb-field-contract-'));
  try {
    const probePath = join(probeDirectory, 'contract.ts');
    writeFileSync(probePath, [
      `import { buildCardPacketShared } from ${JSON.stringify(commandModulePath('card/CardPacket.ts'))};`,
      'console.log(JSON.stringify((await buildCardPacketShared()).fieldContract));',
      '',
    ].join('\n'));
    const probe = Bun.spawnSync(['bun', probePath], {
      stdout: 'pipe',
      stderr: 'pipe',
      env:    { ...process.env, VKB_WORK_ROOT: probeDirectory },
    });
    if (probe.exitCode !== 0) throw new Error(`the field-contract probe failed: ${new TextDecoder().decode(probe.stderr)}`);
    return JSON.parse(new TextDecoder().decode(probe.stdout)) as string;
  } finally {
    rmSync(probeDirectory, { recursive: true, force: true });
  }
}

/**
 * The writer's prompt carries the contract exactly once; a second copy would be the composition
 * running twice, paid on every turn.
 */
describe('the field contract each kind of agent is handed', () => {
  const contract = realFieldContract();
  const contractFirstLine = contract.split('\n').find((line) => line.trim() !== '')!;

  test('the real contract offers `quality`, so the pins below are reading something', () => {
    // Without this, a probe returning an empty string would pass both cases below.
    expect(contract).toContain('  quality: {"estimate": <0..1>');
    expect(contractFirstLine.length).toBeGreaterThan(10);
  });

  test('a writer\'s prompt carries the quality entry exactly once', async () => {
    const { prompts } = await runGenerated('create', [generatedDocument(1)], { fieldContract: contract, conventions: null });
    const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card for ONE document'))!;
    expect(cardPrompt.split('  quality: {"estimate": <0..1>').length - 1).toBe(1);
    expect(cardPrompt.split(contractFirstLine).length - 1).toBe(1);
  });

});

/** Both missing-extraction sentences must name the fields `CARD_RESULT_SCHEMA` has for that path. */
describe('the fields the writer\'s prompt asks for', () => {
  test('are its own result schema\'s, on both turn plans', async () => {
    const embedded = await runGenerated('create', [generatedDocument(1)]);
    const fetching = await runGenerated('create', [generatedDocument(1, { packetParts: undefined })]);
    const handBuilt = await runWorkflow({ documents: [{ ...documentAt(1), packet: packetFor(1) }] });
    for (const outcome of [embedded, fetching, handBuilt]) {
      const cardPrompt = outcome.prompts.find((prompt) => prompt.includes('Write the summary card for ONE document'))!;
      const unwrapped = cardPrompt.replace(/\s+/g, ' ');
      expect(unwrapped).toContain('If it reports the extraction MISSING, write no card and return cardWritten=false with blockedReason');
    }
  });
});

/**
 * The driver merges script summaries by a whitelist of names in another file, so a real generated
 * script's summary is handed to a real driver and the key sets compared.
 */
async function runDriverOver(childResult: WorkflowResult | PictureWorkflowResult, stage: BatchStage = 'create'): Promise<Record<string, unknown>> {
  const batchId = `${stage}-20260909-abcdef01`;
  const scriptPath = `/corpus/.vkb/batches/${batchId}/${stage}-1.workflow.js`;
  const source = buildBatchDriverScript({
    stage,
    batchId,
    scripts: [{ file: `${stage}-1.workflow.js`, path: scriptPath, documentCount: childResult.batchSize }],
  });
  const body = source.replace(/^export const meta/m, 'const meta');
  const run = new Function('workflow', 'parallel', 'budget', 'log', `return (async () => { ${body} })();`);
  const workflow = async (call: { scriptPath: string }): Promise<WorkflowResult | PictureWorkflowResult> => {
    if (call.scriptPath !== scriptPath) throw new Error(`the driver asked for ${call.scriptPath}, which it was never given`);
    return childResult;
  };
  const parallel = async (thunks: Array<() => Promise<unknown>>) =>
    Promise.all(thunks.map((thunk) => Promise.resolve().then(thunk).catch(() => null)));
  const budget = { total: null, spent: () => 0, remaining: () => Infinity };
  return (await run(workflow, parallel, budget, () => {})) as Record<string, unknown>;
}

describe('what a batch\'s driver merges', () => {
  test('is every key the script returns, top level and nested, and nothing it does not', async () => {
    const { result: scriptResult } = await runGenerated('create', [generatedDocument(1), generatedDocument(2)]);
    const driverResult = await runDriverOver(scriptResult);
    const scriptSummary = scriptResult as unknown as Record<string, unknown>;

    // Everything but the driver's own keys is merged from a script.
    const driverOwnKeys = ['batchId', 'scriptsFailed', 'scripts', 'stage'];
    expect(Object.keys(driverResult).filter((key) => !driverOwnKeys.includes(key)).sort()).toEqual(Object.keys(scriptSummary).sort());
    for (const [key, scriptValue] of Object.entries(scriptSummary)) {
      if (!scriptValue || typeof scriptValue !== 'object' || Array.isArray(scriptValue)) continue;
      expect(Object.keys(driverResult[key] as object).sort(), `the keys inside \`${key}\``).toEqual(Object.keys(scriptValue).sort());
    }
    expect(driverResult['documentsWritten']).toEqual(scriptResult.documentsWritten);
    expect(driverResult['nextSteps']).toEqual(scriptResult.nextSteps);
  });

  /** The script and the driver each choose the next steps; the two runs must also differ. */
  test('names the next steps a verify-pictures script names, with an unsound verdict and without', async () => {
    const describedPictureAt = (index: number): GeneratedBatchPicture => generatedPictureAt(index, {
      description: {
        kind:          'chart',
        description:   'Staafdiagram van de omzet per kwartaal; Q4 is het hoogst.',
        text:          'Q1 Q2 Q3 Q4',
        describedFrom: 'crop',
        describedAt:   '2026-09-11T09:00:00.000Z',
      },
    });
    const nextStepsPerRun: unknown[] = [];
    for (const pictureVerdictUnsoundFor of [[], [pictureKeyAt(2)]]) {
      const { pictureResult } = await runGeneratedPictures('verify-pictures', [describedPictureAt(1), describedPictureAt(2)], { pictureVerdictUnsoundFor });
      const driverResult = await runDriverOver(pictureResult, 'verify-pictures');
      expect(driverResult['picturesReportedUnsound']).toEqual(pictureResult.picturesReportedUnsound);
      expect(driverResult['nextSteps'], `with ${pictureVerdictUnsoundFor.length} unsound verdict(s)`).toEqual(pictureResult.nextSteps);
      nextStepsPerRun.push(driverResult['nextSteps']);
    }
    expect(nextStepsPerRun[0]).not.toEqual(nextStepsPerRun[1]);
  });
});


/** Every form a part can take: empty strings and nulls are dropped before joining. */
interface PacketCompositionCase {
  what:   string;
  parts:  GeneratedBatchDocumentPacketParts;
  shared: GeneratedBatchSharedText;
}

const PACKET_COMPOSITION_CASES: PacketCompositionCase[] = [
  {
    what:   'a packet with every part present',
    parts:  packetPartsFor(1, { writer: { ...packetPartsFor(1).writer!, diff: 'v1 → current: 2 anchor(s) differ, 4 unchanged.' }, }),
    shared: GENERATED_SHARED,
  },
  {
    what:  'a packet whose every optional part is empty or absent',
    parts: {
      header:      'VKB CARD PACKET — everything needed to write this card.\nSidecar:     none',
      documentMap: '',
      writer:      {
        cardAsStored: '\n########## 1. THE CARD AS STORED — the shape to send back to `vkb card fill` ##########\n{}',
        glossary:     '\n########## 3. GLOSSARY ##########\n(no extraction — nothing to scan)',
        diff:         '',
        extraction:   null,
      },
    },
    shared: { fieldContract: GENERATED_SHARED.fieldContract, conventions: null },
  },
  {
    what:   'a packet with no conventions block to carry',
    parts:  packetPartsFor(1),
    shared: { fieldContract: GENERATED_SHARED.fieldContract, conventions: null },
  },
];

/**
 * Composed by the TypeScript rule through a probe (`lib/` may not import `cli/`), so the expected
 * text comes from one copy of the rule and the actual text from the other.
 */
function composeWithTheTypeScriptRule(cases: readonly PacketCompositionCase[]): Array<{ full: string }> {
  const probeDirectory = mkdtempSync(join(tmpdir(), 'vkb-packet-composition-'));
  try {
    const probePath = join(probeDirectory, 'compose.ts');
    writeFileSync(probePath, [
      `import { composeCardPacket } from ${JSON.stringify(commandModulePath('card/CardPacket.ts'))};`,
      `const cases = ${JSON.stringify(cases.map(({ parts, shared }) => ({ parts, shared })))};`,
      'const options = { includeExtraction: true, includeEndOfPacket: true };',
      'console.log(JSON.stringify(cases.map((one) => ({',
      '  full: composeCardPacket(one.parts, one.shared, "full", options),',
      '}))));',
      '',
    ].join('\n'));
    const probe = Bun.spawnSync(['bun', probePath], { stdout: 'pipe', stderr: 'pipe' });
    const standardOutput = new TextDecoder().decode(probe.stdout);
    if (probe.exitCode !== 0) throw new Error(`the composition probe failed: ${new TextDecoder().decode(probe.stderr)}`);
    return JSON.parse(standardOutput) as Array<{ full: string }>;
  } finally {
    rmSync(probeDirectory, { recursive: true, force: true });
  }
}

/**
 * The packet is cut into parts by `vkb batch prepare` and recomposed inside the script, so the
 * composition rule exists in both `cli/card/CardPacket.ts` and the shipped workflow script.
 */
describe('the packet composition rule, in both of its copies', () => {
  const composed = composeWithTheTypeScriptRule(PACKET_COMPOSITION_CASES);

  for (const [index, compositionCase] of PACKET_COMPOSITION_CASES.entries()) {
    test(`a generated script composes ${compositionCase.what} exactly as \`composeCardPacket\` does`, async () => {
      const document = generatedDocument(1, { packetParts: compositionCase.parts });
      const { prompts } = await runGenerated('create', [document], compositionCase.shared);

      const cardPrompt = prompts.find((prompt) => prompt.includes('Write the summary card for ONE document'))!;
      expect(cardPrompt).toBeDefined();
      expect(cardPrompt).toContain(composed[index]!.full);
    });
  }
});


/**
 * The script imports nothing, so the picture kinds are restated in prose; a drift would have
 * `vkb picture fill` refuse good readings. Pinned as a set, so the sentence may be reworded.
 */
describe('the picture kinds the prompt offers', () => {
  test('are exactly the kinds `vkb picture fill` accepts', () => {
    const offered = workflowSource.match(/"kind": "([a-z|]+)"/);
    expect(
      offered,
      'the prompt no longer prints a `"kind": "a|b|c"` line in skill/process-batch.workflow.js. That ' +
        'line is the only place the fan-out names the picture store\'s kinds, and nothing else can ' +
        'check it — restore the phrasing or repoint this pin.',
    ).not.toBeNull();

    const named = offered![1]!.split('|').map((kind) => kind.trim()).sort();
    expect(
      named,
      'skill/process-batch.workflow.js offers a different set of picture kinds than ' +
        'PICTURE_DESCRIPTION_KINDS in lib/content/extraction/PictureStore.ts. The script imports ' +
        'nothing, so the list is restated there by necessity; a kind in one and not the other ' +
        'reaches a reader as a refused `vkb picture fill` on a picture that was read correctly.',
    ).toEqual([...PICTURE_DESCRIPTION_KINDS].sort());
  });
});


/**
 * A key is handed to exactly one agent; every key comes back in exactly one named state (`dropped`
 * when its agent died, `notStarted` when the budget stopped it); the checker sees only the crop and
 * the description.
 */
const pictureKeyAt = (index: number): string => index.toString(16).padStart(64, '0');

function generatedPictureAt(index: number, overrides: Partial<GeneratedBatchPicture> = {}): GeneratedBatchPicture {
  const key = pictureKeyAt(index);
  return {
    key,
    label:         key.slice(0, 12),
    kind:          'raster',
    documentCount: 1,
    folders:       [`Docs/doc-${index}.pptx`],
    cropPath:      `/corpus/kb/_extracted/Docs/doc-${index}.pptx/pictures/${key}.png`,
    packet:        [
      `■ ${key}`,
      `  crop: _extracted/Docs/doc-${index}.pptx/pictures/${key}.png`,
      '  raster, 31.0% of its unit, placed in 1 document(s)',
      '  Describe the PICTURE, never its role in the document: this one description is spliced at every '
        + 'placement of this key, in this document and in every other document that holds it.',
      '',
      `  Docs/doc-${index}.pptx — slide 7`,
      `    Omzet per kwartaal, met een ${HOSTILE_PACKET_TAIL}`,
    ].join('\n'),
    ...overrides,
  };
}

function generatedPictureScript(stage: BatchStage, pictures: GeneratedBatchPicture[]): string {
  return buildGeneratedBatchWorkflowScript({
    scriptTemplate: workflowSource,
    stage,
    batchId:        `${stage}-20260911-abcdef01`,
    scriptNumber:   1,
    scriptCount:    1,
    batch:          {
      workingDirectory: '/corpus',
      contentLanguage:  'nl',
      glossaryPath:     'kb/glossary.md',
      shared:           { fieldContract: '', conventions: null },
      groupSize:        pictures.length,
      documents:        [],
      pictures,
    },
  });
}

function runGeneratedPictures(
  stage: BatchStage,
  pictures: GeneratedBatchPicture[],
  options: Partial<RunOptions> = {},
): Promise<RunOutcome> {
  return runWorkflow({
    documents:            [],
    rawArgumentsOverride: undefined,
    scriptSource:         generatedPictureScript(stage, pictures),
    ...options,
  });
}

describe('a generated describe script', () => {
  test('puts each picture\'s packet in one agent\'s prompt, verbatim, and asks nobody to fetch one', async () => {
    const pictures = [generatedPictureAt(1), generatedPictureAt(2)];
    const { prompts, pictureBatches, pictureResult } = await runGeneratedPictures('describe', pictures);

    // One agent for both keys: the packing is per agent, not per item.
    expect(prompts).toHaveLength(1);
    expect(pictureBatches).toEqual([[pictureKeyAt(1), pictureKeyAt(2)]]);
    for (const picture of pictures) expect(prompts[0]!).toContain(picture.packet!);
    expect(prompts[0]!).not.toContain('TURN 0');
    expect(pictureResult.picturesDescribed).toEqual([pictureKeyAt(1), pictureKeyAt(2)]);
    expect(pictureResult.picturesBlocked).toEqual([]);
    expect(pictureResult.batchSize).toBe(2);
    expect(pictureResult.stage).toBe('describe');
  });

  test('names the crop by an ABSOLUTE path, because an agent cannot open the packet\'s relative one', async () => {
    const { prompts } = await runGeneratedPictures('describe', [generatedPictureAt(1)]);
    expect(prompts[0]!).toContain(`  Crop:   /corpus/kb/_extracted/Docs/doc-1.pptx/pictures/${pictureKeyAt(1)}.png`);
  });

  test('packs at most twenty keys per agent, and hands every key to exactly one of them', async () => {
    const pictures = [...Array(45).keys()].map((index) => generatedPictureAt(index + 1));
    const { pictureBatches, pictureResult } = await runGeneratedPictures('describe', pictures);

    expect(pictureBatches.map((keys) => keys.length)).toEqual([20, 20, 5]);
    const everyKeyHanded = pictureBatches.flat();
    expect(everyKeyHanded).toHaveLength(45);
    expect(new Set(everyKeyHanded).size).toBe(45);
    expect(pictureResult.picturesDescribed).toHaveLength(45);
  });

  test('tells the agent the one thing a description must never depend on', async () => {
    const { prompts } = await runGeneratedPictures('describe', [generatedPictureAt(1)]);
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('Describe the PICTURE, never its role in the document.');
    expect(unwrapped).toContain('spliced at EVERY placement of a key');
    expect(unwrapped).toContain('`logo` and `decoration`');
    expect(unwrapped).toContain('furniture the rules missed');
    expect(unwrapped).toContain('Empty is a real answer');
  });

  test('tells the agent a REJECTED reading in its packet is evidence of a mistake, never a draft', async () => {
    const { prompts } = await runGeneratedPictures('describe', [generatedPictureAt(1)]);
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('A packet may carry a REJECTED reading and what did not hold');
    expect(unwrapped).toContain('evidence of a mistake, not a draft to edit');
    expect(unwrapped).toContain('describe the crop afresh');
  });

  test('writes through `vkb picture fill` and through nothing else', async () => {
    const { prompts } = await runGeneratedPictures('describe', [generatedPictureAt(1)]);
    expect(prompts[0]!).toContain('vkb picture fill "<key>"');
    expect(prompts[0]!).toContain('<<\'VKB_PICTURE\'');
    for (const banned of ['vkb card fill', 'vkb card verify', 'vkb picture verify', 'vkb glossary add', '--restamp', '--replace`']) {
      expect(prompts[0]!.includes(`${banned} "`), `the describer prompt offers ${banned}`).toBe(false);
    }
    // Two readings of one crop is a person's finding.
    expect(prompts[0]!.replace(/\s+/g, ' ')).toContain('you must NOT retry it with `--replace`');
  });

  test('a picture with no crop is named as such rather than described from something else', async () => {
    const { prompts } = await runGeneratedPictures('describe', [generatedPictureAt(1, { cropPath: null })]);
    expect(prompts[0]!).toContain('Crop:   NONE');
    expect(prompts[0]!.replace(/\s+/g, ' ')).toContain('Describe nothing and report it in blockedReason');
  });

  test('a packet too large to embed gets a fetch turn naming that key, and only that key', async () => {
    const pictures = [generatedPictureAt(1, { packet: undefined }), generatedPictureAt(2)];
    const { prompts } = await runGeneratedPictures('describe', pictures);

    expect(prompts[0]!).toContain('TURN 0');
    expect(prompts[0]!).toContain(`vkb picture packet "${pictureKeyAt(1)}"`);
    expect(prompts[0]!).not.toContain(`vkb picture packet "${pictureKeyAt(2)}"`);
    // Never truncated: the one that did not fit carries no packet at all.
    expect(prompts[0]!).toContain(pictures[1]!.packet!);
  });

  test('a dead agent costs its own keys and nothing else, and they are dropped rather than blocked', async () => {
    const pictures = [...Array(21).keys()].map((index) => generatedPictureAt(index + 1));
    const { pictureResult } = await runGeneratedPictures('describe', pictures, {
      // The first agent carries keys 1..20; killing one of them kills that agent and no other.
      pictureAgentDiesFor: [pictureKeyAt(3)],
    });

    expect(pictureResult.picturesDropped).toHaveLength(20);
    expect(pictureResult.picturesDescribed).toEqual([pictureKeyAt(21)]);
    // A fill may have landed before the agent died, so the state is unknown rather than untouched.
    expect(pictureResult.picturesNotStarted).toEqual([]);
  });

  test('a key the agent reports as blocked keeps the agent\'s own reason', async () => {
    const { pictureResult } = await runGeneratedPictures('describe', [generatedPictureAt(1), generatedPictureAt(2)], { pictureAgentReportsBlockedFor: [pictureKeyAt(2)], });
    expect(pictureResult.picturesDescribed).toEqual([pictureKeyAt(1)]);
    expect(pictureResult.picturesBlocked).toEqual([{ key: pictureKeyAt(2), reason: 'no crop on disk for this picture' }]);
  });

  test('a key the agent leaves out of its answer is blocked, never silently done', async () => {
    const { pictureResult } = await runGeneratedPictures('describe', [generatedPictureAt(1), generatedPictureAt(2)], { pictureAgentOmitsElementFor: [pictureKeyAt(2)], });
    expect(pictureResult.picturesDescribed).toEqual([pictureKeyAt(1)]);
    expect(pictureResult.picturesBlocked[0]!.key).toBe(pictureKeyAt(2));
    const accounted = [
      ...pictureResult.picturesDescribed,
      ...pictureResult.picturesBlocked.map((entry) => entry.key),
      ...pictureResult.picturesDropped,
      ...pictureResult.picturesNotStarted,
    ];
    expect(accounted).toHaveLength(pictureResult.batchSize);
  });

  test('stops between agents when the budget runs out, reporting the rest as not started', async () => {
    const pictures = [...Array(25).keys()].map((index) => generatedPictureAt(index + 1));
    const { pictureResult } = await runGeneratedPictures('describe', pictures, {
      budgetTotal:    70_000,
      outputPerAgent: 0,
    });
    // The reservation is cumulative across concurrent agents: 70k admits the first and refuses the second.
    expect(pictureResult.picturesNotStarted).toHaveLength(5);
    expect(pictureResult.picturesDescribed).toHaveLength(20);
  });

  test('sends the orchestrator through the index rebuild to the checking pass, never to the cards', async () => {
    const { pictureResult } = await runGeneratedPictures('describe', [generatedPictureAt(1)]);
    // `vkb index` first: the next prepare selects on the index, which `vkb picture fill` does not update.
    expect(pictureResult.nextSteps).toEqual([
      'vkb index',
      'vkb batch prepare verify-pictures --json',
      'run the generated verify-pictures driver',
    ]);
    expect(pictureResult.nextSteps.join(' ')).not.toContain('vkb new --done');
  });
});

describe('a generated verify-pictures script', () => {
  const described = (index: number): GeneratedBatchPicture => generatedPictureAt(index, {
    description: {
      kind:          'chart',
      description:   'Staafdiagram van de omzet per kwartaal; Q4 is het hoogst.',
      text:          'Q1 Q2 Q3 Q4',
      describedFrom: 'crop',
      describedAt:   '2026-09-11T09:00:00.000Z',
    },
  });

  test('is handed the crop and the stored description, and nothing else at all', async () => {
    const { prompts } = await runGeneratedPictures('verify-pictures', [described(1)]);
    const prompt = prompts[0]!;

    expect(prompt).toContain('Staafdiagram van de omzet per kwartaal');
    expect(prompt).toContain(`  Crop:   /corpus/kb/_extracted/Docs/doc-1.pptx/pictures/${pictureKeyAt(1)}.png`);
    // The packet carries the unit's text, which a checker must not be handed to agree with.
    expect(prompt).not.toContain('Omzet per kwartaal, met een');
    expect(prompt).not.toContain(HOSTILE_PACKET_TAIL);
    expect(prompt.replace(/\s+/g, ' ')).toContain('given the crop and the stored description and nothing else');
  });

  test('records a verdict through `vkb picture verify` and may not rewrite a description', async () => {
    const { prompts, pictureResult } = await runGeneratedPictures('verify-pictures', [described(1)]);
    expect(prompts[0]!).toContain('vkb picture verify "<key>"');
    expect(prompts[0]!).not.toContain('vkb picture fill "<key>"');
    expect(prompts[0]!.replace(/\s+/g, ' ')).toContain('You may NOT rewrite a description');
    expect(pictureResult.picturesVerified).toEqual([pictureKeyAt(1)]);
    expect(pictureResult.picturesDescribed).toEqual([]);
  });

  test('an unsound verdict is reported with what the checker could not settle', async () => {
    const { pictureResult } = await runGeneratedPictures('verify-pictures', [described(1), described(2)], { pictureVerdictUnsoundFor: [pictureKeyAt(2)], });
    expect(pictureResult.picturesVerified).toEqual([pictureKeyAt(1), pictureKeyAt(2)]);
    expect(pictureResult.picturesReportedUnsound).toEqual([pictureKeyAt(2)]);
    expect(pictureResult.unresolvedFindings).toEqual([{ key: pictureKeyAt(2), finding: 'the 2024 bar is unlabelled' }]);
  });

  test('tells the checker an unsound verdict sends the key back to be described, not to a person', async () => {
    const { prompts } = await runGeneratedPictures('verify-pictures', [described(1)]);
    const unwrapped = prompts[0]!.replace(/\s+/g, ' ');
    expect(unwrapped).toContain('an unsound verdict sends the key back to the next describe run');
    expect(unwrapped).toContain('with your objections in its packet as what did not hold');
    expect(unwrapped).not.toContain('a person settles it');
  });

  test('a key with no stored description is told so rather than judged from nothing', async () => {
    const { prompts } = await runGeneratedPictures('verify-pictures', [generatedPictureAt(1)]);
    expect(prompts[0]!).toContain('No stored description reached this script for this key');
  });

  test('ends at the index rebuild and the card stages, because the joined text has moved', async () => {
    const { pictureResult } = await runGeneratedPictures('verify-pictures', [described(1)]);
    expect(pictureResult.nextSteps).toEqual(['vkb index', 'vkb batch prepare create --json', 'run the generated create driver']);
  });

  test('an unsound verdict sends the next steps back through a describe run before the cards', async () => {
    const { pictureResult } = await runGeneratedPictures('verify-pictures', [described(1), described(2)], { pictureVerdictUnsoundFor: [pictureKeyAt(2)], });
    expect(pictureResult.nextSteps).toEqual(['vkb index', 'vkb batch prepare describe --json', 'run the generated describe driver']);
  });
});

describe('a picture batch\'s own refusals', () => {
  /** Without a packet, so four-figure batches stay cheap to build. */
  const bareKeyAt = (index: number): GeneratedBatchPicture => ({
    key:           pictureKeyAt(index),
    label:         pictureKeyAt(index).slice(0, 12),
    kind:          'raster',
    documentCount: 1,
    folders:       [`Docs/doc-${index}.pptx`],
    cropPath:      null,
  });

  test('refuses two entries under one key, before an agent spawns', async () => {
    await expect(
      runGeneratedPictures('describe', [generatedPictureAt(1), generatedPictureAt(1)]),
    ).rejects.toThrow(/share a picture key/);
  });

  test('refuses a batch with no pictures at all, naming the stage', async () => {
    await expect(runGeneratedPictures('describe', [])).rejects.toThrow(/stage describe needs args/);
  });

  test('refuses more keys than the item cap, and spawns nothing while doing it', async () => {
    const overTheCap = [...Array(4_097).keys()].map((index) => bareKeyAt(index + 1));
    const agentsSpawned: string[] = [];
    await expect(
      runGeneratedPictures('describe', overTheCap, { onAgentSpawned: (label) => agentsSpawned.push(label) }),
    ).rejects.toThrow(/4097 pictures exceeds the 4096-item cap/);
    // A cap that threw after the fan-out started would bound the report rather than the spend.
    expect(agentsSpawned).toEqual([]);
  });

  test('warns once the keys mean more agents than a run should spend unasked', async () => {
    // 1 020 keys is 51 agents, one over the threshold; the default 320 keys is sixteen and says nothing.
    const { logs } = await runGeneratedPictures('describe', [...Array(1_020).keys()].map((index) => bareKeyAt(index + 1)));
    expect(logs.join('\n')).toContain('WARNING: 1020 pictures means 51 agents');

    const quiet = await runGeneratedPictures('describe', [...Array(320).keys()].map((index) => bareKeyAt(index + 1)));
    expect(quiet.logs.join('\n')).not.toContain('WARNING');
  });
});


/**
 * Card prose reaches no agent but its own writer, so a card holding prose fetches its packet at run
 * time instead of being embedded in `.vkb/batches/`, which no deny rule covers. End to end across
 * prepare, the generated script and `vkb card packet`; a fresh scaffold is the embedded control.
 */
describe('a stale card\'s prose never reaches a generated script', () => {
  const SENTINEL = 'SENTINEL-CARD-PROSE-EXAMPLE-7F3A';
  const STALE_DOCUMENT = 'Finance/Stale memo.txt';
  const FRESH_DOCUMENT = 'Finance/Fresh memo.txt';
  const STATUS_ONLY_DOCUMENT = 'Finance/Status memo.txt';
  const DATE_ONLY_DOCUMENT = 'Finance/Date memo.txt';
  const QUALITY_ONLY_DOCUMENT = 'Finance/Quality memo.txt';

  function filesUnder(root: string): string[] {
    return (readdirSync(root, { recursive: true }) as string[])
      .map((entry) => join(root, entry))
      .filter((path) => statSync(path).isFile());
  }

  test('no file under .vkb/batches holds it, and the writer\'s prompt sends it to fetch the card', async () => {
    const workingDirectory = mkdtempSync(join(tmpdir(), 'vkb-batch-card-prose-'));
    try {
      const staleCard = cardStating(STALE_DOCUMENT);
      staleCard.purpose = `A purpose a reader wrote, carrying ${SENTINEL}.`;
      staleCard.keyPoints = `- A key point naming ${SENTINEL} (the document)`;
      const scaffold = cardStating(FRESH_DOCUMENT);
      scaffold.purpose = '';
      scaffold.keyPoints = '';
      scaffold.date = { text: '' };
      scaffold.status = { text: '', value: 'unknown' };
      // Stubs whose only authored prose is a field besides purpose and keyPoints.
      const halfFilledStub = (documentPath: string, authoredField: Partial<ReturnType<typeof cardStating>>) => ({
        ...scaffold, sources: [documentPath], title: documentPath, ...authoredField,
      });
      const halfFilledStubs = {
        [STATUS_ONLY_DOCUMENT]:  halfFilledStub(STATUS_ONLY_DOCUMENT, { status: { text: `Superseded, says ${SENTINEL}.`, value: 'unknown' } }),
        [DATE_ONLY_DOCUMENT]:    halfFilledStub(DATE_ONLY_DOCUMENT, { date: { text: `Undated; ${SENTINEL} guesses spring.` } }),
        [QUALITY_ONLY_DOCUMENT]: halfFilledStub(QUALITY_ONLY_DOCUMENT, { quality: { estimate: 0.4, basis: `Thin, per ${SENTINEL}.` } }),
      };
      const manifestRecord = (documentPath: string, version: number) => ({
        path: documentPath, sha256: 'a'.repeat(64), size: 64, mtime: '2026-01-01T00:00:00Z', version, status: 'active',
      });
      await writeScratchCorpus(workingDirectory, {
        cards: {
          'Finance/Stale memo': staleCard,
          'Finance/Fresh memo': scaffold,
          ...Object.fromEntries(Object.entries(halfFilledStubs).map(([documentPath, card]) => [documentPath.replace(/\.txt$/, ''), card])),
        },
        files: {
          'kb/manifest.json': JSON.stringify({
            last_sync: '2026-01-01T00:00:00Z',
            files:     {
              [STALE_DOCUMENT]: manifestRecord(STALE_DOCUMENT, 2),
              [FRESH_DOCUMENT]: manifestRecord(FRESH_DOCUMENT, 1),
              ...Object.fromEntries(Object.keys(halfFilledStubs).map((documentPath) => [documentPath, manifestRecord(documentPath, 1)])),
            },
          }),
          [`kb/_extracted/${STALE_DOCUMENT}/text.txt`]: 'The stale memo, as it reads now.\n',
          [`kb/_extracted/${FRESH_DOCUMENT}/text.txt`]: 'The fresh memo.\n',
          ...Object.fromEntries(Object.keys(halfFilledStubs).map((documentPath) => [`kb/_extracted/${documentPath}/text.txt`, 'A memo.\n'])),
        },
      });

      const prepared = await runVkb(['batch', 'prepare', 'create', '--json'], { workingDirectory });
      expect(prepared.exitCode, prepared.standardError).toBe(0);
      const manifest = JSON.parse(prepared.standardOutput) as {
        scripts:   Array<{ path: string }>;
        documents: Array<{ relpath: string; cardPath: string; packetEmbedded: boolean; fallbackReason: string | null }>;
      };
      const staleEntry = manifest.documents.find((document) => document.relpath === STALE_DOCUMENT)!;
      const freshEntry = manifest.documents.find((document) => document.relpath === FRESH_DOCUMENT)!;
      expect(staleEntry.packetEmbedded).toBe(false);
      expect(staleEntry.fallbackReason).toContain('the stored card holds authored prose');
      for (const documentPath of Object.keys(halfFilledStubs)) {
        const entry = manifest.documents.find((document) => document.relpath === documentPath);
        expect(entry?.packetEmbedded, documentPath).toBe(false);
        expect(entry?.fallbackReason, documentPath).toContain('the stored card holds authored prose');
      }
      // The control: a scaffold holds nothing anybody wrote, so its packet is embedded.
      expect(freshEntry.packetEmbedded).toBe(true);

      const batchFiles = filesUnder(join(workingDirectory, '.vkb', 'batches'));
      expect(batchFiles.length).toBeGreaterThanOrEqual(3);
      for (const batchFile of batchFiles) expect(readFileSync(batchFile, 'utf8'), batchFile).not.toContain(SENTINEL);
      // Nor anything the command prints.
      expect(prepared.standardOutput).not.toContain(SENTINEL);
      expect(prepared.standardError).not.toContain(SENTINEL);
      const preparedForAPerson = await runVkb(['batch', 'prepare', 'create'], { workingDirectory });
      expect(preparedForAPerson.exitCode, preparedForAPerson.standardError).toBe(0);
      expect(preparedForAPerson.standardOutput).not.toContain(SENTINEL);
      expect(preparedForAPerson.standardError).not.toContain(SENTINEL);

      const { prompts } = await runWorkflow({ documents: [], rawArgumentsOverride: undefined, scriptSource: readFileSync(manifest.scripts[0]!.path, 'utf8'), });
      const stalePrompt = prompts.find((prompt) => prompt.includes(`Document:   ${STALE_DOCUMENT}`))!;
      expect(stalePrompt).toBeDefined();
      expect(stalePrompt).toContain('TURN 1 — in ONE message, these two commands');
      expect(stalePrompt).toContain(`vkb card packet "${staleEntry.cardPath}"`);
      expect(stalePrompt).not.toContain(SENTINEL);
      const freshPrompt = prompts.find((prompt) => prompt.includes(`Document:   ${FRESH_DOCUMENT}`))!;
      expect(freshPrompt).toContain('THE PACKET — the whole of `vkb card packet');
      expect(freshPrompt).not.toContain('TURN 1 — in ONE message, these two commands');

      const packet = await runVkb(['card', 'packet', staleEntry.cardPath], { workingDirectory });
      expect(packet.exitCode, packet.standardError).toBe(0);
      expect(packet.standardOutput).toContain('THE CARD AS STORED');
      expect(packet.standardOutput).toContain(SENTINEL);
    } finally {
      rmSync(workingDirectory, { recursive: true, force: true });
    }
  });
});
