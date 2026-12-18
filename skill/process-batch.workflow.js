// vkb:batch-header — `vkb batch prepare` REPLACES everything between this line and the
// `vkb:batch-header-end` line below, and nothing else in this file. The block is data: the `meta`
// that names the run, and the batch it runs on. Everything after it — the prompts, the schemas, the
// pipeline, the accounting — is the same code in the shipped script and in every generated one, so
// there is exactly one copy of the prompts in the tool and a generated script cannot drift from it.
//
// There are three stages, and every script runs exactly one: `describe` writes what each picture
// shows, `verify-pictures` checks those descriptions against the crops, and `create` writes each
// card. Cards are search signals rather than sources, so nothing verifies a card afterwards — only
// a picture has a second pass.
//
// In THIS file, the shipped fallback, the block says "the card stage, batch unknown": the batch then
// arrives through `args`, and each agent fetches its own packet with `vkb card packet`. A generated
// script names one stage and carries its items WITH THEIR PACKETS ALREADY IN THEM, which is the
// point of generating one — a packet in the prompt costs the agent no turn and cannot overrun the
// ~30 KB a tool result carries inline.
export const meta = {
  name: 'vkb-process-batch',
  description: 'Write the summary card for each document of a batch of pending vkb documents, one opus agent per document',
  whenToUse: 'After `vkb new` has produced a worklist of four or more pending documents (the user syncs; you never do). Pass the worklist as args; the orchestrator still runs lint and the checkpoint itself. `vkb batch prepare` generates a faster version of this script with every packet already embedded.',
  phases: [
    { title: 'Cards', detail: 'one agent per document: one packet read, the pages at once, one fill', model: 'opus' },
  ],
};

// Which stage this script runs. Three of them, plus the shipped script's own 'both'.
//
// The CARD stage takes a batch of documents: 'create' (write each card), and the shipped fallback
// 'both', which is that same work under the name this file carried when a verify pass still followed
// it. Nothing verifies a card any more — a card is a search signal that ranks its document and never
// a source anybody cites — so there is no second card stage for a header to choose.
//
// The PICTURE stages take a batch of picture KEYS: 'describe' (look at the crop and write what it
// shows) and 'verify-pictures' (check a stored description against that same crop). They are two
// commands because the verifier's packet is built around the description as `vkb picture fill`
// stored it, and it is a second opinion only because a different agent produced it. The unit of work
// is the key rather than the document because one chart pasted into three decks is ONE description,
// stored in all three folders — two agents handed one key would leave the corpus holding both their
// readings, which `vkb picture fill` refuses at exit 2 rather than resolving.
const STAGE = 'both';

// The batch, baked in by `vkb batch prepare`. Null here: the shipped script reads its batch from
// `args`, which is what the whole transport-tolerance section below exists for.
const EMBEDDED_BATCH = null;
// vkb:batch-header-end

// The batch this run processes, built by the caller from `vkb new`:
//
//   {
//     workingDirectory: '/path/to/corpus',
//     contentLanguage:  'nl',                       // corpus content_language, from .vkb/config.json
//     glossaryPath:     'kb/GLOSSARY.md',           // <kb_dir>/<glossary_file>
//     groupSize: 16,                                // optional; documents per budget checkpoint
//     shared: { fieldContract: '…', conventions: '…' },  // generated scripts only; see below
//     documents: [
//       {
//         relpath:        'Finance/Jaarverslag jaar.pptx',
//         cardPath:       'kb/summaries/Finance/Jaarverslag jaar.json',  // EXACTLY as `vkb new` printed it
//         extractionPath: 'kb/_extracted/Finance/Jaarverslag jaar.pptx/text.txt',
//         metaPath:       '…/Jaarverslag jaar.pptx/meta.json',  // optional; derived when omitted
//         cardState:      'stub',                   // 'stub' | 'stale' | 'adopted'
//         changed:        false,                    // true => the document moved on: its fill carries --restamp
//         packetParts: { header, documentMap, writer },  // generated scripts only
//         packet: '<the whole of `vkb card packet`>',    // a hand-built batch may carry one instead
//       },
//     ],
//   }
//
// A PICTURE batch carries `pictures` instead of `documents`, and nothing else changes:
//
//   {
//     workingDirectory: '/path/to/corpus',
//     contentLanguage:  'nl',
//     groupSize: 320,
//     pictures: [
//       {
//         key:           '<the 64-character sha256 a sidecar\'s pictureRecords state>',
//         label:         'ab12c3d4e5f6',        // the twelve-hex label the join and the index name it by
//         kind:          'raster',              // what the DOCUMENT stores, not what the picture is of
//         documentCount: 3,
//         folders:       ['Finance/Deck.pptx'], // reported, never addressed
//         cropPath:      '/abs/path/pictures/<key>.png',   // null when no crop was ever cut
//         packet:        '<the whole of `vkb picture packet "<key>"`>',  // absent => the agent fetches it
//         description:   { kind, description, text, describedFrom, describedAt },  // verify-pictures only
//       },
//     ],
//   }
//
// Without an embedded packet (or with one too large to embed) a prompt falls back to fetching it.
// A document with no card is scaffolded by the orchestrator first, so there is no 'missing'
// cardState. PRECONDITION: every document is in scope; a script cannot read `.vkb/labels.json`, and
// `vkb new` already resolves it.

// `args` may arrive JSON-encoded as a string rather than as the object passed, so both shapes are
// accepted, and every failure says what actually arrived.
const ARGUMENT_PREVIEW_CHARACTER_LIMIT = 200;

// Bound on JSON-string unwrapping; more than one layer is pathological.
const MAXIMUM_ARGUMENT_DECODE_DEPTH = 4;

function previewOfNonStringArgument(rawArgument) {
  // A circular object throws and a function or symbol stringifies to `undefined`.
  try {
    const jsonPreview = JSON.stringify(rawArgument);
    if (typeof jsonPreview === 'string') return jsonPreview;
  } catch (stringifyError) {
    // Fall through to the String() fallback below.
  }
  // `String()` can throw too (null-prototype objects, BigInt, hostile Proxies), and this is the error path.
  try {
    return String(rawArgument);
  } catch (conversionError) {
    return 'a value that cannot be described';
  }
}

function truncateToPreviewLimit(preview) {
  // Cut by code point, so the preview never ends in a lone surrogate.
  const previewCodePoints = Array.from(preview);
  if (previewCodePoints.length <= ARGUMENT_PREVIEW_CHARACTER_LIMIT) return preview;
  return (
    `${previewCodePoints.slice(0, ARGUMENT_PREVIEW_CHARACTER_LIMIT).join('')}` +
    `… (${previewCodePoints.length} characters in total)`
  );
}

function describeReceivedArgument(rawArgument) {
  if (rawArgument === null) return 'received null';
  if (rawArgument === undefined) return 'received undefined — no args reached the script at all';
  const receivedType = typeof rawArgument;
  const preview = receivedType === 'string' ? rawArgument : previewOfNonStringArgument(rawArgument);
  return `received a ${receivedType}: ${truncateToPreviewLimit(preview)}`;
}

// A BOM is illegal in JSON; drop it rather than report an invisible character.
function stripByteOrderMark(text) {
  return text.replace(/^\uFEFF/, '');
}

