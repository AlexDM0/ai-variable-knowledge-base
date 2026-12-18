/** The one finding shape every check reports: where, how bad, which rule, what is wrong. */
export interface Finding {
  subject:  string; // what the finding is about, e.g. a card path relative to the summaries directory
  severity: 'error' | 'warning';
  rule:     string;
  message:  string;
}

/** Grouped by subject, errors first: relies on "error" sorting before "warning" alphabetically. */
export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => a.subject.localeCompare(b.subject) || a.severity.localeCompare(b.severity));
}

/** Errors block a checkpoint, warnings do not — so callers almost always need this count, not the total. */
export function countErrors(findings: Finding[]): number {
  return findings.filter((finding) => finding.severity === 'error').length;
}
