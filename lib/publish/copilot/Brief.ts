/**
 * `vkb copilot brief`: a prompt pack for one synthesis task. Copilot can read the documents but not
 * browse or look a filename up, so the selection, anchor ranges and rules arrive with the prompt.
 * No card prose leaves (the export boundary in `lib/publish/catalog/ListSources.ts`).
 */
import { existsSync, mkdirSync }                             from 'fs';
import { join, relative }                                    from 'path';
import { languageDisplayName }                               from '../../content/language/Language';
import { activeDocuments, findManifestRecord, loadManifest } from '../../corpus/Manifest';
import { loadIndex, searchMany }                             from '../../knowledge/search/Bm25';
import { readExpansionTableIfCurrent }                       from '../../knowledge/search/ExpansionTableFile';
import {
  CORPUS_CONFIG,
  OUTPUT,
  WORK_ROOT,
  categoryOf
} from '../../platform/Paths';
import { toPosixPath }                                                          from '../../platform/Platform';
import { buildSourceCatalog, type CatalogDocument }                             from '../catalog/ListSources';
import { collectDocumentFacts, documentFactsSection }                           from './Facts';
import { PACK_SOURCES_DIRECTORY_NAME, copyPackSources, type PackSourcesResult } from './Sources';
import { readCopilotTemplate, renderCopilotTemplate }                           from './Template';
import { CopilotFormatUtil }                                                    from './util/CopilotFormatUtil';
import { slugifyName }                                                          from './util/SlugUtil';

/** Copilot accepts at most 10 file references per prompt; 7 leaves room for the rules file. */
export const DEFAULT_DOCUMENTS_PER_PROMPT = 7;
export const COPILOT_FILE_REFERENCE_LIMIT = 10;
export const PACKS_DIRECTORY_NAME = 'copilot';

export interface BriefOptions {
  task:                string;
  /** One or more phrasings of the same question; their rankings are fused, never concatenated. */
  searchTerms?:        string[] | undefined;
  category?:           string | undefined;
  documentPaths?:      string[] | undefined;
  top?:                number | undefined;
  documentsPerPrompt?: number | undefined;
  packName?:           string | undefined;
  includeSourceFiles?: boolean | undefined;
}

export interface BriefResult {
  packDirectory:         string;
  relativePackDirectory: string;
  writtenFiles:          string[];
  selectedDocuments:     string[];
  unresolvedDocuments:   string[];
  promptCount:           number;
  confidentialCount:     number;
  copiedSourceCount:     number;
  copiedSourceBytes:     number;
  missingSourceFiles:    string[];
}

/** `slugifyName` returns `''` for a name without letters or digits, which is no directory name. */
export function slugify(text: string): string {
  return slugifyName(text) || 'synthesis';
}

