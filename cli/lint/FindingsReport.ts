/**
 * Printing findings and turning them into an exit code — shared by `vkb lint` and `vkb new --done`,
 * because a CI script reads the exit code and the two must agree on it.
 */
import { countErrors, type Finding } from '../../lib/knowledge/lint/FindingUtil';

function printFindingLines(findings: Finding[]): void {
  if (findings.length) console.log('');
  for (const finding of findings) {
    console.log(`${finding.severity === 'error' ? 'ERROR  ' : 'warning'}  ${finding.subject}: ${finding.message}  (${finding.rule})`);
  }
}

/** Print lint findings; returns the number of errors. */
export function reportLintFindings(cardCount: number, findings: Finding[]): number {
  const errorCount = countErrors(findings);
  const warningCount = findings.length - errorCount;
  console.log(`Linted ${cardCount} card(s): ${errorCount} error(s), ${warningCount} warning(s).`);
  printFindingLines(findings);
  return errorCount;
}
