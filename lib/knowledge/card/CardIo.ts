/**
 * The one boundary where bytes on disk become a validated `CardDocument` and back, and where an
 * older card crosses to the current schema without a migration step.
 */
import { writeFileAtomically } from '../../platform/AtomicFile';
import {
  CARD_SCHEMA_VERSION,
  emptyCardDocument,
  RETIRED_CARD_FIELDS,
  RETIRED_CARD_SUBFIELDS,
  validateCardDocument,
  type CardDocument
} from './CardSchema';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A copy with only the listed retired fields and subfields removed (an unknown key may be a later
 * build's field) and the current version stamped. Subfields are removed from a copy of their
 * container, because the shallow spread shares nested values with the caller's card. Strips, never adopts.
 */
function inCurrentSchemaShape(card: Record<string, unknown>): Record<string, unknown> {
  const current: Record<string, unknown> = { ...card };
  for (const retiredField of RETIRED_CARD_FIELDS) delete current[retiredField];
  for (const { field, subfield } of RETIRED_CARD_SUBFIELDS) {
    const container = current[field];
    if (!isPlainObject(container)) continue;
    const withoutTheSubfield: Record<string, unknown> = { ...container };
    delete withoutTheSubfield[subfield];
    current[field] = withoutTheSubfield;
  }
  current['schemaVersion'] = CARD_SCHEMA_VERSION;
  return current;
}

/**
 * A legacy `date.value` moved into an empty `date.text`, so the date is not lost at the first save.
 * Load path only: on save it would bring back a `date.text` a reader deliberately cleared.
 */
function withALegacyDateAdopted(current: Record<string, unknown>, asStored: Record<string, unknown>): Record<string, unknown> {
  const storedDate = asStored['date'];
  const currentDate = current['date'];
  if (!isPlainObject(storedDate) || !isPlainObject(currentDate)) return current;
  if (String(currentDate['text'] ?? '').trim()) return current;
  const legacyValue = storedDate['value'];
  if (typeof legacyValue !== 'string' || !legacyValue.trim()) return current;
  return { ...current, date: { ...currentDate, text: legacyValue } };
}

export async function loadCard(absoluteCardPath: string): Promise<CardDocument> {
  const text = await Bun.file(absoluteCardPath).text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Never the parser's message: it quotes card prose, and this message reaches agents.
    throw new Error(`${absoluteCardPath} is not valid JSON (open it in an editor that checks JSON to see where)`);
  }
  // Validated before stamping, or a card from a newer vkb would read as current.
  const problems = validateCardDocument(parsed);
  if (problems.length) {
    const listed = problems.map((problem) => `  ${problem.location || '(card)'}: ${problem.message}`).join('\n');
    throw new Error(`${absoluteCardPath} does not match card schema v${CARD_SCHEMA_VERSION}:\n${listed}`);
  }
  // Defaults under the file's values: an older card lacks fields added since.
  const asStored = parsed as Record<string, unknown>;
  return { ...emptyCardDocument(), ...(withALegacyDateAdopted(inCurrentSchemaShape(asStored), asStored) as unknown as CardDocument) };
}

/**
 * Validated before writing and before stamping. Retired names are stripped again because a card cast
 * around the compiler could still carry them. Written atomically: cards are read while being written.
 * The caller's object is not mutated.
 */
export async function saveCard(absoluteCardPath: string, card: CardDocument): Promise<void> {
  const problems = validateCardDocument(card);
  if (problems.length) {
    const listed = problems.map((problem) => `  ${problem.location || '(card)'}: ${problem.message}`).join('\n');
    throw new Error(`refusing to write an invalid card to ${absoluteCardPath}:\n${listed}`);
  }
  const written = inCurrentSchemaShape(card as unknown as Record<string, unknown>);
  await writeFileAtomically(absoluteCardPath, `${JSON.stringify(written, null, 2)}\n`);
}