/** An existing pack is never overwritten: its `pack.json` records the versions its answers rest on. */
async function resolveFreePackDirectory(slug: string): Promise<string> {
  const packsRoot = join(OUTPUT, PACKS_DIRECTORY_NAME);
  for (let attempt = 1; attempt <= 99; attempt++) {
    // Keyed on the directory, not pack.json: a half-written pack must not be reused.
    const candidate = join(packsRoot, attempt === 1 ? slug : `${slug} (${attempt})`);
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error(`Too many packs named "${slug}" already — pass a different --name.`);
}

/** Named documents come first and are never dropped by `--top`; search hits follow in fused rank. */
async function selectDocuments(options: BriefOptions): Promise<{ paths: string[]; unresolved: string[] }> {
  const manifest = await loadManifest();
  const selected: string[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();

  const remember = (documentPath: string) => {
    const key = documentPath.normalize('NFC');
    if (seen.has(key)) return;
    seen.add(key);
    selected.push(documentPath);
  };

  for (const requestedPath of options.documentPaths ?? []) {
    const record = findManifestRecord(manifest, requestedPath);
    if (!record || record.status === 'deleted') {
      unresolved.push(requestedPath);
      continue;
    }
    remember(record.path);
  }

  if (options.searchTerms?.length) {
    // A pack builder only reads: the index and the expansion table are never built here.
    const index = await loadIndex();
    if (!index) throw new Error('No search index — run `vkb index` first.');
    // `excludeImageChunks`: a picture description must never cross the export boundary, and this
    // is the one exporter that searches the join.
    const results = searchMany(index, options.searchTerms, {
      top:                options.top ?? 12,
      ...(options.category ? { category: options.category } : {}),
      expansion:          await readExpansionTableIfCurrent(index),
      excludeImageChunks: true,
    });
    for (const hit of results.documents) remember(hit.doc);
  } else if (options.category) {
    // No search terms means the whole category.
    const wantedCategory = options.category.toLowerCase();
    const availableCategories = new Set<string>();
    for (const [documentPath] of activeDocuments(manifest)) {
      const category = categoryOf(documentPath);
      availableCategories.add(category);
      if (category === wantedCategory) remember(documentPath);
    }
    if (!selected.length) {
      throw new Error(`No documents in category "${options.category}". Categories: ${[...availableCategories].sort().join(', ')}`);
    }
  }

  return { paths: selected, unresolved };
}

/** "This prompt covers 7 of the 20 documents…" — so a partial view is never mistaken for the whole. */
function documentCountSentence(batchSize: number, totalCount: number, promptNumber: number, promptCount: number, hasCopies: boolean): string {
  const attachNote = hasCopies
    ? `Attach ${batchSize === 1 ? 'this document' : `these ${batchSize} documents`} to the chat — ` +
      `each one names the copy to drag in from this pack's \`${PACK_SOURCES_DIRECTORY_NAME}/\` folder.`
    : `Attach ${batchSize === 1 ? 'this document' : `these ${batchSize} documents`} to the chat (paperclip, or type \`/\` and the file name), ` +
      `or let Copilot find ${batchSize === 1 ? 'it' : 'them'} by the path below.`;
  if (promptCount === 1) return `This prompt covers all ${totalCount} document(s) selected for this task. ${attachNote}`;
  return (
    `This is prompt ${promptNumber} of ${promptCount}. It covers ${batchSize} of the ${totalCount} documents selected for this task — ` +
    `the rest are handled by the other prompts, so do not try to answer the whole task here. ${attachNote}`
  );
}

/** `NN - <name>.md`, numbered in the order the pack is meant to be run. */
function packFileName(position: number, name: string): string {
  return `${String(position).padStart(2, '0')} - ${name}.md`;
}

export async function buildBrief(options: BriefOptions): Promise<BriefResult> {
  const { paths: selectedPaths, unresolved } = await selectDocuments(options);

  // The catalog is filtered rather than rebuilt, so the pack and `vkb copilot map` share one boundary.
  const catalogResult = await buildSourceCatalog();
  const catalogByPath = new Map<string, CatalogDocument>(catalogResult.catalog.documents.map((document) => [document.path.normalize('NFC'), document]));
  const catalogDocuments: CatalogDocument[] = [];
  // Reported as unresolved rather than silently dropped.
  for (const documentPath of selectedPaths) {
    const catalogDocument = catalogByPath.get(toPosixPath(documentPath).normalize('NFC'));
    if (catalogDocument) catalogDocuments.push(catalogDocument);
    else unresolved.push(documentPath);
  }
  const facts = await collectDocumentFacts(catalogDocuments);
  if (!facts.length) {
    throw new Error(
      unresolved.length
        ? `None of the documents named could be used: ${unresolved.join(', ')}`
        : 'No documents selected — give --search terms, a --category, or --docs.',
    );
  }

  const documentsPerPrompt = Math.max(1, options.documentsPerPrompt ?? DEFAULT_DOCUMENTS_PER_PROMPT);
  const batches = CopilotFormatUtil.chunkIntoBatches(facts, documentsPerPrompt);
  const promptCount = batches.length;

  // The language's name, not its code: "answer in nl" is not an instruction anyone follows reliably.
  const contentLanguage = languageDisplayName(CORPUS_CONFIG.content_language);
  const corpusName = CORPUS_CONFIG.corpus_name ?? '(unnamed corpus)';
  const generatedAt = new Date().toISOString();
  const rules = (await renderCopilotTemplate('copilot-rules.md.tmpl', { CONTENT_LANGUAGE: contentLanguage })).trim();
  const finalOutputInstructions = (
    await renderCopilotTemplate('copilot-output-final.md.tmpl', {
      TASK:             options.task,
      CONTENT_LANGUAGE: contentLanguage,
    })
  ).trim();

  const packDirectory = await resolveFreePackDirectory(slugify(options.packName || options.task));
  mkdirSync(packDirectory, { recursive: true });
  // Before the prompts, which may only name copies the pack actually holds.
  const packSources: PackSourcesResult =
    options.includeSourceFiles === false
      ? {
        copied: [], missing: [], totalBytes: 0, packPathByDocument: new Map() 
      }
      : await copyPackSources(facts, packDirectory);
  const writtenFiles: string[] = [];
  const write = async (fileName: string, contents: string) => {
    await Bun.write(join(packDirectory, fileName), contents.endsWith('\n') ? contents : `${contents}\n`);
    writtenFiles.push(fileName);
  };

  await write(packFileName(0, 'Working rules'), `<!-- The rules inlined into every prompt of this pack; attach this file instead of re-pasting them. -->\n\n${rules}`);

  const allDocumentsSection = documentFactsSection(facts, 1, packSources.packPathByDocument);
  await write(
    packFileName(1, 'Documents'),
    `# Documents selected for this task\n\n> ${options.task}\n\n` +
      `${facts.length} document(s), presented across ${promptCount} prompt(s).\n\n${allDocumentsSection}\n`,
  );

  let position = 2;
  const promptFileNames: string[] = [];
  for (const [batchIndex, batch] of batches.entries()) {
    const promptNumber = batchIndex + 1;
    const outputInstructions =
      promptCount === 1
        ? finalOutputInstructions
        : (
          await renderCopilotTemplate('copilot-output-partial.md.tmpl', {
            PROMPT_NUMBER: String(promptNumber),
            PROMPT_COUNT:  String(promptCount),
          })
        ).trim();
    const promptBody = await renderCopilotTemplate('copilot-prompt.md.tmpl', {
      PROMPT_NUMBER:           String(promptNumber),
      PROMPT_COUNT:            String(promptCount),
      TASK:                    options.task,
      RULES:                   rules,
      DOCUMENT_COUNT_SENTENCE: documentCountSentence(
        batch.length,
        facts.length,
        promptNumber,
        promptCount,
        batch.some((entry) => packSources.packPathByDocument.has(entry.document.path.normalize('NFC'))),
      ),
      DOCUMENTS:           documentFactsSection(batch, batchIndex * documentsPerPrompt + 1, packSources.packPathByDocument),
      OUTPUT_INSTRUCTIONS: outputInstructions,
    });
    const fileName = packFileName(position, promptCount === 1 ? 'Prompt' : `Prompt ${promptNumber} of ${promptCount}`);
    await write(fileName, promptBody);
    promptFileNames.push(fileName);
    position++;
  }

  let consolidationFileName: string | null = null;
  if (promptCount > 1) {
    consolidationFileName = packFileName(position, 'Consolidation prompt');
    await write(
      consolidationFileName,
      await renderCopilotTemplate('copilot-consolidate.md.tmpl', {
        TASK:                options.task,
        BATCH_COUNT:         String(promptCount),
        DOCUMENT_COUNT:      String(facts.length),
        OUTPUT_INSTRUCTIONS: finalOutputInstructions,
      }),
    );
    position++;
  }

  const verificationFileName = packFileName(position, 'Verification prompt');
  await write(verificationFileName, await readCopilotTemplate('copilot-verify.md.tmpl'));

  const runSteps = [
    ...promptFileNames.map((fileName, promptIndex) => {
      const batchSize = batches[promptIndex]!.length;
      const firstPosition = promptIndex * documentsPerPrompt + 1;
      const lastPosition = firstPosition + batchSize - 1;
      const attachInstruction = packSources.copied.length
        ? `attach ${batchSize === 1 ? 'the document' : `the ${batchSize} documents`} it names — ` +
          `\`${PACK_SOURCES_DIRECTORY_NAME}/\` holds ${
            batchSize === 1
              ? `the copy (\`${String(firstPosition).padStart(2, '0')}\`)`
              : `copies of them (\`${String(firstPosition).padStart(2, '0')}\`–\`${String(lastPosition).padStart(2, '0')}\`)`
          }.`
        : `attach ${batchSize === 1 ? 'the document' : `the ${batchSize} documents`} it names.`;
      return `${promptIndex + 1}. **${fileName}** — paste it into a Copilot chat and ${attachInstruction}` + (promptCount > 1 ? ' Keep the answer.' : '');
    }),
    ...(consolidationFileName
      ? [
        `${promptFileNames.length + 1}. **${consolidationFileName}** — paste it, then paste the ${promptCount} sets of findings underneath it. ` +
            `Attach \`${packFileName(0, 'Working rules')}\` too: unlike the numbered prompts, this one does not repeat the rules.`,
      ]
      : []),
    // Budgeted as draft + rules + every source, against Copilot's file limit.
    `${promptFileNames.length + (consolidationFileName ? 2 : 1)}. **${verificationFileName}** — run it in a *new* chat` +
      (facts.length + 2 > COPILOT_FILE_REFERENCE_LIMIT
        ? `, once per prompt batch: attach the draft plus only that batch's documents (the draft, \`${packFileName(0, 'Working rules')}\` ` +
          `and all ${facts.length} sources together exceed the ${COPILOT_FILE_REFERENCE_LIMIT} files Copilot accepts). Apply what each pass finds.`
        : ` with the draft, \`${packFileName(0, 'Working rules')}\` and its ${facts.length} source document(s) attached, and apply what it finds.`),
  ].join('\n');

  const sourcesNote = packSources.copied.length
    ? `\`${PACK_SOURCES_DIRECTORY_NAME}/\` holds a copy of ${packSources.copied.length === 1 ? 'the document' : `all ${packSources.copied.length} documents`} this pack covers ` +
      `(${CopilotFormatUtil.formatByteSize(packSources.totalBytes)}), numbered the way the prompts number them — so document 3 in a prompt is the file starting \`03\`. ` +
      'They are copies of the working copy as it stood when the pack was generated, which is the version `pack.json` records; ' +
      'attach these rather than hunting for the originals. ' +
      'The folder ignores itself in git, so the corpus documents do not end up in version control through the output directory.' +
      (packSources.missing.length
        ? `\n\nNo file could be copied for ${packSources.missing.length === 1 ? 'one document' : `${packSources.missing.length} documents`} — ` +
          `${packSources.missing.map((documentPath) => `\`${documentPath}\``).join(', ')}. ` +
          `The prompts still cover ${packSources.missing.length === 1 ? 'it' : 'them'}, so attach ` +
          `${packSources.missing.length === 1 ? 'it' : 'them'} from the source folder by hand, or run \`vkb sync\` and regenerate the pack.`
        : '')
    : 'This pack was generated with `--no-sources`, so it carries no copies of the documents. Attach them from the source folder, using the paths the prompts name.';

  await write(
    'README.md',
    await renderCopilotTemplate('copilot-pack-readme.md.tmpl', {
      TASK:           options.task,
      TASK_SHORT:     options.task.length > 70 ? `${options.task.slice(0, 70).trimEnd()}…` : options.task,
      CORPUS_NAME:    corpusName,
      GENERATED_AT:   generatedAt.slice(0, 10),
      DOCUMENT_COUNT: String(facts.length),
      PROMPT_COUNT:   String(promptCount),
      RUN_STEPS:      runSteps,
      SOURCES_NOTE:   sourcesNote,
    }),
  );

  const packRecord = {
    task:                options.task,
    corpus:              corpusName,
    generatedAt,
    contentLanguage,
    documentsPerPrompt,
    promptCount,
    sourceFilesIncluded: packSources.copied.length > 0,
    documents:           facts.map((entry) => ({
      path:         entry.document.path,
      version:      entry.document.version,
      modified:     entry.document.modified,
      confidential: entry.document.confidential,
      anchors:      entry.anchors,
      packFile:     packSources.packPathByDocument.get(entry.document.path.normalize('NFC')) ?? null,
    })),
    ...(unresolved.length ? { unresolvedDocuments: unresolved } : {}),
    ...(packSources.missing.length ? { documentsWithoutSourceFile: packSources.missing } : {}),
  };
  await Bun.write(join(packDirectory, 'pack.json'), `${JSON.stringify(packRecord, null, 2)}\n`);
  writtenFiles.push('pack.json');

  return {
    packDirectory,
    relativePackDirectory: toPosixPath(relative(WORK_ROOT, packDirectory)),
    writtenFiles,
    selectedDocuments:     facts.map((entry) => entry.document.path),
    unresolvedDocuments:   unresolved,
    promptCount,
    confidentialCount:     facts.filter((entry) => entry.document.confidential).length,
    copiedSourceCount:     packSources.copied.length,
    copiedSourceBytes:     packSources.totalBytes,
    missingSourceFiles:    packSources.missing,
  };
}
