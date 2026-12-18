/**
 * `vkb lint`: `lintReport` is the data (the `--json` document plus the exit code, also served to
 * `vkb open`), `lintCommand` parses, prints and exits. Refusals throw `OperationRefusal`.
 */
import { existsSync }                                               from 'fs';
import { join, relative }                                           from 'path';
import { extractionCoverageGaps }                                   from '../../lib/content/extraction/ExtractionMeta';
import { loadManifest }                                             from '../../lib/corpus/Manifest';
import { allowedDocuments, loadSourceLabels }                       from '../../lib/corpus/SourceLabels';
import { countErrors }                                              from '../../lib/knowledge/lint/FindingUtil';
import { lintCards }                                                from '../../lib/knowledge/lint/Lint';
import { EXTRACTION_ROOT }                                          from '../../lib/platform/ExtractionLayout';
import { SUMMARIES, WORK_ROOT, requireConfig }                      from '../../lib/platform/Paths';
import { toPosixPath }                                              from '../../lib/platform/Platform';
import { OperationRefusal, type LintJsonDocument, type LintReport } from '../../lib/ui/Contracts';
import type { ArgumentParser }                                      from '../arguments/ArgumentParser';
import { printExtractionCoverageGaps }                              from '../status/CorpusNotices';
import { reportLintFindings }                                       from './FindingsReport';

/** A missing subfolder is refused rather than reported as a clean run of zero cards. */
export async function lintReport(subfolder: string | null): Promise<LintReport> {
  const cardsDirectory = subfolder ? join(SUMMARIES, subfolder) : SUMMARIES;
  if (subfolder && !existsSync(cardsDirectory)) {
    throw new OperationRefusal(
      404,
      `No such subfolder: "${subfolder}" (looked for ${toPosixPath(relative(WORK_ROOT, cardsDirectory))}/).\n` +
        '  Run `vkb lint` without an argument to check the whole corpus.',
    );
  }
  const { cardCount, findings } = await lintCards(cardsDirectory);
  // Corpus-wide, so only asked on an unscoped run; `null` (not `[]`) says the question was not asked.
  // `allowedDocuments`, because the manifest can still hold documents a fresh label commit ignores.
  const coverageGaps = subfolder
    ? null
    : extractionCoverageGaps(allowedDocuments(await loadManifest(), await loadSourceLabels()).map(([documentPath]) => documentPath));
  return {
    cardCount,
    findings,
    extractionCoverageGaps: coverageGaps,
    exitCode:               countErrors(findings) ? 1 : 0,
  };
}

export async function lintCommand(commandArguments: ArgumentParser): Promise<void> {
  const { flag, positional, rejectExtraPositionals } = commandArguments;
  requireConfig();
  rejectExtraPositionals(1, 'vkb lint [<subfolder>] [--json]');
  let report: LintReport;
  try {
    report = await lintReport(positional() ?? null);
  } catch (error) {
    if (!(error instanceof OperationRefusal)) throw error;
    console.error(error.message);
    process.exit(1);
  }
  const { exitCode, ...jsonDocument } = report;
  if (flag('json')) {
    console.log(JSON.stringify(jsonDocument satisfies LintJsonDocument, null, 1));
    if (exitCode) process.exit(1);
    return;
  }
  const { cardCount, findings } = report;
  const cardErrorCount = reportLintFindings(cardCount, findings);
  if (cardErrorCount) {
    if (findings.some((finding) => finding.severity === 'error' && finding.rule.startsWith('anchor-'))) {
      console.log(
        '\nAn anchor a card cites must be one `vkb search` can return for that document.' +
          `\nCheck each against ${toPosixPath(relative(WORK_ROOT, EXTRACTION_ROOT))}/ and correct the card, or drop the anchor.`,
      );
    }
    if (findings.some((finding) => finding.severity === 'error' && (finding.rule === 'card-is-stub' || finding.rule === 'card-adopted'))) {
      console.log('\nA stub or adopted card is a form vkb filled in, not a reading of the document — `vkb new` lists them with their card paths.');
    }
  }
  printExtractionCoverageGaps(report.extractionCoverageGaps ?? []);
  if (cardErrorCount) process.exit(1);
}
