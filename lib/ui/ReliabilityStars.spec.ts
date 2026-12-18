/**
 * The page's star glyphs are `describeReliability`'s, value for value. `lib/ui/web/ReliabilityStars.ts`
 * is transpiled and run here rather than imported, because rule 3 of `lib/ImportDirection.spec.ts`
 * forbids `lib/ui/` importing `lib/ui/web/`; the first assertion checks it imports nothing.
 */
import { readdirSync, readFileSync } from 'fs';
import { join }                      from 'path';
import { expect, test }              from 'bun:test';
import { LIB_ROOT }                  from '../platform/ToolRoot';

const WEB_DIRECTORY = join(LIB_ROOT, 'ui', 'web');
const STARS_MODULE_NAME = 'ReliabilityStars.ts';

function shippedReliabilityLabel(): (reliability: number) => string {
  const source = readFileSync(join(WEB_DIRECTORY, STARS_MODULE_NAME), 'utf8');
  expect(source, 'ReliabilityStars.ts imports nothing, so running its text on its own runs all of it').not.toMatch(/^\s*import\b/m);
  const javaScript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
  const withoutExportKeywords = javaScript.replace(/^export\s+(?=(?:function|const)\b)/gm, '');
  expect(withoutExportKeywords, 'every export was a declaration the replacement above could unwrap').not.toMatch(/^\s*export\b/m);
  return new Function(`${withoutExportKeywords}\nreturn reliabilityLabel;`)() as (reliability: number) => string;
}

test('the page\'s star glyphs are describeReliability\'s, value for value', async () => {
  const shippedLabel = shippedReliabilityLabel();
  const { describeReliability } = await import('../corpus/SourceLabels');
  for (let halfStep = 0; halfStep <= 20; halfStep += 1) {
    const rating = halfStep / 20;
    expect(shippedLabel(rating), `the page and describeReliability disagree about ${rating}`).toBe(describeReliability(rating));
  }
  // Finer than the screen's steps, and out of range, as a hand edit may leave.
  for (const handEditedRating of [0.07, 0.24, 0.25, 0.26, 0.749, 0.999, -0.2, 1.4]) {
    expect(shippedLabel(handEditedRating), `the page and describeReliability disagree about ${handEditedRating}`).toBe(describeReliability(handEditedRating));
  }
});

test('no other page module spells a star, so this is the page\'s one spelling', () => {
  const pageModules = readdirSync(WEB_DIRECTORY).filter((fileName) => /\.tsx?$/.test(fileName) && fileName !== STARS_MODULE_NAME);
  expect(pageModules.length, 'the walk found the page\'s modules').toBeGreaterThan(5);
  // Strings kept: a glyph in a string or JSX text is exactly the second spelling this looks for.
  const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const spellingStars = pageModules.filter((fileName) => /[★☆]/.test(withoutComments(readFileSync(join(WEB_DIRECTORY, fileName), 'utf8'))));
  expect(spellingStars).toEqual([]);
  // The other direction, so the test cannot pass by the page having stopped showing ratings.
  const readingTheModule = pageModules.filter((fileName) => readFileSync(join(WEB_DIRECTORY, fileName), 'utf8').includes('from \'./ReliabilityStars\''));
  expect(readingTheModule.length, 'a page module spells ratings through ReliabilityStars.ts').toBeGreaterThan(0);
});
