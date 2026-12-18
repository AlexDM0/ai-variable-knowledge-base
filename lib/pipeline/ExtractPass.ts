/**
 * The extraction stage `vkb sync` and `vkb extract` share: run `py/extract.py`, then finish each
 * sidecar with what Python cannot do — language detection, the page render and the picture crops.
 * A render or crop failure is recorded, never thrown.
 */
import { extname } from 'path';

import { CONFIG }                    from '../Config';
import { extractionAbsolutePathFor } from '../content/extraction/ExtractionFiles';
import {
  EXTRACTABLE_EXTENSIONS,
  detectLanguageOfExtraction,
  readExtractionSidecar,
  renderDirectoryRelativeToKnowledgeBase,
  updateExtractionSidecar,
  type DetectedLanguage,
  type RenderRecord,
} from '../content/extraction/ExtractionMeta';
import { extractionFolderFor } from '../platform/ExtractionLayout';
import {
  KB,
  VENV_PY,
  configuredPictureCoverageFloor,
  documentAbsolutePathFor
} from '../platform/Paths';
import { PICTURES_PY } from '../platform/ToolRoot';

/** `.xlsx` is deliberately absent: a converter shows only the active sheet, which is worse than none. */
export const PRE_RENDERED_EXTENSIONS = new Set(['.pptx', '.pptm', '.docx', '.docm', '.pdf']);

interface PictureCropLine {
  key:     string;
  written: 'crop' | 'bytes' | null;
  reason:  string;
}

/**
 * Throws nothing, so the pass reaches the next document. A record the script could not write is a
 * fact about that picture, not a failure; only a non-zero exit is.
 */