function parseBatchArgument(rawArgument) {
  if (typeof rawArgument !== 'string') return rawArgument;
  let parsedValue;
  try {
    parsedValue = JSON.parse(stripByteOrderMark(rawArgument));
  } catch (parseError) {
    throw new Error(
      `args arrived as a string rather than as an object, and that string is not valid JSON ` +
        `(${parseError.message}). The likeliest cause is the args transport encoding the batch on ` +
        `the way in, not a malformed worklist — check what was sent before rebuilding it. ` +
        `${describeReceivedArgument(rawArgument)}`,
    );
  }

  // Encoded twice: unwrap the remaining layers, bounded.
  let decodeDepth = 1;
  while (typeof parsedValue === 'string' && decodeDepth < MAXIMUM_ARGUMENT_DECODE_DEPTH) {
    let nextParsedValue;
    try {
      nextParsedValue = JSON.parse(stripByteOrderMark(parsedValue));
    } catch (nestedParseError) {
      // The inner string is not JSON; report it as a string.
      break;
    }
    parsedValue = nextParsedValue;
    decodeDepth += 1;
  }

  if (typeof parsedValue === 'string') {
    throw new Error(
      `args arrived as a string that decoded to ANOTHER string rather than to a batch, after ` +
        `${decodeDepth} JSON decode(s) — the args transport encoded the batch more than once. ` +
        `Nothing here is wrong with the worklist; send the batch object itself, or a single JSON ` +
        `encoding of it. The decoded string was: ${truncateToPreviewLimit(parsedValue)}`,
    );
  }
  return parsedValue;
}

// A generated script's batch is written into the file, so no transport decoding applies.
const batch = EMBEDDED_BATCH === null ? parseBatchArgument(args) : EMBEDDED_BATCH;

// Reading a property can throw (getters, Proxy traps); a throw means no usable `documents`.
function readDocumentsProperty(candidateBatch) {
  if (!candidateBatch || typeof candidateBatch !== 'object') return undefined;
  try {
    return candidateBatch.documents;
  } catch (propertyAccessError) {
    return undefined;
  }
}

/** True for the two stages whose items are picture keys rather than documents. */
const RUNS_ON_PICTURES = STAGE === 'describe' || STAGE === 'verify-pictures';

const batchDocuments = RUNS_ON_PICTURES ? [] : readDocumentsProperty(batch);
// A picture batch's items, read on the same defensive terms as `readDocumentsProperty`.
const batchPictures = RUNS_ON_PICTURES
  ? (() => {
    if (!batch || typeof batch !== 'object') return undefined;
    try {
      return batch.pictures;
    } catch (propertyAccessError) {
      return undefined;
    }
  })()
  : [];

if (RUNS_ON_PICTURES) {
  if (!batch || !Array.isArray(batchPictures) || batchPictures.length === 0) {
    throw new Error(
      `vkb-process-batch on stage ${STAGE} needs args: { workingDirectory, contentLanguage, pictures: [...] }. ` +
        'Build pictures from `vkb new --json` — one entry per KEY, never per document, since one picture in three ' +
        `decks is one description. This run ${describeReceivedArgument(args)}`,
    );
  }
  const malformedPictures = batchPictures.filter((picture) => !picture || typeof picture !== 'object' || typeof picture.key !== 'string' || !picture.key);
  if (malformedPictures.length > 0) {
    throw new Error(
      `Every picture needs a key. ${malformedPictures.length} of ${batchPictures.length} entr(y/ies) incomplete.`,
    );
  }
  // Two agents on one key would store two readings of one picture.
  const duplicateKeys = batchPictures.map((picture) => picture.key).filter((key, index, allKeys) => allKeys.indexOf(key) !== index);
  if (duplicateKeys.length > 0) {
    throw new Error(
      'Two or more entries share a picture key, which would put two agents on one crop and leave the corpus holding ' +
        `both their readings: ${[...new Set(duplicateKeys)].join(', ')}. A key is handed to exactly one agent.`,
    );
  }
} else if (!batch || !Array.isArray(batchDocuments) || batchDocuments.length === 0) {
  throw new Error(
    'vkb-process-batch needs args: { workingDirectory, contentLanguage, glossaryPath, documents: [...] }. ' +
      'Build documents from `vkb new` — one entry per pending document, using the card path vkb printed. ' +
      `This run ${describeReceivedArgument(args)}`,
  );
}

// The corpus-wide packet half, read defensively; a hand-built batch has none.
function readSharedProperty(candidateBatch) {
  try {
    const shared = candidateBatch.shared;
    if (shared && typeof shared === 'object') return shared;
  } catch (propertyAccessError) {
    // Fall through to the empty block below.
  }
  return null;
}

const batchSharedText = readSharedProperty(batch) ?? { fieldContract: '', conventions: null };

// Shape first, then duplicates, so a null entry or missing paths give a usable message.
const malformedDocuments = (RUNS_ON_PICTURES ? [] : batch.documents).filter(
  (document) =>
    !document ||
    typeof document !== 'object' ||
    !document.relpath ||
    !document.cardPath ||
    !document.extractionPath,
);
if (malformedDocuments.length > 0) {
  throw new Error(
    `Every document needs relpath, cardPath and extractionPath. ` +
      `${malformedDocuments.length} of ${batch.documents.length} entr(y/ies) incomplete: ` +
      `${malformedDocuments.map((document) => document?.relpath || '<unnamed>').join(', ')}.`,
  );
}

// Two agents on one card file would corrupt it.
const duplicateCardPaths = (RUNS_ON_PICTURES ? [] : batch.documents)
  .map((document) => document.cardPath)
  .filter((cardPath, index, allCardPaths) => allCardPaths.indexOf(cardPath) !== index);
if (duplicateCardPaths.length > 0) {
  throw new Error(
    `Two or more documents share a card path, which would put two agents on one file: ` +
      `${[...new Set(duplicateCardPaths)].join(', ')}. Re-read the paths from \`vkb new\`.`,
  );
}

/** Keys per describer agent: enough reads to outweigh the agent's fixed onboarding cost. */
const PICTURES_PER_DESCRIBER = 20;

// One opus agent per document is expensive; 4096 is the runtime's own per-call cap.
const PIPELINE_ITEM_CAP = 4096;
const COST_REVIEW_THRESHOLD = 50;
if (!RUNS_ON_PICTURES) {
  if (batch.documents.length > PIPELINE_ITEM_CAP) {
    throw new Error(
      `${batch.documents.length} documents exceeds the ${PIPELINE_ITEM_CAP}-item cap for one fan-out. ` +
        `Process the batch in chunks — any subset of processed cards compiles and checks clean, so ` +
        `chunking costs nothing but the extra runs.`,
    );
  }
  if (batch.documents.length > COST_REVIEW_THRESHOLD) {
    log(
      `WARNING: ${batch.documents.length} documents means ${batch.documents.length} card agents, all on opus. ` +
        `Consider chunking into runs of ~${COST_REVIEW_THRESHOLD}.`,
    );
  }
} else {
  // The same bounds for picture batches: the cap counts items, the cost line counts agents.
  const describerCount = Math.ceil(batchPictures.length / PICTURES_PER_DESCRIBER);
  if (batchPictures.length > PIPELINE_ITEM_CAP) {
    throw new Error(
      `${batchPictures.length} pictures exceeds the ${PIPELINE_ITEM_CAP}-item cap for one fan-out. ` +
        `Process the batch in chunks — a description is written per key and stands on its own, so ` +
        `chunking costs nothing but the extra runs.`,
    );
  }
  if (describerCount > COST_REVIEW_THRESHOLD) {
    log(
      `WARNING: ${batchPictures.length} pictures means ${describerCount} agents of up to ` +
        `${PICTURES_PER_DESCRIBER} key(s) each, all on opus. Consider chunking into runs of ` +
        `~${COST_REVIEW_THRESHOLD * PICTURES_PER_DESCRIBER}.`,
    );
  }
}

const workingDirectory = batch.workingDirectory;
const contentLanguage = batch.contentLanguage || 'the corpus content_language in .vkb/config.json';
const glossaryPath = batch.glossaryPath || '<kb_dir>/<glossary_file>';

// The ban list is stated by effect. `vkb search` looks like a read but rebuilds the shared index
// whenever a sibling's card is newer.
const SHARED_STATE_COMMANDS = [
  '`vkb sync` (mutates the mirror mid-batch)',
  '`vkb new --done` (checkpoints work you cannot see)',
  '`vkb index` (rebuilds the shared search index while siblings are still writing cards)',
  '`vkb search` (rebuilds that same index in place whenever any card is newer than it — after a sibling\'s fill, every search is a full rebuild)',
  '`vkb card move` (moves other documents\' cards)',
  '`vkb update`, `vkb config set` (reconfigure the working directory)',
  'anything with `--force`',
].join(', ');

