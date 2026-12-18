/**
 * Findings in reported order, as `cli/lint/FindingsReport.ts` lays out a line. The rule is always shown:
 * it is the name an agent acts on.
 */
import type { Finding } from '../Contracts';

export interface FindingRowFacts {
  severity: 'error' | 'warning';
  subject:  string;
  message:  string;
  /** Null for a row that is not a lint rule's. */
  rule:     string | null;
}

export function findingRowFactsOf(finding: Finding): FindingRowFacts {
  return {
    severity: finding.severity === 'error' ? 'error' : 'warning', subject: finding.subject, message: finding.message, rule: finding.rule
  };
}

export function FindingList({ rows, label }: { rows: readonly FindingRowFacts[]; label: string }) {
  return (
    <ul className="finding-list" aria-label={label}>
      {rows.map((row, index) => (
        <li key={`${row.subject}#${row.rule ?? ''}#${index}`} className="finding-row">
          <span className={`severity severity-${row.severity}`}>{row.severity === 'error' ? 'Error' : 'Warning'}</span>
          <span className="finding-subject">{row.subject}</span>
          <span className="finding-message">{row.message}</span>
          {row.rule ? <span className="finding-rule">{row.rule}</span> : null}
        </li>
      ))}
    </ul>
  );
}
