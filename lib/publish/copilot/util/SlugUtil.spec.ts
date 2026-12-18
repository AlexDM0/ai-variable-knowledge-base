import { describe, expect, test }          from 'bun:test';
import { MAXIMUM_SLUG_CHARS, slugifyName } from './SlugUtil';

describe('slugifyName', () => {
  // A change to any row renames pack directories already written to disk.
  const frozenSlugs: ReadonlyArray<readonly [string, string]> = [
    ['Alex Example',                 'alex-example'],
    ['Alex Exámple',                 'alex-example'],
    ['Vereniging Wonen en Omgeving', 'vereniging-wonen-en-omgeving'],
    ['ALL CAPS',                     'all-caps'],
    ['  spaced  out  ',              'spaced-out'],
    ['a--b__c',                      'a-b-c'],
    ['Example Agency (EXA)',         'example-agency-exa'],
    ['2024 Q3 Review',               '2024-q3-review'],
    ['Пример Организации',           'пример-организации'],
    ['日本語のテキスト',                '日本語のテキスト'],
    // Æ, Ø, Ł and ß have no NFKD decomposition and are kept; ó, ź, ë and ü decompose and fold.
    ['Ærø Øst',                      'ærø-øst'],
    ['Łódź Wschód',                  'łodz-wschod'],
    ['Zoë Müller-Groß',              'zoe-muller-groß'],
    ['---',                          ''],
  ];

  test.each(frozenSlugs)('slugifyName(%p) === %p', (name, expected) => {
    expect(slugifyName(name)).toBe(expected);
  });

  test('the frozen table still covers the non-ASCII cases it was written for', () => {
    const inputs = frozenSlugs.map(([name]) => name);
    expect(inputs).toContain('Пример Организации');
    expect(inputs).toContain('Ærø Øst');
    expect(inputs).toContain('Łódź Wschód');
    expect(inputs.length).toBeGreaterThanOrEqual(14);
  });

  test('caps at MAXIMUM_SLUG_CHARS and strips the dash the cut can leave behind', () => {
    const name = 'Directorate of Very Long Organizational Names and Other Things';
    expect(slugifyName(name)).toBe('directorate-of-very-long-organizational-names-and-other-thin');
    expect(slugifyName(name).length).toBe(MAXIMUM_SLUG_CHARS);
    expect(slugifyName('abcdefghij klmnopqrst uvwxyzabcd efghijklmn opqrstuvwx y')).not.toMatch(/-$/);
  });

  test('is idempotent — slugging a slug changes nothing', () => {
    for (const [name] of frozenSlugs) {
      expect(slugifyName(slugifyName(name))).toBe(slugifyName(name));
    }
  });
});