const CARD_HEREDOC_MARKER = 'VKB_CARD';

/** The prompt preamble every card agent is handed. Re-read every turn, so kept short. */
function buildGroundRules() {
  const siblingWarning = 'You are one agent in a parallel batch; other agents are working on other documents right now.';

  // Not "invoke the `vkb` skill": SKILL.md is ~120 KB and would be re-read every turn. The packet
  // prints the corpus's own conventions, so the agent is told not to open CLAUDE.md for a second copy.
  const conventionsNote = `This corpus's own working agreements are the part of ${workingDirectory}/CLAUDE.md below vkb's
managed region (or of ${workingDirectory}/AGENTS.md, in an older working directory). The packet prints
that part for you — do not open either file yourself.`;

  return `
You are working inside the vkb working directory at ${workingDirectory}.
Write all prose in the corpus content language: ${contentLanguage}.

${conventionsNote}

Do NOT invoke the \`vkb\` skill and do NOT read its SKILL.md — tens of kilobytes you would then carry
on every turn. The commands you may run:

  vkb card packet "<card path>"        EVERYTHING about this card and its document, in one read — the turn plan
                                       below says whether to fetch it or whether you already have it
  vkb card fill "<card path>"          write YOUR card: the fields you authored, as JSON on stdin
  vkb glossary add "<term>" "<meaning>" --context "<where it is used>" [--uncertain | --new-sense]   record ONE term
  vkb context --anchor "slide 12" "<relpath>"   ONE anchor's text, when you need to re-check a single claim
  vkb acronym "<a>" "<b>" …            what the glossary says about terms the packet did not cover — all in ONE call
  vkb render "<relpath>" [--page N]    FALLBACK only, when the packet says the pages are not rendered

Hard limits on this run. ${siblingWarning}
- Run NO command that writes anywhere outside your own card: not ${SHARED_STATE_COMMANDS}.
  The orchestrator runs those around the batch. \`vkb card fill\` writes the
  one card named below and nothing else; \`vkb glossary add\` is locked, additive and safe under concurrency.
- Touch ONLY the one card named below, at the path given to you verbatim. Never derive a path from the
  document's name: two documents can share a filename, and a reconstructed path opens the other one's card.
- Never EDIT ${glossaryPath} by hand — a hand edit is the read-modify-write that loses a sibling's row.
- **A missing extraction is a stop, never a reason to open the source document.** Do not read the file in
  the sources folder and do not \`vkb render\` it: that folder still physically holds documents this corpus
  has been told to ignore, and a corpus using source labels DELETES an ignored document's extraction — so
  "extraction missing" is one of the ways being out of scope looks from in here. Report the block and stop.

Your context is re-sent on EVERY turn, so the number of turns is the cost. This task is designed for the
turns named below; add no fetches beyond them. When a turn opens pages, open ALL of them in ONE message — several Read
calls at once — never one page per turn. Never write a scratch file: the card goes to \`vkb card fill\` in a
quoted heredoc inside the same command, so there is no file for a sibling to overwrite.
`.trim();
}

const documentAgentGroundRules = buildGroundRules();

// Field guidance validation cannot check, condensed from card-guide.md. A card reaches an agent only
// as a ranking signal in `vkb search`, hence `keyPoints` asks for coverage.
const FIELD_GUIDANCE = `What each field says (the shapes are in the packet's field contract). The card is a SEARCH SIGNAL: no agent
ever reads it as a source — it only ranks this document in \`vkb search\` — so what it must do is let every question this
document answers find it.
- \`title\`: the document as a reader would name it. \`purpose\`: one short paragraph on what the document is FOR — INDEX.md
  quotes it, so it must read on its own. \`keyPoints\`: Markdown in ONE string that names EVERY important topic of the
  document, each with its slide/page anchor — always one the packet lists for this document — in the words a deliverable
  would search for: the terms, figures, names and phrasings somebody drafting a document on that subject would type.
  The people and the decisions that matter go here too, with their role and their anchor; no other field holds them.
  Write it, like all card prose, in the corpus content language (${contentLanguage}).
- \`date\`: the date the DOCUMENT gives itself, at the coarsest precision that is true — never file metadata; none → leave
  it empty. A bare string the card's stored date already states changes nothing, so a date already on the card need not be
  re-sent; anything else replaces the field whole, so send it as it should read. \`{"text": …}\` always replaces — that is
  how a date the stored sentence already states is narrowed or rewritten.
  \`date\`, \`language\` and \`quality\` ARE yours: \`language\` is prefilled from detection — correct it when the vote went wrong;
  \`quality\` is \`{"estimate": <0..1>, "basis": "<why>"}\`, your estimate of this DOCUMENT as evidence — ~0.9 final, dated and self-consistent,
  ~0.5 a working document whose claims it does not support, ~0.2 a draft or a fragment; never the extraction's fidelity and never the
  topic's importance, and nothing reads it yet. \`confidential.text\` and
  \`confidential.value\` ARE yours — the prefill is a filename guess. \`sources\`, \`sourceVersion\` and
  \`confidential.markers\` are derived and ignored if sent.
- Card prose states facts about the DOCUMENT, never about the tooling, the extraction or the card itself.`;

const LAYOUT_GUIDANCE = `What the text layer cannot settle — the packet's document map prints the sidecar's answer to each of these beside the block it concerns; the rules in brief:
- A claim "value X belongs to item Y" — a figure to a column, a person to a role, a colour to a status — is checked on the
  RENDERED page, never in the flat text: extraction emits text boxes in arbitrary order, and two lists zipped in reading
  order pair correctly only by luck. Open every page the packet ranks \`high\`, a \`medium\` one when a claim rests on it, and
  any page a pairing rests on even without a flag (a chart drawn as vector art carries none). A table the packet prints as
  a grid settles a pairing without a page read.
- The pages are already on disk: the packet resolves each anchor to its \`page-<N>.png\` under the sidecar's
  \`render.directory\`, N from the slide's own \`renderedPage\`. Hidden slides are not exported, so page-N.png is not always
  slide N — use the page the packet names, never a count of PNGs, and a slide the packet marks HIDDEN is unverifiable for
  any layout-dependent claim. Do NOT run \`vkb render\` as a matter of course: it is the fallback for a document the
  packet reports as not rendered.
- A deck's \`charts\` block gives the NUMBERS a chart plots — quote a value from there — and never which item a value
  belongs to: an empty category list or a null series name means UNKNOWN, and pairing by position writes a
  transposition, never a reading; a null inside the values is a point plotted as nothing, never a zero. A SmartArt block
  carries the hierarchy and the arrow labels, never the SHAPE of the figure. A PDF's tables come from its tag tree
  (anchor null — cite the document; cells glued where a line wraps), and a PDF with NO tables block was never examined.
- A workbook is never rendered, so its \`spreadsheet\` block is the only record: a hidden sheet, row or column still
  reaches the text under the same marker as a live one (a hidden ROW reads exactly like its neighbours — the block is the
  only warning); a percentage or currency column stores the raw value (0.0685 displays as 7%) — read every figure through
  its column's kind; \`fills\` are colour that is routinely a cell's only content; \`conditionalFormats\` are RULES nobody
  evaluated; a chart's ranges say where the numbers ARE and on which sheet, never a copy of them.
- A \`.docx\` carries meaning in its MARK-UP (highlight, colour, underline, strikethrough — a struck span is not content),
  its tracked changes (an insertion is a proposal — "<author> proposed on <date> that …" — and a deletion is text the
  document proposes to STOP saying) and its outline (cite the heading, never "further on in the document").
- Reviewer COMMENTS are conversation ABOUT the document, never what it asserts: write one as somebody's remark, attributed
  to author and anchor; an open dispute is a fact about the document's STATUS. A capped thread has lost its latest posts.
  Hyperlink targets are evidence of a pointer, never of the content; a PDF's \`outline\` is navigation, not content.
- What a picture SHOWS is not yours to write. A describing pass stored what each picture says, and the packet's
  extraction is the JOINED text: each description sits in place under the unit that places it, fenced
  \`[[vkb:picture <label> · …]]\` with its verdict as the fence's last word (unverified, verified, or unsound — a
  second reader rejected it); \`not yet described\` means nobody has read that picture. A description is another agent's
  reading, never the document's own words — cite the anchor it sits on, and check on the page any value↔item claim
  that rests on it.`;

