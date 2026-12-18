// The pack builders stay behind dynamic imports: they reach the index, the cards and the renderer.
import { requireConfig }             from '../../lib/platform/Paths';
import type { ArgumentParser }       from '../arguments/ArgumentParser';
import { requireCorpusRelativePath } from '../arguments/CorpusPathArgument';

export async function copilotCommand(commandArguments: ArgumentParser): Promise<void> {
  const {
    flag, option, optionValues, positionals
  } = commandArguments;
  requireConfig();
  // Refused rather than ignored, so a script asking for card prose does not get a pack without it.
  if (flag('include-prose')) {
    console.error('--include-prose was removed: card prose is never exported, because cards are search signals, not a source.');
    process.exit(1);
  }
  // Refused up front, so a missing value never reads as "not given" and silently widens the run.
  for (const optionName of ['search', 'category', 'docs', 'top', 'per-prompt', 'name']) {
    if (flag(optionName) && option(optionName) === undefined) {
      console.error(`--${optionName} needs a value.`);
      process.exit(1);
    }
  }
  const [subcommand, ...subcommandArguments] = positionals();
  if (subcommand === 'map') {
    const { buildCorpusMap } = await import('../../lib/publish/copilot/CorpusMap');
    const result = await buildCorpusMap({ category: option('category') }).catch((error: Error) => {
      console.error(error.message);
      process.exit(1);
    });
    if (flag('json')) {
      console.log(JSON.stringify(result, null, 1));
      return;
    }
    console.log(`Corpus map generated: ${result.relativeMapFile}`);
    console.log(`  ${result.documentCount} document(s) in ${result.categoryCount} categor(y/ies); catalog JSON beside it.`);
    reportExportBoundary();
    if (result.confidentialCount) reportConfidentialDocuments(result.confidentialCount);
    return;
  }
  if (subcommand === 'brief') {
    const task = subcommandArguments[0];
    if (!task) {
      console.error('Usage: vkb copilot brief "<task>" [--search "<terms>"]... [--category X] [--docs "a;b"]');
      console.error('                        [--top N] [--per-prompt N] [--name <slug>] [--no-sources] [--json]');
      process.exit(1);
    }
    const requestedDocuments = option('docs')
      ?.split(';')
      .map((documentPath) => documentPath.trim())
      .filter(Boolean);
    for (const documentPath of requestedDocuments ?? []) requireCorpusRelativePath(documentPath);
    const perPrompt = option('per-prompt') ? Number(option('per-prompt')) : undefined;
    if (perPrompt !== undefined && (!Number.isInteger(perPrompt) || perPrompt < 1)) {
      console.error(`--per-prompt takes a whole number of 1 or higher, got "${option('per-prompt')}".`);
      process.exit(1);
    }
    const top = option('top') ? Number(option('top')) : undefined;
    if (top !== undefined && (!Number.isInteger(top) || top < 1)) {
      console.error(`--top takes a whole number of 1 or higher, got "${option('top')}".`);
      process.exit(1);
    }
    const { COPILOT_FILE_REFERENCE_LIMIT, buildBrief } = await import('../../lib/publish/copilot/Brief');
    const result = await buildBrief({
      task,
      // Repeatable: one `--search` per phrasing, rankings fused by rank.
      searchTerms:        optionValues('search'),
      category:           option('category'),
      documentPaths:      requestedDocuments,
      top,
      documentsPerPrompt: perPrompt,
      packName:           option('name'),
      includeSourceFiles: !flag('no-sources'),
    }).catch((error: Error) => {
      console.error(error.message);
      process.exit(1);
    });
    if (flag('json')) {
      console.log(JSON.stringify(result, null, 1));
      return;
    }
    console.log(`Prompt pack generated: ${result.relativePackDirectory}`);
    console.log(`  ${result.selectedDocuments.length} document(s) across ${result.promptCount} prompt(s):`);
    for (const documentPath of result.selectedDocuments) console.log(`    ${documentPath}`);
    if (result.copiedSourceCount) {
      const { PACK_SOURCES_DIRECTORY_NAME } = await import('../../lib/publish/copilot/Sources');
      const { CopilotFormatUtil } = await import('../../lib/publish/copilot/util/CopilotFormatUtil');
      console.log(
        `  ${result.copiedSourceCount} document(s) copied into ${PACK_SOURCES_DIRECTORY_NAME}/ ` +
          `(${CopilotFormatUtil.formatByteSize(result.copiedSourceBytes)}) — attach those, not the originals.`,
      );
    } else if (flag('no-sources')) {
      console.log('  No documents copied (--no-sources) — the prompts name them by path instead.');
    }
    console.log('  Start with README.md — it names the order to run the prompts in.');
    if (result.missingSourceFiles.length) {
      console.log(`\n⚠ No file in the working copy, so not copied into the pack: ${result.missingSourceFiles.join(', ')}`);
      console.log('  The prompts still cover them. Run `vkb sync` and regenerate, or attach them by hand.');
    }
    if (perPrompt !== undefined && perPrompt > COPILOT_FILE_REFERENCE_LIMIT) {
      console.log(
        `\n⚠ --per-prompt ${perPrompt} exceeds the ${COPILOT_FILE_REFERENCE_LIMIT} files Copilot accepts per prompt —` +
          '\n  it will silently ignore the ones past the limit. Lower it unless you know otherwise.',
      );
    }
    if (result.unresolvedDocuments.length) {
      console.log(`\n⚠ Not in the manifest, so left out of the pack: ${result.unresolvedDocuments.join(', ')}`);
      console.log('  Check the paths (relative to the working copy) and run `vkb sync` if they are new.');
    }
    reportExportBoundary();
    if (result.confidentialCount) reportConfidentialDocuments(result.confidentialCount);
    return;
  }
  console.error('Usage: vkb copilot brief "<task>" [options]');
  console.error('       vkb copilot map [--category X] [--json]');
  process.exit(1);
}

/** Printed every run: none of vkb's own writing is in the export. */
function reportExportBoundary(): void {
  console.log('  Deterministic facts only — card content never leaves the working directory.');
}

function reportConfidentialDocuments(confidentialCount: number): void {
  console.log(
    `\n⚠ ${confidentialCount} document(s) named here carry a confidentiality marker.` +
      '\n  They are listed and flagged as confidential; check that is acceptable before using this.',
  );
}
