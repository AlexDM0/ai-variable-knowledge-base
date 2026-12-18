import { describe, expect, test }                  from 'bun:test';
import { countErrors, sortFindings, type Finding } from './FindingUtil';

function finding(subject: string, severity: Finding['severity'], rule: string): Finding {
  return {
    subject,
    severity,
    rule,
    message: `${rule} on ${subject}`,
  };
}

describe('sortFindings', () => {
  test('groups by subject and puts errors before warnings within a subject', () => {
    const sorted = sortFindings([
      finding('b-card.json', 'warning', 'stub'),
      finding('a-card.json', 'warning', 'adopted'),
      finding('b-card.json', 'error',   'anchor-missing'),
      finding('a-card.json', 'error',   'card-unreadable'),
    ]);
    expect(sorted.map((entry) => `${entry.subject}/${entry.severity}`)).toEqual([
      'a-card.json/error',
      'a-card.json/warning',
      'b-card.json/error',
      'b-card.json/warning',
    ]);
  });

  test('leaves the caller\'s array alone', () => {
    const original = [finding('z.json', 'warning', 'stub'), finding('a.json', 'error', 'anchor-missing')];
    const before = original.map((entry) => entry.subject);
    sortFindings(original);
    expect(original.map((entry) => entry.subject)).toEqual(before);
  });
});

describe('countErrors', () => {
  test('counts errors and no warnings', () => {
    expect(countErrors([
      finding('a.json', 'error',   'anchor-missing'),
      finding('a.json', 'warning', 'stub'),
      finding('b.json', 'error',   'card-unreadable'),
      finding('c.json', 'warning', 'process-trace'),
    ])).toBe(2);
  });

  test('is zero when every finding is a warning, and zero on nothing at all', () => {
    expect(countErrors([finding('a.json', 'warning', 'stub')])).toBe(0);
    expect(countErrors([])).toBe(0);
  });
});
