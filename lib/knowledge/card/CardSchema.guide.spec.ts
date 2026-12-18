/** `skill/card-guide.md` mentions every card field and none of the retired ones. Mention, not correctness. */
import { readFileSync }                                                   from 'fs';
import { join }                                                           from 'path';
import { describe, expect, test }                                         from 'bun:test';
import { SKILL_ROOT }                                                     from '../../tooling/dev/CliProcess';
import { emptyCardDocument, RETIRED_CARD_FIELDS, RETIRED_CARD_SUBFIELDS } from './CardSchema';

const GUIDE_PATH = join(SKILL_ROOT, 'card-guide.md');

/** Fields the guide need not mention: bookkeeping vkb writes, never an author's decision. */
const FIELDS_VKB_OWNS: readonly string[] = ['schemaVersion'];

/** Derived fields the guide must still name, because an author will reach for them. */
const DERIVED_FIELDS: readonly string[] = ['sources', 'sourceVersion', 'confidential'];

describe('skill/card-guide.md', () => {
  const guide = readFileSync(GUIDE_PATH, 'utf8');

  /** The guide's bullet for one field: from `- \`<field>\`` to the next unindented bullet. */
  function guideBulletFor(field: string): string {
    const start = guide.indexOf(`- \`${field}\``);
    if (start < 0) return '';
    const next = guide.indexOf('\n- `', start + 1);
    return next < 0 ? guide.slice(start) : guide.slice(start, next);
  }

  test('names every field of a card', () => {
    const undocumented = Object.keys(emptyCardDocument())
      .filter((field) => !FIELDS_VKB_OWNS.includes(field))
      .filter((field) => !guide.includes(`\`${field}`));

    expect(
      undocumented,
      `card-guide.md never mentions ${undocumented.join(', ')}. A field an author is never told about ` +
        'is a field that gets left empty — write a sentence for it, or add it to FIELDS_VKB_OWNS with the reason.',
    ).toEqual([]);
  });

  test('still says which fields are not the author\'s to write', () => {
    for (const field of DERIVED_FIELDS) expect(guide, `card-guide.md should name ${field} as derived`).toContain(`\`${field}\``);
    expect(guide).toContain('card fill');
  });

  test('describes a JSON card, not the Markdown one it replaced', () => {
    expect(guide).not.toContain('## Entities');
    expect(guide).not.toContain('- **Source:**');
    expect(guide).toContain('vkb card fill');
  });

  test('describes none of the retired fields', () => {
    // Matched in code quotes and as a JSON key; the plain words stay allowed.
    const described = RETIRED_CARD_FIELDS.filter((field) => guide.includes(`\`${field}`) || guide.includes(`"${field}"`));
    expect(
      described,
      `card-guide.md still describes ${described.join(', ')}, which the schema retired — a card no longer has ` +
        'such a field, so an agent following the guide would write into nothing.',
    ).toEqual([]);
  });

  test('describes none of the retired subfields either', () => {
    // Scoped to the field's own bullet: `status` still has a live `value`.
    const described = RETIRED_CARD_SUBFIELDS
      .filter(({ field, subfield }) => guideBulletFor(field).includes(`"${subfield}":`) || guide.includes(`\`${field}.${subfield}\``))
      .map(({ field, subfield }) => `${field}.${subfield}`);
    expect(
      described,
      `card-guide.md still describes ${described.join(', ')} — \`vkb card fill\` drops those keys, so an agent ` +
        'copying the example sends fields that go nowhere.',
    ).toEqual([]);
  });
});