async function writePictureCrops(documentPath: string, coverageFloor: number): Promise<{ written: number } | { reason: string }> {
  try {
    const cropProcess = Bun.spawn(
      [VENV_PY, PICTURES_PY, extractionFolderFor(documentPath), '--source', documentAbsolutePathFor(documentPath), '--floor', String(coverageFloor)],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [standardOutput, standardError] = await Promise.all([
      new Response(cropProcess.stdout).text(),
      new Response(cropProcess.stderr).text(),
    ]);
    if ((await cropProcess.exited) !== 0) {
      const firstLine = standardError.split('\n').map((line) => line.trim()).find(Boolean);
      return { reason: firstLine ?? 'py/pictures.py exited non-zero and said nothing' };
    }
    let written = 0;
    for (const line of standardOutput.split('\n')) {
      if (!line.trim()) continue;
      try {
        if ((JSON.parse(line) as PictureCropLine).written !== null) written++;
      } catch {
        // The count is a report, not a contract.
      }
    }
    return { written };
  } catch (error) {
    return { reason: error instanceof Error ? error.message : String(error) };
  }
}

function notRenderableReason(extension: string): string {
  if (extension === '.xlsx') return 'spreadsheets are deliberately not rendered — an export covers the active sheet only';
  if (extension === '.msg') return 'an e-mail has no pages to render';
  return `no converter chain renders a ${extension || 'extension-less'} file`;
}

export interface EnrichmentOutcome {
  documentPath:   string;
  language:       DetectedLanguage | null;
  render:         RenderRecord | null;
  /** Extracted but with no sidecar. */
  sidecarMissing: boolean;
}

export interface EnrichmentSummary {
  outcomes:                        EnrichmentOutcome[];
  renderedDocuments:               number;
  renderedPages:                   number;
  failedRenders:                   { documentPath: string; reason: string }[];
  sidecarsMissing:                 number;
  /** Keyed by extension: the converter chains are per format, so one missing tool says nothing about another. */
  renderingUnavailableByExtension: Map<string, string>;
  /** Crops and byte fallbacks together. */
  pictureFilesWritten:             number;
  /** Documents whose crop step could not run at all, not pictures that got no file. */
  failedPictureCrops:              { documentPath: string; reason: string }[];
}

export interface EnrichmentOptions {
  onProgress?:    (documentPath: string, index: number, total: number) => void;
  skipRendering?: boolean;
}

/**
 * A document with no sidecar is counted and skipped rather than given a language-only sidecar, which
 * would claim an analysis that never ran. `CONFIG.testSkipRendering` can only add skipping.
 */
export async function enrichExtractions(documentPaths: readonly string[], options: EnrichmentOptions = {}): Promise<EnrichmentSummary> {
  const summary: EnrichmentSummary = {
    outcomes:                        [],
    renderedDocuments:               0,
    renderedPages:                   0,
    failedRenders:                   [],
    sidecarsMissing:                 0,
    renderingUnavailableByExtension: new Map(),
    pictureFilesWritten:             0,
    failedPictureCrops:              [],
  };
  const { MissingRenderToolError, RenderConfigurationError, renderDocument } = await import('../content/Render');
  const skipRendering = options.skipRendering === true || CONFIG.testSkipRendering;
  // `--no-render` still crops (from the stored bytes); only the test switch skips the Python process.
  const skipPictureCrops = CONFIG.testSkipRendering;
  const pictureCoverageFloor = configuredPictureCoverageFloor();
  const cutPicturesOf = async (documentPath: string): Promise<void> => {
    const crops = await writePictureCrops(documentPath, pictureCoverageFloor);
    if ('written' in crops) summary.pictureFilesWritten += crops.written;
    else summary.failedPictureCrops.push({ documentPath, reason: crops.reason });
  };

  for (const [index, documentPath] of documentPaths.entries()) {
    options.onProgress?.(documentPath, index + 1, documentPaths.length);
    const extractionFile = Bun.file(extractionAbsolutePathFor(documentPath));
    if (!(await extractionFile.exists())) continue;
    const sidecar = await readExtractionSidecar(documentPath);
    if (!sidecar) {
      summary.sidecarsMissing++;
      summary.outcomes.push({
        documentPath, language: null, render: null, sidecarMissing: true
      });
      continue;
    }

    // One process per document, so none is spawned for a document placing no picture.
    const placesPictures = sidecar.units.some((unit) => (unit.pictureRecords?.length ?? 0) > 0);
    const cutPictures = placesPictures && !skipPictureCrops;

    const language = detectLanguageOfExtraction(await extractionFile.text());

    // `--no-render` leaves an existing render record alone: the pages on disk are still valid.
    if (skipRendering) {
      if (cutPictures) await cutPicturesOf(documentPath);
      if (await updateExtractionSidecar(documentPath, { language })) {
        summary.outcomes.push({
          documentPath, language, render: null, sidecarMissing: false 
        });
      } else {
        summary.sidecarsMissing++;
        summary.outcomes.push({
          documentPath, language: null, render: null, sidecarMissing: true 
        });
      }
      continue;
    }

    const extension = extname(documentPath).toLowerCase();
    const alreadyKnownUnavailable = summary.renderingUnavailableByExtension.get(extension);
    let render: RenderRecord;
    if (!PRE_RENDERED_EXTENSIONS.has(extension)) {
      render = {
        status: 'not-renderable', directory: null, pageCount: 0, reason: notRenderableReason(extension) 
      };
    } else if (alreadyKnownUnavailable !== undefined) {
      render = {
        status: 'failed', directory: null, pageCount: 0, reason: alreadyKnownUnavailable 
      };
      summary.failedRenders.push({ documentPath, reason: alreadyKnownUnavailable });
    } else {
      try {
        const result = await renderDocument(documentPath);
        render = {
          status:    'rendered',
          directory: renderDirectoryRelativeToKnowledgeBase(documentPath, KB),
          pageCount: result.pages.length,
        };
        summary.renderedDocuments++;
        summary.renderedPages += result.pages.length;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // A missing converter settles every later document of that format; any other failure is
        // recorded against this document and the pass continues.
        if (error instanceof MissingRenderToolError) summary.renderingUnavailableByExtension.set(extension, reason);
        // A configuration defect settles every format at once.
        if (error instanceof RenderConfigurationError) {
          for (const renderableExtension of PRE_RENDERED_EXTENSIONS) summary.renderingUnavailableByExtension.set(renderableExtension, reason);
        }
        render = {
          status: 'failed', directory: null, pageCount: 0, reason 
        };
        summary.failedRenders.push({ documentPath, reason });
      }
    }

    // Cropped whatever the render did: `py/pictures.py` falls back to the stored bytes with no page.
    if (cutPictures) await cutPicturesOf(documentPath);

    // Checked: the sidecar may have become unreadable since it was read above.
    if (await updateExtractionSidecar(documentPath, { language, render })) {
      summary.outcomes.push({
        documentPath, language, render, sidecarMissing: false 
      });
    } else {
      summary.sidecarsMissing++;
      summary.outcomes.push({
        documentPath, language: null, render: null, sidecarMissing: true 
      });
    }
  }
  return summary;
}

/** Documents this pass has anything to do: the ones a format vkb can extract. */
export function extractableDocumentsAmong(documentPaths: readonly string[]): string[] {
  return documentPaths.filter((documentPath) => EXTRACTABLE_EXTENSIONS.has(extname(documentPath).toLowerCase()));
}

/**
 * The corpus-relative paths reported `[ok]`. Tolerates `\r\n` from a Windows run and never trims
 * further, because a file name may begin or end with a space.
 */
export function extractedPathsInOutput(extractOutput: string): string[] {
  const paths: string[] = [];
  for (const line of extractOutput.split(/\r?\n/)) {
    const match = line.match(/^\s*\[ok\] (.+)$/);
    if (match) paths.push(match[1]!.replace(/\r$/, ''));
  }
  return paths;
}

/**
 * The documents whose emitted text differs from what was on disk — the only record of what an
 * extractor bump changed, since `vkb extract` is version-neutral.
 */
export function changedTextPathsInOutput(extractOutput: string): string[] {
  const paths: string[] = [];
  for (const line of extractOutput.split(/\r?\n/)) {
    const match = line.match(/^\s*\[text-changed\] (.+)$/);
    if (match) paths.push(match[1]!.replace(/\r$/, ''));
  }
  return paths;
}

/**
 * `documentDescription` is left unparsed: after a failing status the script appends ` — <reason>`,
 * which cannot be separated from a file name without guessing.
 */
export interface ExtractionProgress {
  status:              'ok' | 'error' | 'unsupported';
  documentDescription: string;
  /** Documents finished so far, this one included. */
  completed:           number;
  /** What the script said it would do, or null if it has not said it yet. */
  total:               number | null;
}

/** The script's own denominator; only it knows the target list `--all` and `--missing` resolve. */
const EXTRACTION_TOTAL_PATTERN = /^\[extracting\] (\d+)$/;

/** A finished document: the marker column (` `, `!` or `-`), the status, then the rest of the line. */
const EXTRACTION_RESULT_PATTERN = /^[!-]? *\[(ok|error|unsupported)\] (.+)$/;

/** Returns the output verbatim, so the progress reporting is additive to every existing reader. */
export async function readExtractionOutputReportingProgress(
  standardOutput: ReadableStream<Uint8Array>,
  onProgress?: (progress: ExtractionProgress) => void,
): Promise<string> {
  const decoder = new TextDecoder();
  let output = '';
  let unterminatedLine = '';
  let completed = 0;
  let total: number | null = null;

  // A Windows run ends every line with a carriage return.
  const consumeLine = (rawLine: string): void => {
    const line = rawLine.replace(/\r$/, '');
    const totalMatch = line.match(EXTRACTION_TOTAL_PATTERN);
    if (totalMatch) {
      total = Number(totalMatch[1]);
      return;
    }
    const resultMatch = line.match(EXTRACTION_RESULT_PATTERN);
    if (!resultMatch) return;
    completed++;
    onProgress?.({
      status:              resultMatch[1] as ExtractionProgress['status'],
      documentDescription: resultMatch[2]!,
      completed,
      total,
    });
  };

  const takeCompleteLines = (text: string): void => {
    output += text;
    unterminatedLine += text;
    const lines = unterminatedLine.split('\n');
    unterminatedLine = lines.pop()!;
    for (const line of lines) consumeLine(line);
  };

  for await (const chunk of standardOutput) takeCompleteLines(decoder.decode(chunk, { stream: true }));
  // Flush a multi-byte character split across the final chunk.
  takeCompleteLines(decoder.decode());
  // A last line the script left unterminated still reports a finished document.
  if (unterminatedLine) consumeLine(unterminatedLine);
  return output;
}

/** The output without the machine-only `[extracting] N` line, which both commands already announce. */
export function extractionOutputForDisplay(extractOutput: string): string {
  return extractOutput
    .split('\n')
    .filter((line) => !EXTRACTION_TOTAL_PATTERN.test(line.replace(/\r$/, '')))
    .join('\n');
}