const GLOSSARY_GUIDANCE = `Glossary: the packet lists the rows the document already uses, with their meanings, and the candidates
the glossary does not hold yet. A term outside that list goes through ONE \`vkb acronym\` call before you add it.
A meaning that only PARAPHRASES one the glossary already holds is not written at all — reuse the glossary's
wording. Decide each candidate from the document's own context and record it with \`vkb glossary add\`, chained
into your fill command; a term the document never spells out goes in with \`--uncertain\` and what IS known.
Write meanings in ${contentLanguage}. An acronym can genuinely stand for several things: when the document uses a
known term in a DIFFERENT SENSE (not a rewording), add it with \`--new-sense\` and vkb reports
\`another-meaning-added\`. Without that flag, a term the glossary records with another meaning — a sibling may
have added it a moment ago — comes back \`undecided-sense\` (exit 2) with the meanings it holds, and NOTHING was
written. Never retry that blindly: drop a paraphrase of a listed meaning, re-run a different sense with
\`--new-sense\`. Report every term with the outcome of your LAST \`vkb glossary add\` for it (\`added\` /
\`another-meaning-added\` / \`unchanged\` / \`undecided-sense\`) in glossaryTerms.`;

const CARD_RESULT_SCHEMA = {
  type: 'object',
  required: ['relpath', 'cardPath', 'cardWritten', 'glossaryTerms', 'unverifiableClaims', 'pagesOpened', 'turnsUsed'],
  properties: {
    relpath: { type: 'string' },
    cardPath: { type: 'string' },
    cardWritten: { type: 'boolean', description: 'false when the extraction was missing or unreadable' },
    blockedReason: { type: 'string', description: 'why no card was written; empty when cardWritten is true' },
    glossaryTerms: {
      type: 'array',
      description: 'every term this agent ran `vkb glossary add` for, with the outcome vkb reported',
      items: {
        type: 'object',
        required: ['term', 'outcome'],
        properties: {
          term: { type: 'string' },
          meaning: { type: 'string' },
          outcome: {
            type: 'string',
            enum: ['added', 'another-meaning-added', 'unchanged', 'undecided-sense'],
            description: 'what the LAST `vkb glossary add` for this term printed — "undecided-sense" means nothing was written',
          },
        },
      },
    },
    unverifiableClaims: {
      type: 'array',
      description: 'claims dropped or left unasserted because they could not be checked against the source',
      items: { type: 'string' },
    },
    pagesOpened: { type: 'array', description: 'the rendered pages you read, as anchors ("slide 4")', items: { type: 'string' } },
    turnsUsed: { type: 'number', description: 'how many tool-calling turns this took you, honestly counted' },
  },
};

/**
 * The extraction sidecar: `meta.json` beside `text.txt` in the document's folder. The basenames are
 * `lib/platform/ExtractionLayout.ts`'s, which `lib/ProcessBatchWorkflow.spec.ts` holds this against.
 */
function sidecarPathOf(document) {
  if (document.metaPath) return document.metaPath;
  return document.extractionPath.replace(/[^/\\]+$/, 'meta.json');
}

// --restamp claims a re-read against the current document, so it goes only on the finishing fill.
function buildRevisionInstruction(document) {
  if (document.cardState === 'stub') {
    // A scaffold needs --restamp too when the document moved since it was scaffolded.
    return document.changed
      ? `This card is a STUB whose scaffold predates the current version of the document: write it as a first reading
from the packet, and put \`--restamp\` on your fill so the card is stamped against the document as it is now.`
      : 'This document is new: write it as a first reading from the packet, with no `--restamp`.';
  }
  // An adopted card gets only the current extraction: the old path is not recorded.
  if (document.cardState === 'adopted') {
    return `This card was ADOPTED by \`vkb card move\`: its prose describes the document's previous path and has not been
re-read. No earlier extraction is supplied to you — the old one is kept until the checkpoint, but nothing here names
it — so re-read the whole current extraction in the packet, correct the prose against it, and put \`--restamp\` on
your fill.`;
  }
  if (document.changed || document.cardState === 'stale') {
    return `This card is STALE — written against an older version of the document. Revise \`purpose\`, \`keyPoints\`, \`date\`
and \`status\` against what moved (the packet's section 4 is the diff — and when section 4 says it is PARTIAL, it covers
only the last version step, so re-read the whole extraction instead); re-check every anchor you cite, since anchors
reported as renumbered only shifted position; and finish with \`--restamp\` on your fill. Without the flag the card keeps
reporting as stale and the checkpoint refuses; with it on an unfinished card, it certifies a reading nobody made.`;
  }
  return 'This card is current: no `--restamp`.';
}

/** The headings `composePacket` puts between the parts; the other sections arrive inside their part. */
const SECTION_HEADINGS = {
  documentMap: '\n########## 2. DOCUMENT MAP (from the sidecar) ##########',
  whatChanged: '\n########## 4. WHAT CHANGED SINCE THE CARD WAS WRITTEN ##########',
  endOfPacket: '\n########## END OF PACKET ##########',
};

/**
 * Put one document's packet parts back together.
 *
 * A MIRROR, token for token, of `composeCardPacket(parts, shared, 'full', …)` in
 * `cli/card/CardPacket.ts`: a workflow script can import nothing. `lib/ProcessBatchWorkflow.spec.ts`
 * fails on any drift. Empty strings and nulls are dropped before the join.
 */
function composePacket(parts, shared) {
  const writer = parts.writer;
  const whatChanged = writer.diff ? [SECTION_HEADINGS.whatChanged, writer.diff].join('\n') : '';
  return [
    parts.header,
    writer.cardAsStored,
    shared.fieldContract,
    SECTION_HEADINGS.documentMap + (parts.documentMap ? `\n${parts.documentMap}` : ''),
    writer.glossary,
    whatChanged,
    shared.conventions,
    writer.extraction,
    SECTION_HEADINGS.endOfPacket,
  ].filter((piece) => typeof piece === 'string' && piece !== '').join('\n');
}

/** This document's embedded packet parts, or null when they are unusable and the agent must fetch. */
function embeddedPacketPartsOf(document) {
  const parts = readEmbeddedProperty(document, 'packetParts');
  if (!parts || typeof parts !== 'object' || typeof readEmbeddedProperty(parts, 'header') !== 'string') return null;
  return parts;
}

/** One property of an `args` value, or undefined when reading it threw. */
function readEmbeddedProperty(value, propertyName) {
  if (!value || typeof value !== 'object') return undefined;
  try {
    return value[propertyName];
  } catch (propertyAccessError) {
    return undefined;
  }
}

/** The same, narrowed to the parts a WRITER's packet needs: the card, the glossary, the extraction. */
function embeddedWriterPartsOf(document) {
  const parts = embeddedPacketPartsOf(document);
  if (!parts) return null;
  const writer = readEmbeddedProperty(parts, 'writer');
  if (!writer || typeof writer !== 'object' || typeof readEmbeddedProperty(writer, 'cardAsStored') !== 'string') return null;
  return parts;
}

/** True when this document's packet was baked into the script rather than left to be fetched. */
function hasEmbeddedPacket(document) {
  if (embeddedWriterPartsOf(document) !== null) return true;
  const packet = readEmbeddedProperty(document, 'packet');
  return typeof packet === 'string' && packet.trim() !== '';
}

