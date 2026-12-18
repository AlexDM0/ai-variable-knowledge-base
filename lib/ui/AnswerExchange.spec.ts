/**
 * `lib/ui/web/AnswerExchange.ts`, executed from its own text: one sentence per answer, from that
 * answer's own question, and a new text for every answer. Read rather than imported because rule 3 of
 * `lib/ImportDirection.spec.ts` forbids `lib/ui/` importing `lib/ui/web/`; the first assertion checks the
 * module imports only types.
 */
import { readFileSync }                       from 'fs';
import { join }                               from 'path';
import { expect, test }                       from 'bun:test';
import { LIB_ROOT }                           from '../platform/ToolRoot';
import type { SearchRequest, SearchResponse } from './Contracts';

const EXCHANGE_MODULE_PATH = join(LIB_ROOT, 'ui', 'web', 'AnswerExchange.ts');

/** Opaque here. */
type Exchange = Readonly<Record<string, unknown>>;
type ExchangeEvent =
  | { kind: 'asked'; ticket: number; question: SearchRequest }
  | { kind: 'answered'; ticket: number; answer: SearchResponse }
  | { kind: 'failed'; ticket: number; error: unknown };
interface ShippedExchangeModule {
  NOTHING_ASKED_YET: Exchange;
  answerExchangeAfter(exchange: Exchange, event: ExchangeEvent): Exchange;
  liveRegionTextOf(exchange: Exchange, sentenceFor: (answer: SearchResponse, question: SearchRequest) => string): string;
}

function shippedExchangeModule(): ShippedExchangeModule {
  const source = readFileSync(EXCHANGE_MODULE_PATH, 'utf8');
  const valueImports = (source.match(/^\s*import\b.*$/gm) ?? []).filter((line) => !/^\s*import type\b/.test(line));
  expect(valueImports, 'AnswerExchange.ts imports types and nothing else, so running its text on its own runs all of it').toEqual([]);
  const javaScript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
  const withoutExportKeywords = javaScript.replace(/^export\s+(?=(?:function|const)\b)/gm, '');
  expect(withoutExportKeywords, 'every export was a declaration the replacement above could unwrap').not.toMatch(/^\s*(?:export|import)\b/m);
  return new Function(`${withoutExportKeywords}\nreturn { NOTHING_ASKED_YET, answerExchangeAfter, liveRegionTextOf };`)() as ShippedExchangeModule;
}

const shipped = shippedExchangeModule();

function questionFor(query: string): SearchRequest {
  return {
    query, also: [], top: null, category: null
  };
}

/** Nothing but the count is read. */
function answerWith(documentCount: number): SearchResponse {
  return { documents: Array.from({ length: documentCount }, (_unused, index) => ({ doc: `Example ${index}.docx` })) } as unknown as SearchResponse;
}

function sentenceFor(answer: SearchResponse, question: SearchRequest): string {
  return `${answer.documents.length} results for "${question.query}"`;
}

/** From a tab that has asked nothing. */
function regionTextsThrough(events: readonly ExchangeEvent[]): string[] {
  let exchange = shipped.NOTHING_ASKED_YET;
  return events.map((event) => {
    exchange = shipped.answerExchangeAfter(exchange, event);
    return shipped.liveRegionTextOf(exchange, sentenceFor);
  });
}

/** Each time the region changes to a text that says something. */
function spokenFrom(regionTexts: readonly string[]): string[] {
  const spoken: string[] = [];
  let previous = '';
  for (const text of regionTexts) {
    if (text !== previous && text.trim() !== '') spoken.push(text.trim());
    previous = text;
  }
  return spoken;
}

test('an answer is said once, when it lands, in the words of the question it answers', () => {
  const regionTexts = regionTextsThrough([
    { kind: 'asked', ticket: 1, question: questionFor('budget') },
    { kind: 'answered', ticket: 1, answer: answerWith(3) },
  ]);
  expect(regionTexts[0], 'nothing is said while the question is out').toBe('');
  expect(spokenFrom(regionTexts)).toEqual(['3 results for "budget"']);
});

test('a new question is never said with the old answer, and an answer to a superseded one never lands', () => {
  const regionTexts = regionTextsThrough([
    { kind: 'asked', ticket: 1, question: questionFor('budget') },
    { kind: 'answered', ticket: 1, answer: answerWith(3) },
    { kind: 'asked', ticket: 2, question: questionFor('begroting') },
    { kind: 'asked', ticket: 3, question: questionFor('jaarplan') },
    // Ticket 2's answer arrives after ticket 3 was asked, so nobody is waiting on it.
    { kind: 'answered', ticket: 2, answer: answerWith(7) },
    // The same count as the answer before it.
    { kind: 'answered', ticket: 3, answer: answerWith(3) },
  ]);
  expect(regionTexts.slice(2, 5), 'silent from the new question until its own answer').toEqual(['', '', '']);
  expect(spokenFrom(regionTexts)).toEqual(['3 results for "budget"', '3 results for "jaarplan"']);
});

test('the same question asked twice is said twice, and the two texts differ even with nothing between them', () => {
  const regionTexts = regionTextsThrough([
    { kind: 'asked', ticket: 1, question: questionFor('budget') },
    { kind: 'answered', ticket: 1, answer: answerWith(3) },
    { kind: 'asked', ticket: 2, question: questionFor('budget') },
    { kind: 'answered', ticket: 2, answer: answerWith(3) },
  ]);
  expect(spokenFrom(regionTexts)).toEqual(['3 results for "budget"', '3 results for "budget"']);
  // The emptying can land in the same frame as the answer, so the end state alone must be a change.
  expect(regionTexts[3]).not.toBe(regionTexts[1]);
});

test('a failure empties the region, and the answers after it are still told apart', () => {
  const regionTexts = regionTextsThrough([
    { kind: 'asked', ticket: 1, question: questionFor('budget') },
    { kind: 'answered', ticket: 1, answer: answerWith(3) },
    { kind: 'asked', ticket: 2, question: questionFor('budget') },
    { kind: 'failed', ticket: 2, error: new Error('The vkb open server did not answer.') },
    { kind: 'asked', ticket: 3, question: questionFor('budget') },
    { kind: 'answered', ticket: 3, answer: answerWith(3) },
  ]);
  expect(regionTexts[3], 'the alert beside the form says the failure; the region says nothing').toBe('');
  expect(spokenFrom(regionTexts)).toEqual(['3 results for "budget"', '3 results for "budget"']);
  expect(regionTexts[5]).not.toBe(regionTexts[1]);
});
