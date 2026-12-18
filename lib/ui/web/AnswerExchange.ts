/**
 * A tab's question and its answer, held together, and the text its live region says — a reducer with
 * no React, so `lib/ui/AnswerExchange.spec.ts` can run it. The region is empty while a question is out,
 * says one sentence per answer from that answer's own question, and makes every answer a new text
 * (every second one carries a trailing no-break space) so an identical sentence is still announced.
 * It imports types only, so the spec can run its text on its own.
 */
import type { ApiError } from './Api';

/** Never kept with a question asked since. */
export interface HeldAnswer<Question, Answer> {
  question:     Question;
  answer:       Answer;
  /** What makes two identical answers two texts. */
  answerNumber: number;
}

export interface AnswerExchange<Question, Answer> {
  /** Its answer may still be on its way; asked again after a rebuild. */
  asked:           Question | null;
  /** An answer carrying any other ticket belongs to a superseded question and is dropped. */
  awaitedTicket:   number;
  waiting:         boolean;
  answered:        HeldAnswer<Question, Answer> | null;
  error:           ApiError | null;
  /** Failures included, so the numbering never restarts. */
  answersReceived: number;
}

export type AnswerExchangeEvent<Question, Answer> =
  | { kind: 'asked'; ticket: number; question: Question }
  | { kind: 'answered'; ticket: number; answer: Answer }
  | { kind: 'failed'; ticket: number; error: ApiError };

export const NOTHING_ASKED_YET: AnswerExchange<never, never> = {
  asked: null, awaitedTicket: 0, waiting: false, answered: null, error: null, answersReceived: 0
};

/** Read aloud by nothing, yet a change to the region's text. Spelled by code point so the source shows it. */
const EVERY_OTHER_ANSWER_MARK = String.fromCodePoint(0x00a0);

export function answerExchangeAfter<Question, Answer>(
  exchange: AnswerExchange<Question, Answer>,
  event: AnswerExchangeEvent<Question, Answer>,
): AnswerExchange<Question, Answer> {
  if (event.kind === 'asked') {
    return {
      ...exchange,
      asked:         event.question,
      awaitedTicket: event.ticket,
      waiting:       true,
    };
  }
  if (event.ticket !== exchange.awaitedTicket || exchange.asked === null) return exchange;
  if (event.kind === 'failed') {
    return {
      ...exchange,
      waiting:  false,
      answered: null,
      error:    event.error,
    };
  }
  const answerNumber = exchange.answersReceived + 1;
  return {
    ...exchange,
    waiting:         false,
    answered:        { question: exchange.asked, answer: event.answer, answerNumber },
    error:           null,
    answersReceived: answerNumber,
  };
}

export function liveRegionTextOf<Question, Answer>(
  exchange: AnswerExchange<Question, Answer>,
  sentenceFor: (answer: Answer, question: Question) => string,
): string {
  if (exchange.waiting || exchange.answered === null) return '';
  const { question, answer, answerNumber } = exchange.answered;
  const sentence = sentenceFor(answer, question);
  return answerNumber % 2 === 0 ? `${sentence}${EVERY_OTHER_ANSWER_MARK}` : sentence;
}