/**
 * The packet as the agent meets it: printed in full, never cut, or nothing when it is to be fetched.
 * The missing-extraction sentence names `CARD_RESULT_SCHEMA`'s `cardWritten` and `blockedReason`.
 */
function embeddedPacketSection(document) {
  if (!hasEmbeddedPacket(document)) return '';
  const parts = embeddedWriterPartsOf(document);
  const packet = parts === null ? readEmbeddedProperty(document, 'packet') : composePacket(parts, batchSharedText);
  return `
THE PACKET — the whole of \`vkb card packet "${document.cardPath}"\`, already run for you and printed below
verbatim, down to its END OF PACKET line. Do NOT run that command: everything it prints is here. It holds the
card as stored (the exact shape to send back) and the field contract; the document map — every page worth
opening ranked and resolved to its PNG path, the tables with their cells in a grid, headers, footers, tracked
changes; the glossary rows this document already uses and the candidates it does not define; this corpus's own
conventions; and the extraction itself, in full — the joined text, with every stored picture description in place.
If it reports the extraction MISSING, write no card and return cardWritten=false with blockedReason — a card
invented from a filename is worse than no card.

${packet}
`;
}

/** The card agent's turn plan, one or two turns shorter when the packet is in the prompt. */
function buildCardTurnPlan(document) {
  const restampFlag = document.cardState === 'stale' || document.cardState === 'adopted' || document.changed ? ' --restamp' : '';
  const fillTurn = (turnNumber) => `TURN ${turnNumber} — one Bash command that writes the card and records the glossary terms:

    vkb card fill "${document.cardPath}"${restampFlag} <<'${CARD_HEREDOC_MARKER}'
    { …every authored field, in the packet's shape… }
    ${CARD_HEREDOC_MARKER}
    vkb glossary add "<term>" "<meaning>" --context "<where it is used>"; vkb glossary add …

  A quoted heredoc carries any prose unchanged and leaves no file behind for a sibling to overwrite. Send the
  WHOLE card in this one fill — every field, not prose first and the rest later. \`card fill\` validates before it
  writes and refuses with a field path when something is off; then fix that field and resend once. It ignores
  the derived fields (\`sources\`, \`sourceVersion\`) if you send them.`;
  const pagesTurn = (turnNumber) => `TURN ${turnNumber} — the pages, all at once. In ONE message, Read every page the packet ranks \`high\` and every page a
  value↔item claim you intend to write rests on, whatever it ranks: \`low\` says the flag is furniture and never
  that the page is safe, and a chart drawn as vector art carries no flag at all. A picture description in the
  extraction is where such a claim starts, never what settles it: the page is still where the pairing is checked.
  Skip this turn entirely when there is nothing to open.`;

  if (hasEmbeddedPacket(document)) {
    return `${pagesTurn(1)}

${fillTurn(2)}

TURN 3 — the structured result. Count your turns honestly in turnsUsed — every message that ran a tool.`;
  }
  return `TURN 1 — in ONE message, these two commands as TWO SEPARATE Bash tool calls, and nothing else:

    vkb card packet "${document.cardPath}"
    vkb card packet "${document.cardPath}" --part 2

  Never join them into one command with \`&&\` or \`;\`: a tool result carries about 30 KB and each part alone is
  cut to fit under that, so a joined pair is spilled to a file you then spend turns fetching back. The first
  line of each part says how many there are.
  About half of all documents fit in one part (part 2 then just says so) and a fifth need three or more.
  The packet prints, in one read: the card as stored (the exact shape to send back) and the field contract; the
  document map — every page worth opening ranked and resolved to its PNG path, the tables with their cells in
  a grid, headers, footers, tracked changes; the glossary rows this document already uses and the candidates
  it does not define; this corpus's own conventions; and the extraction itself, in full — the joined text, with
  every stored picture description in place (or, for a very long document, in later parts). If it reports the
  extraction MISSING, write no card and return cardWritten=false with blockedReason — a card invented from a
  filename is worse than no card.

TURN 2 — only when part 1 names more than two parts: the remaining parts, ALL in one message and each in its OWN tool call
  (\`--part 3\`, \`--part 4\`, …). Never write the card from a packet you have not read to its END OF PACKET
  line. Skip this turn when the packet has one or two parts.

${pagesTurn(3)}

${fillTurn(4)}

TURN 5 — the structured result. Count your turns honestly in turnsUsed — every message that ran a tool.`;
}

// Documents per budget checkpoint: the run can stop between groups instead of mid-card. 16 is the
// runtime's maximum concurrency.
const GROUP_SIZE = Number.isInteger(batch.groupSize) && batch.groupSize > 0 ? batch.groupSize : 16;

// `budget` counts OUTPUT tokens. An over-estimate only stops early (recoverable); an under-estimate
// lets a group start that cannot finish, so this errs high.
const ESTIMATED_OUTPUT_TOKENS_PER_DOCUMENT = 36_000;

// One picture's output estimate, deliberately generous.
const ESTIMATED_OUTPUT_TOKENS_PER_PICTURE = 3_000;

log(
  STAGE === 'describe'
    ? `Describing ${batchPictures.length} picture(s) — ${Math.ceil(batchPictures.length / PICTURES_PER_DESCRIBER)} opus agent(s).`
    : STAGE === 'verify-pictures'
      ? `Checking ${batchPictures.length} stored picture description(s) — ${Math.ceil(batchPictures.length / PICTURES_PER_DESCRIBER)} opus agent(s).`
      : `Processing ${batch.documents.length} pending document(s) — one opus agent each.`,
);

// --- the restricted subagent, and why using it is guarded ---
// `vkb-document` (.claude/agents/vkb-document.md) carries a much smaller tool surface. Claude Code
// snapshots its agent registry at session start and hard-errors on an unknown type, so the first call
// tries it and every call after a resolution failure uses the default agent.
const RESTRICTED_AGENT_TYPE = 'vkb-document';
let restrictedAgentTypeMayResolve = true;

// Only a resolution failure may downgrade to the default agent; budget, death and schema failures
// must propagate.
const isUnknownAgentTypeError = (error) => {
  const message = String((error && error.message) || error || '');
  return /agent type/i.test(message) && /(not found|unknown|available agents)/i.test(message);
};

const documentAgent = async (prompt, options) => {
  if (restrictedAgentTypeMayResolve) {
    try {
      return await agent(prompt, { ...options, agentType: RESTRICTED_AGENT_TYPE });
    } catch (error) {
      if (!isUnknownAgentTypeError(error)) throw error;
      // Check-then-set: concurrent failures all land here, and only the first logs.
      const isFirstFailureThisRun = restrictedAgentTypeMayResolve;
      restrictedAgentTypeMayResolve = false;
      if (isFirstFailureThisRun) log(
        `\`${RESTRICTED_AGENT_TYPE}\` did not resolve — running on the default subagent, which costs ` +
          `roughly half as much again per document. Run \`vkb update\` to install it, then start a NEW ` +
          `session: the agent registry is read at session start.`,
      );
    }
  }
  return agent(prompt, options);
};

