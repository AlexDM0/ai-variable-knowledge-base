/** The sidecar-finishing pass, reported in the same words by `vkb sync` and `vkb extract`. */
import { clearProgressLine, writeProgressLine } from './ProgressLine';

// A corpus with no LibreOffice would otherwise print one line per document; the sidecars keep all of them.
const FAILED_RENDERS_SHOWN = 10;

/** Never fatal: a machine with no LibreOffice still gets extractions and an index, just no pages. */
export async function reportEnrichment(
  documentPaths: readonly string[],
  options: {
    heading:        string;
    skipRendering?: boolean;
    /** Replaces the terminal progress line, for `vkb open`, whose operations report through the registry. */
    onProgress?:    (documentPath: string, completed: number, total: number) => void;
  },
): Promise<void> {
  const { enrichExtractions, extractableDocumentsAmong } = await import('../../lib/pipeline/ExtractPass');
  const targets = extractableDocumentsAmong(documentPaths);
  if (!targets.length) return;
  console.log(`\n${options.heading} ${targets.length} document(s)…`);
  const summary = await enrichExtractions(targets, {
    ...(options.skipRendering === undefined ? {} : { skipRendering: options.skipRendering }),
    onProgress: options.onProgress ?? ((documentPath, index, total) => writeProgressLine(index, total, documentPath)),
  });
  if (!options.onProgress) clearProgressLine();
  // Only when something was rendered, or this line would contradict the warning below it.
  if (!options.skipRendering && summary.renderedDocuments) {
    console.log(`  Rendered ${summary.renderedDocuments} document(s), ${summary.renderedPages} page(s) — the verifying pass will find them already on disk.`);
  }
  for (const [extension, reason] of summary.renderingUnavailableByExtension) {
    console.log(`  ⚠ Nothing on this machine converts a ${extension} file, so those pages were not produced:`);
    for (const line of reason.split('\n')) console.log(`    ${line.trim()}`);
    console.log('    Extraction, language detection and the index are unaffected; `vkb extract --all` fills the pages in once it is installed.');
  }
  if (summary.failedRenders.length) {
    console.log(`  ⚠ ${summary.failedRenders.length} document(s) could not be rendered; the reason is recorded beside each extraction:`);
    for (const failure of summary.failedRenders.slice(0, FAILED_RENDERS_SHOWN)) console.log(`    ${failure.documentPath} — ${failure.reason.split('\n')[0]}`);
    if (summary.failedRenders.length > FAILED_RENDERS_SHOWN) console.log(`    …and ${summary.failedRenders.length - FAILED_RENDERS_SHOWN} more`);
  }
  if (!options.skipRendering && summary.pictureFilesWritten) {
    console.log(`  Wrote ${summary.pictureFilesWritten} picture file(s) — one per picture, for the describing pass to read.`);
  }
  if (summary.failedPictureCrops.length) {
    console.log(`  ⚠ ${summary.failedPictureCrops.length} document(s) had no pictures cut out of their pages; everything else about them is unaffected:`);
    for (const failure of summary.failedPictureCrops.slice(0, FAILED_RENDERS_SHOWN)) console.log(`    ${failure.documentPath} — ${failure.reason.split('\n')[0]}`);
    if (summary.failedPictureCrops.length > FAILED_RENDERS_SHOWN) console.log(`    …and ${summary.failedPictureCrops.length - FAILED_RENDERS_SHOWN} more`);
  }
  if (summary.sidecarsMissing) {
    console.log(
      `  ${summary.sidecarsMissing} extraction(s) have no sidecar — they predate the current extractor. Run \`vkb extract --all\` to redo them.`,
    );
  }
}
