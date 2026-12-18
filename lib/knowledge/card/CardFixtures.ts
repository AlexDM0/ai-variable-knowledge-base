/** Card fixtures for tests: a valid, non-stub card overridden field by field. */
import { mkdirSync, writeFileSync }             from 'fs';
import { dirname }                              from 'path';
import { emptyCardDocument, type CardDocument } from './CardSchema';

export function testCard(overrides: Partial<CardDocument> = {}): CardDocument {
  return {
    ...emptyCardDocument(),
    sourceVersion: 1,
    title:         'Test card',
    sources:       ['Category/Document.pptx'],
    date:          { text: '2026-01-01' },
    status:        { text: 'current', value: 'current' },
    purpose:       'What this document is for.',
    keyPoints:     '- One substantive point.',
    ...overrides,
  };
}

export function writeTestCardSync(absolutePath: string, overrides: Partial<CardDocument> = {}): CardDocument {
  const card = testCard(overrides);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, `${JSON.stringify(card, null, 2)}\n`);
  return card;
}