// Pipeline, not parallel: each document finishes when its own card is written. Picture descriptions
// come from earlier describe runs, spliced into the extraction the packet prints.
const CARD_STAGES = [

  // `agent()` throws when the budget is exhausted. Caught here so the outcome does not depend on
  // whether `pipeline` leaves a null hole or rejects the whole call.
  (unusedPreviousResult, document) =>
    documentAgent(
      `${documentAgentGroundRules}

Write the summary card for ONE document.

  Document:   ${document.relpath}
  Extraction: ${document.extractionPath}
  Sidecar:    ${sidecarPathOf(document)}
  Card:       ${document.cardPath}    (state: ${document.cardState || 'stub'})
  (The packet reads the extraction and the sidecar for you; the paths are here so you recognise them in it.)

${buildRevisionInstruction(document)}
${embeddedPacketSection(document)}
${buildCardTurnPlan(document)}

${FIELD_GUIDANCE}

${LAYOUT_GUIDANCE}

${GLOSSARY_GUIDANCE}

Every claim in the card is one only a reader of the extraction can make. Where a claim depends on a page you
could not open, keep its TOPIC in keyPoints — the card is a search signal, and the word is what a search finds —
and drop only what the page would have settled: which value belongs to which item. Name that dropped pairing in
unverifiableClaims — a silent fan-out is exactly where an unverifiable claim turns into an asserted one.`,
      {
        label: `card:${document.relpath}`,
        phase: 'Cards',
        model: 'opus',
        schema: CARD_RESULT_SCHEMA,
      },
    ).catch(() => null), // Same outcome as a dead agent: no card result, classified 'dropped'.

  (cardResult, document) => {
    // A card agent that returned nothing (died, or budget) leaves a card in unknown state.
    if (!cardResult) return { skipped: true, cardAgentDied: true, document, cardResult: null };
    if (!cardResult.cardWritten) return { skipped: true, cardAgentDied: false, document, cardResult };
    return { skipped: false, document, cardResult };
  },
];

/** One group through the card pipeline. */

// --- The picture stages: describe, then check what was described ---

/**
 * What a describer returns: one element per key it was handed, including those it could not do.
 * `described` is the agent's report; the file on disk is the truth.
 */
const DESCRIBER_RESULT_SCHEMA = {
  type:     'object',
  required: ['pictures', 'turnsUsed'],
  properties: {
    pictures: {
      type:        'array',
      description: 'one element per picture you were given, in the order you were given them — including the ones you could not describe',
      items:       {
        type:     'object',
        required: ['key', 'described'],
        properties: {
          key:           { type: 'string', description: 'the picture key, spelled exactly as your prompt spells it' },
          described:     { type: 'boolean', description: 'true when your `vkb picture fill` for this key succeeded' },
          kind:          { type: 'string', description: 'the `kind` you filed it under' },
          blockedReason: { type: 'string', description: 'why you described nothing — usually that there was no crop to look at' },
        },
      },
    },
    turnsUsed: { type: 'number', description: 'how many tool-calling turns this took you, honestly counted' },
  },
};

/** What a picture verifier returns, on the same terms: one element per key, verdict included. */
const PICTURE_VERIFIER_RESULT_SCHEMA = {
  type:     'object',
  required: ['pictures', 'turnsUsed'],
  properties: {
    pictures: {
      type:        'array',
      description: 'one element per picture you were given, in the order you were given them',
      items:       {
        type:     'object',
        required: ['key', 'checked', 'sound'],
        properties: {
          key:           { type: 'string' },
          checked:       { type: 'boolean', description: 'true when your `vkb picture verify` for this key succeeded' },
          sound:         { type: 'boolean', description: 'the verdict you recorded: does the description hold up against the crop' },
          unresolved:    { type: 'array', description: 'what you could not settle, in your own words', items: { type: 'string' } },
          blockedReason: { type: 'string', description: 'why you recorded nothing — usually that there was no crop to check against' },
        },
      },
    },
    turnsUsed: { type: 'number', description: 'how many tool-calling turns this took you, honestly counted' },
  },
};

/** One picture's block in a describer's prompt: the packet it was handed, or the command to fetch one. */
function picturePacketBlock(picture, index, total) {
  const packet = readEmbeddedProperty(picture, 'packet');
  const crop = typeof picture.cropPath === 'string' && picture.cropPath !== ''
    ? `  Crop:   ${picture.cropPath}`
    : '  Crop:   NONE — no crop was ever cut for this picture. Describe nothing and report it in blockedReason.';
  const packetBlock = typeof packet === 'string' && packet.trim() !== ''
    ? `\n${packet}\n`
    : `\n  Its packet was too large to print here: run \`vkb picture packet "${picture.key}"\` for it, in the fetch turn below.\n`;
  return `
=== Picture ${index + 1} of ${total} ===
  Key:    ${picture.key}
${crop}
${packetBlock}`;
}

/** The same block for the checking pass: the crop, and the stored description under test. */
function pictureUnderTestBlock(picture, index, total) {
  const crop = typeof picture.cropPath === 'string' && picture.cropPath !== ''
    ? `  Crop:   ${picture.cropPath}`
    : '  Crop:   NONE — there is nothing to check this description against. Record no verdict and report it in blockedReason.';
  const stored = picture.description && typeof picture.description === 'object'
    ? `  Stored description, written by another agent — this is the thing under test:\n${JSON.stringify(picture.description, null, 2).split('\n').map((line) => `    ${line}`).join('\n')}`
    : '  No stored description reached this script for this key. Record no verdict and report it in blockedReason.';
  return `
=== Picture ${index + 1} of ${total} ===
  Key:    ${picture.key}
${crop}
${stored}
`;
}

/** The keys of this script's group, cut into the agents that will read them. */
function packPicturesIntoAgents(pictures) {
  const agentBatches = [];
  for (let start = 0; start < pictures.length; start += PICTURES_PER_DESCRIBER) {
    agentBatches.push(pictures.slice(start, start + PICTURES_PER_DESCRIBER));
  }
  return agentBatches;
}

/**
 * One describer agent for up to `PICTURES_PER_DESCRIBER` keys. Its only write command is
 * `vkb picture fill`.
 */
const describerAgent = (agentPictures, agentNumber, agentCount) => {
  const needingTheirPacket = agentPictures.filter((picture) => {
    const packet = readEmbeddedProperty(picture, 'packet');
    return !(typeof packet === 'string' && packet.trim() !== '');
  });
  const fetchTurn = needingTheirPacket.length === 0
    ? ''
    : `TURN 0 — first, in ONE message, one command per picture whose packet is not printed above, each as its OWN
  Bash tool call:

${needingTheirPacket.map((picture) => `    vkb picture packet "${picture.key}"`).join('\n')}

  Never join them with \`&&\` or \`;\`: a tool result carries about 30 KB, so a joined pair is spilled to a file
  you then spend turns fetching back.

`;

  return documentAgent(
    `
You are working inside the vkb working directory at ${workingDirectory}.
Write every \`description\` in the corpus content language: ${contentLanguage}. Quote \`text\` in whatever
language the picture itself uses — it is a transcription, not a translation.

You look at ${agentPictures.length} picture(s) and write down what each one shows — agent ${agentNumber} of ${agentCount}.
Do NOT invoke the \`vkb\` skill and do NOT read its SKILL.md — tens of kilobytes you would then carry on every
turn. Run no command the turn plan below does not name. In particular: no \`vkb card fill\`, no \`vkb glossary add\`, no
\`vkb sync\`, no \`vkb index\`, nothing with \`--force\`. The ONE thing you write is a picture description, through
\`vkb picture fill\`, and that command writes nothing else.

**Describe the PICTURE, never its role in the document.** One description is spliced at EVERY placement of a
key — in the document your packet names and in every other document that holds the same picture — so a sentence
about what it is doing on slide 7 is wrong the moment the same chart turns up on somebody else's slide 3. The
unit's text is in the packet for legibility only: it is what lets you read an axis label, never something the
description may depend on.
${agentPictures.map((picture, index) => picturePacketBlock(picture, index, agentPictures.length)).join('\n')}
${fetchTurn}TURN 1 — the crops, ALL of them in ONE message: several Read calls at once, never one crop per turn.

TURN 2 — one Bash command, one \`vkb picture fill\` per picture, chained:

    vkb picture fill "<key>" <<'VKB_PICTURE'
    { "kind": "chart|diagram|screenshot|photo|table|map|other|logo|decoration",
      "description": "what the picture shows and what it says",
      "text": "the words legible INSIDE it, verbatim — empty when it carries none",
      "describedFrom": "crop" }
    VKB_PICTURE
    vkb picture fill "<the next key>" <<'VKB_PICTURE'
    …

  A quoted heredoc carries any prose unchanged and leaves no file behind for a sibling to overwrite. Never
  write a scratch file. \`describedFrom\` is \`crop\` when you read a crop cut from the rendered page and
  \`bytes\` when the file your prompt named is the picture's own stored bytes instead — the packet says which.
  The command exits **2** when the copies it finds already disagree: that is a picture two agents were handed,
  it is a finding for a person, and you must NOT retry it with \`--replace\`. Report it in blockedReason.

TURN 3 — the structured result.

What a description says. \`description\` is prose: what the picture shows and what it asserts — the trend, the
comparison, the structure, the labelled relationships. \`text\` is the words legible INSIDE it — axis labels,
legend, box labels, values — copied verbatim, and empty when there are none. Empty is a real answer: a
photograph carries no words, and inventing some is the one thing worse than leaving it out.

\`kind\` is what the picture IS. \`chart\`, \`diagram\`, \`screenshot\`, \`photo\`, \`table\`, \`map\` and \`other\` are the
seven kinds of content. \`logo\` and \`decoration\` are the two that say **this is furniture the rules
missed** — a wordmark, a template ornament, a decorative border, an icon — and they are the right answer far
more often than a paragraph about a corporate logo is. Use them rather than describing an ornament at length:
a description filed under either is spliced as a one-line marker instead of as content.

Describe only what you can see in the crop you opened. Where the picture is too small or too blurred to read,
write that in \`description\` and leave \`text\` at what is actually legible; never reconstruct a value from the
surrounding prose, because a reading nobody can check is exactly what the next pass has to throw away. A
picture with no crop on disk is reported in blockedReason and described not at all.

A packet may carry a REJECTED reading and what did not hold: that is evidence of a mistake, not a draft to
edit — describe the crop afresh, and keep nothing of the rejected words that the crop does not show.
`.trim(),
    {
      label:  `describe:agent ${agentNumber}/${agentCount} (${agentPictures.length} pictures)`,
      phase:  'Describe',
      model:  'opus',
      schema: DESCRIBER_RESULT_SCHEMA,
    },
  ).catch(() => null);
};

/**
 * One picture verifier, the only writer of a description's verdict. It is handed the crop and the
 * description and nothing else: text that agrees with the description must not sway the check.
 */
const pictureVerifierAgent = (agentPictures, agentNumber, agentCount) =>
  documentAgent(
    `
You are working inside the vkb working directory at ${workingDirectory}.
Write everything you record in the corpus content language: ${contentLanguage}.

You check ${agentPictures.length} stored picture description(s) against the pictures themselves — agent ${agentNumber} of ${agentCount}.
Another agent wrote them. Your job is to REFUTE each one, not to confirm it: a reviewer who asks "is this
right?" says yes. Lead with the open question, both directions: **what does this description assert that the
picture does not show, and what does the picture show that the description misses?**

Do NOT invoke the \`vkb\` skill and do NOT read its SKILL.md. Run no command the turn plan below does not name. You are
given the crop and the stored description and nothing else — deliberately: a description that agrees with the
slide's prose and disagrees with the chart is the case this pass exists to catch, so do not go looking for the
document's text to agree with. The ONE thing you write is a verdict, through \`vkb picture verify\`.
${agentPictures.map((picture, index) => pictureUnderTestBlock(picture, index, agentPictures.length)).join('\n')}
TURN 1 — the crops, ALL of them in ONE message: several Read calls at once, never one crop per turn.

TURN 2 — one Bash command, one \`vkb picture verify\` per picture, chained:

    echo '{"sound": true, "unresolved": []}' | vkb picture verify "<key>"
    echo '{"sound": false, "unresolved": ["the 2024 bar is unlabelled; the description states a value"]}' | vkb picture verify "<the next key>"

  Record a verdict for EVERY picture you could open, including the ones you found sound: a sound description
  with no record is indistinguishable from one nobody opened, which is the whole reason this pass exists.
  \`sound\` is false when anything the description asserts is not in the picture, when a legible word is quoted
  wrongly, or when something the picture plainly says is missing from it. Put what you could not settle in
  \`unresolved\` — an illegible label, a value you cannot check — whatever the verdict.

  You may NOT rewrite a description: \`vkb picture fill\` is the describer's command and not yours, and a
  correction signed by the reviewer is one agent writing and approving one reading. Say what is wrong in
  \`unresolved\`: an unsound verdict sends the key back to the next describe run, with your objections in
  its packet as what did not hold.

TURN 3 — the structured result.

A picture with no crop on disk, or with no stored description in your prompt, is reported in blockedReason and
gets no verdict at all: a verdict about something nobody could read is a claim about nothing.
`.trim(),
    {
      label:  `verify-pictures:agent ${agentNumber}/${agentCount} (${agentPictures.length} pictures)`,
      phase:  'Check',
      model:  'opus',
      effort: 'high',
      schema: PICTURE_VERIFIER_RESULT_SCHEMA,
    },
  ).catch(() => null);

/** Which of the two picture agents this stage spawns. The one place the stage word is read. */
function pictureAgentFor(agentPictures, agentNumber, agentCount) {
  return STAGE === 'describe'
    ? describerAgent(agentPictures, agentNumber, agentCount)
    : pictureVerifierAgent(agentPictures, agentNumber, agentCount);
}

/**
 * The whole picture run: every key in exactly one named state. A key whose agent returned nothing
 * is `dropped` (unknown state); a key the budget never reached is `notStarted`. Recovery is by the
 * keys each agent was handed, not by what it returned.
 */
async function runPictureBatch() {
  const agentBatches = packPicturesIntoAgents(batchPictures);
  const stateByKey = new Map();
  const turnsUsed = [];
  let budgetExhausted = false;
  // Cumulative: concurrent agents all read the same `budget.remaining()`.
  let reserved = 0;

  // `parallel` resolves a throwing thunk to null and `pictureAgentFor` never rejects.
  const admitted = [];
  for (const agentPictures of agentBatches) {
    const needs = agentPictures.length * ESTIMATED_OUTPUT_TOKENS_PER_PICTURE;
    if (budgetExhausted || (budget.total && budget.remaining() < reserved + needs)) {
      if (!budgetExhausted) {
        budgetExhausted = true;
        log(
          `Token budget too low for the next ${agentPictures.length} picture(s) ` +
            `(needs ~${Math.round(needs / 1000)}k, ${Math.round(budget.remaining() / 1000)}k left). ` +
            'Stopping between agents; the rest are reported as not started.',
        );
      }
      for (const picture of agentPictures) stateByKey.set(picture.key, { state: 'notStarted' });
      continue;
    }
    admitted.push(agentPictures);
    reserved += needs;
  }

  const agentResults = await parallel(
    admitted.map((agentPictures, agentIndex) => () => pictureAgentFor(agentPictures, agentIndex + 1, admitted.length)),
  );

  for (let agentIndex = 0; agentIndex < admitted.length; agentIndex += 1) {
    const agentPictures = admitted[agentIndex];
    const result = Array.isArray(agentResults) ? agentResults[agentIndex] : null;
    if (result && typeof result.turnsUsed === 'number') turnsUsed.push(result.turnsUsed);
    const reportedByKey = new Map();
    if (result && Array.isArray(result.pictures)) {
      for (const entry of result.pictures) {
        if (entry && typeof entry.key === 'string') reportedByKey.set(entry.key, entry);
      }
    }
    for (const picture of agentPictures) {
      if (!result) {
        // The agent returned nothing, so the state is unknown, never "not started".
        stateByKey.set(picture.key, { state: 'dropped' });
        continue;
      }
      const entry = reportedByKey.get(picture.key);
      if (!entry) {
        stateByKey.set(picture.key, { state: 'blocked', reason: 'the agent returned no element for this picture' });
        continue;
      }
      if (STAGE === 'describe') {
        stateByKey.set(
          picture.key,
          entry.described === true
            ? { state: 'described' }
            : { state: 'blocked', reason: entry.blockedReason || 'the agent described nothing and gave no reason' },
        );
        continue;
      }
      stateByKey.set(
        picture.key,
        entry.checked === true
          ? {
            state:      'checked',
            sound:      entry.sound !== false,
            unresolved: Array.isArray(entry.unresolved) ? entry.unresolved : [],
          }
          : { state: 'blocked', reason: entry.blockedReason || 'the agent recorded no verdict and gave no reason' },
      );
    }
  }

  const stateOf = (picture) => stateByKey.get(picture.key) || { state: 'dropped' };
  const keysInState = (state) => batchPictures.filter((picture) => stateOf(picture).state === state).map((picture) => picture.key);
  const checked = batchPictures.filter((picture) => stateOf(picture).state === 'checked');
  const blocked = batchPictures
    .filter((picture) => stateOf(picture).state === 'blocked')
    .map((picture) => ({ key: picture.key, reason: stateOf(picture).reason }));

  log(
    `${keysInState('described').length} described, ${checked.length} checked, ${blocked.length} blocked, ` +
      `${keysInState('dropped').length} dropped, ${keysInState('notStarted').length} not started.`,
  );

  const picturesReportedUnsound = checked.filter((picture) => stateOf(picture).sound === false).map((picture) => picture.key);
  return {
    batchSize: batchPictures.length,
    stage:     STAGE,

    // Done: a description stored, or a verdict recorded. Nothing else counts as processed.
    picturesDescribed: keysInState('described'),
    picturesVerified:  checked.map((picture) => picture.key),

    // --- Everything below is not done. ---

    // Found unsound: after `vkb index`, `vkb new` lists the key for describing again.
    picturesReportedUnsound,

    // The agent ran and deliberately wrote nothing, with the reason it gave.
    picturesBlocked: blocked,

    // The agent returned nothing; a fill may have landed, so read the description on disk.
    picturesDropped: keysInState('dropped'),

    // The budget ran out before this picture's agent started; nothing to inspect.
    picturesNotStarted: keysInState('notStarted'),

    // What a checker could not settle, per picture.
    unresolvedFindings: checked.flatMap((picture) =>
      (stateOf(picture).unresolved || []).map((finding) => ({ key: picture.key, finding }))),

    turnsUsed: {
      describe:       STAGE === 'describe' ? turnsUsed : [],
      verifyPictures: STAGE === 'verify-pictures' ? turnsUsed : [],
    },
    // `vkb index` first: the next stage prepares from `index/pictures.json`, which `vkb picture fill`
    // does not update.
    nextSteps: STAGE === 'describe' || picturesReportedUnsound.length
      ? STAGE === 'describe'
        ? ['vkb index', 'vkb batch prepare verify-pictures --json', 'run the generated verify-pictures driver']
        : ['vkb index', 'vkb batch prepare describe --json', 'run the generated describe driver']
      : ['vkb index', 'vkb batch prepare create --json', 'run the generated create driver'],
  };
}

if (RUNS_ON_PICTURES) return runPictureBatch();

/** One group of documents through the card stages. */
const runGroup = (group) => pipeline(group, ...CARD_STAGES);

// Group by group, checking the budget between groups. A never-started document is known-untouched,
// unlike one whose agent died.
const processedDocuments = [];
let budgetExhausted = false;

for (let start = 0; start < batch.documents.length; start += GROUP_SIZE) {
  const group = batch.documents.slice(start, start + GROUP_SIZE);
  const groupNeeds = group.length * ESTIMATED_OUTPUT_TOKENS_PER_DOCUMENT;

  // budget.total is null when no budget was set, so this guard is then inert.
  if (budgetExhausted || (budget.total && budget.remaining() < groupNeeds)) {
    if (!budgetExhausted) {
      budgetExhausted = true;
      log(
        `Token budget too low for the next ${group.length} document(s) ` +
          `(needs ~${Math.round(groupNeeds / 1000)}k, ${Math.round(budget.remaining() / 1000)}k left). ` +
          `Stopping between groups; the rest are reported as not started.`,
      );
    }
    for (const document of group) processedDocuments.push({ notStarted: true, document });
    continue;
  }

  const groupResults = await runGroup(group);
  processedDocuments.push(...groupResults);

  if (batch.documents.length > GROUP_SIZE) {
    log(`${processedDocuments.length}/${batch.documents.length} document(s) through the pipeline.`);
  }
}

// Recover identity by position (pipeline preserves input order), so a dropped document still
// appears in the summary.
const documentOutcomes = batch.documents.map((document, index) => {
  const entry = processedDocuments[index];
  if (!entry) {
    return { document, cardResult: null, state: 'dropped' };
  }
  if (entry.notStarted) {
    // The budget ran out before this group. No agent ever opened this card.
    return { document, cardResult: null, state: 'notStarted' };
  }
  if (entry.skipped) {
    // A dead card agent leaves the card in an unknown state — same remedy as a dropped item.
    return { document, cardResult: entry.cardResult, state: entry.cardAgentDied ? 'dropped' : 'blocked' };
  }
  return { document, cardResult: entry.cardResult, state: 'written' };
});

const outcomesInState = (state) => documentOutcomes.filter((outcome) => outcome.state === state);
const allGlossaryTerms = documentOutcomes.flatMap((outcome) => outcome.cardResult?.glossaryTerms || []);
const termsGivenAnotherMeaning = allGlossaryTerms.filter((entry) => entry?.outcome === 'another-meaning-added');

log(
  `${outcomesInState('written').length} written, ` +
    `${outcomesInState('blocked').length} blocked, ${outcomesInState('dropped').length} dropped, ` +
    `${outcomesInState('notStarted').length} not started, ` +
    `${allGlossaryTerms.length} glossary term(s) recorded (${termsGivenAnotherMeaning.length} given another meaning).`,
);

// The orchestrator still owns `vkb lint` and `vkb new --done`. The four states always sum to the
// batch size. These keys are merged by name in `lib/tooling/batch/BatchDriverScript.ts`, and
// `lib/ProcessBatchWorkflow.spec.ts` fails when the two key sets differ.
return {
  batchSize: documentOutcomes.length,

  // Done: the agent wrote the card. Nothing else counts as processed.
  documentsWritten: outcomesInState('written').map((outcome) => outcome.document.relpath),

  // --- Everything below needs a human decision before `vkb new --done`. ---

  // No card written, with the reason the agent gave (usually a missing extraction).
  documentsBlocked: outcomesInState('blocked').map((outcome) => ({
    relpath: outcome.document.relpath,
    reason: outcome.cardResult?.blockedReason || 'the agent wrote no card and gave no reason — open it by hand',
  })),

  // A stage threw and this document never finished. State unknown — inspect the card by hand.
  documentsDropped: outcomesInState('dropped').map((outcome) => outcome.document.relpath),

  // The budget ran out before this document's group started; nothing to inspect.
  documentsNotStarted: outcomesInState('notStarted').map((outcome) => outcome.document.relpath),

  // Claims the writer could not check against the source and so did not assert.
  unverifiableClaims: documentOutcomes.flatMap((outcome) =>
    (outcome.cardResult?.unverifiableClaims || []).map((claim) => ({ relpath: outcome.document.relpath, claim })),
  ),

  // Self-reported turns per card agent, so a turn-budget regression shows in the summary.
  turnsUsed: {
    card: documentOutcomes.map((outcome) => outcome.cardResult?.turnsUsed ?? null),
  },
  // Pages each card agent opened.
  pagesOpened: documentOutcomes.map((outcome) => ({
    relpath: outcome.document.relpath,
    card:    outcome.cardResult?.pagesOpened ?? [],
  })),

  // Every term reported, and separately those recorded as a further meaning.
  glossary: {
    termsRecorded: allGlossaryTerms,
    termsGivenAnotherMeaning,
  },
  // The same two steps as `NEXT_STEPS_AFTER_A_BATCH` in `lib/tooling/batch/BatchDriverScript.ts`.
  nextSteps: ['vkb lint', 'vkb new --done'],
};
