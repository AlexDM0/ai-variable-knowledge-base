/**
 * What `vkb doc` prints, through the real binary: facts always, the card only on `--card`, and the
 * two trust axes kept apart — a person's rating and the agent's estimate on the card.
 */
import { expect, test }                   from 'bun:test';
import { runVkb }                         from '../../lib/tooling/dev/CliProcess';
import { cardStating, withScratchCorpus } from '../../lib/tooling/dev/CompileScratchCorpus';

const DECK = 'Vendor decks/Roadmap.pptx';
const CONTRACT = 'Vendor decks/Contract 2025 (signed).pdf';

/** A corpus whose vendor folder is rated, with one document rated on its own path. */
const RATED_LABELS = {
  mode:            'blacklist',
  labels:          {},
  reliabilityMode: 'opt-out',
  reliability:     { 'Vendor decks': 0.4, [CONTRACT]: 1 },
};

/** The same corpus with nothing rated and the other default in force. */
const OPT_IN_LABELS = {
  mode: 'blacklist', labels: {}, reliabilityMode: 'opt-in', reliability: {},
};

/** One marker word per prose field of the card; only that card could print any of them. */
const CARD_FIELD_MARKERS = {
  title:        'quokka',
  purpose:      'wombat',
  keyPoints:    'numbat',
  qualityBasis: 'bilby',
};
const CARD_FIELD_SENTINELS = {
  title:        `Sentinel title ${CARD_FIELD_MARKERS.title}`,
  purpose:      `Sentinel purpose ${CARD_FIELD_MARKERS.purpose}.`,
  keyPoints:    `- **Sentinel key point** ${CARD_FIELD_MARKERS.keyPoints}.`,
  qualityBasis: `Sentinel basis ${CARD_FIELD_MARKERS.qualityBasis}.`,
};

function corpusWith(labels: unknown | null, cardOverrides: (card: ReturnType<typeof cardStating>) => void = () => {}) {
  const deckCard = cardStating(DECK);
  cardOverrides(deckCard);
  return {
    cards: { 'Vendor - Roadmap': deckCard, 'Vendor - Contract': cardStating(CONTRACT) },
    files: labels ? { '.vkb/labels.json': JSON.stringify(labels) } : {},
  };
}

const corpusWithSentinelCard = () => corpusWith(null, (card) => {
  card.title = CARD_FIELD_SENTINELS.title;
  card.purpose = CARD_FIELD_SENTINELS.purpose;
  card.keyPoints = CARD_FIELD_SENTINELS.keyPoints;
  card.quality = { estimate: 0.7, basis: CARD_FIELD_SENTINELS.qualityBasis };
});

function sentinelsIn(text: string): string[] {
  return Object.values(CARD_FIELD_MARKERS).filter((marker) => text.includes(marker));
}

test('without --card, vkb doc names the card and prints no text from any of its fields', async () => {
  await withScratchCorpus(corpusWithSentinelCard(), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    // Agents run this view, so the card is named and located and nothing more.
    expect(sentinelsIn(result.standardOutput)).toEqual([]);
    expect(result.standardOutput).toContain('Card: ');
    expect(result.standardOutput).toContain('Vendor - Roadmap.json');
    expect(result.standardOutput).not.toContain('## Purpose');
    expect(result.standardOutput).not.toContain('Quality estimate:');
    expect(result.standardOutput).toContain('A person reads it in `vkb open`.');
    expect(result.standardOutput).not.toContain('--card');
  });
}, 30000);

test('an adopted card is said to be adopted and not yet re-read, never "written against v0"', async () => {
  // The stored `"adopted"` reads as the sentinel 0, so an adopted card reaches the stale warning.
  const layout = {
    ...corpusWith(null, (card) => {
      card.sourceVersion = 'adopted';
    }),
    files: {
      'kb/manifest.json': JSON.stringify({
        files: {
          [DECK]: {
            path: DECK, sha256: 'a'.repeat(64), size: 1, mtime: '2026-01-01T00:00:00Z', version: 3, status: 'active'
          },
        },
      }),
    },
  };
  await withScratchCorpus(layout, async (workingDirectory) => {
    const result = await runVkb(['doc', DECK], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    expect(result.standardOutput).toContain('adopted by `vkb card move` and has not been re-read against this document yet');
    expect(result.standardOutput).toContain('the document is at v3');
    expect(result.standardOutput).not.toContain('v0');
  });
}, 30000);

test('--card renders the card, every prose field in it', async () => {
  await withScratchCorpus(corpusWithSentinelCard(), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK, '--card'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    expect(sentinelsIn(result.standardOutput)).toEqual(Object.values(CARD_FIELD_MARKERS));
    expect(result.standardOutput).toContain('## Purpose');
  });
}, 30000);

test('--card --json is the card as stored, in the envelope --json printed before the split, numbered for the v3 card it carries', async () => {
  await withScratchCorpus(corpusWithSentinelCard(), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK, '--card', '--json'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    const payload = JSON.parse(result.standardOutput);
    // Asserted beside the card schema version, so a schema bump that leaves the envelope's number fails.
    expect(payload.schemaVersion).toBe(4);
    expect(payload.card.document.schemaVersion).toBe(3);
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'documentPath', 'manifest', 'history', 'imageRead', 'reliability', 'card']);
    expect(Object.keys(payload.card)).toEqual(['path', 'absolutePath', 'staleAgainstVersion', 'document']);
    expect(payload.card.document.title).toBe(CARD_FIELD_SENTINELS.title);
    expect(payload.card.document.purpose).toBe(CARD_FIELD_SENTINELS.purpose);
    expect(payload.card.document.keyPoints).toBe(CARD_FIELD_SENTINELS.keyPoints);
    expect(payload.card.document.quality).toEqual({ estimate: 0.7, basis: CARD_FIELD_SENTINELS.qualityBasis });
  });
}, 30000);

test('--json alone carries the facts and the card\'s location, and no text from the card', async () => {
  await withScratchCorpus(corpusWithSentinelCard(), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK, '--json'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    expect(sentinelsIn(result.standardOutput)).toEqual([]);
    const payload = JSON.parse(result.standardOutput);
    expect(payload.schemaVersion).toBe(2);
    expect(Object.keys(payload.card)).toEqual(['path', 'absolutePath', 'staleAgainstVersion']);
    expect(payload.card.path).toContain('Vendor - Roadmap.json');
  });
}, 30000);

test('a rated corpus states the rating and the route that produced it', async () => {
  await withScratchCorpus(corpusWith(RATED_LABELS), async (workingDirectory) => {
    const inherited = await runVkb(['doc', DECK, '--card'], { workingDirectory });
    expect(inherited.exitCode, inherited.standardError).toBe(0);
    expect(inherited.standardOutput).toContain('Reliability: ★★☆☆☆ (0.4), inherited from "Vendor decks"');
    expect(inherited.standardOutput.indexOf('Reliability:')).toBeLessThan(inherited.standardOutput.indexOf('## Purpose'));

    const exact = await runVkb(['doc', CONTRACT], { workingDirectory });
    expect(exact.standardOutput).toContain('Reliability: ★★★★★ (1), rated on this document');
  });
}, 30000);

test('a corpus that rates nothing says nothing about reliability', async () => {
  await withScratchCorpus(corpusWith(null), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    // With ratings unused, nothing about them is printed; `--json` carries the value regardless.
    expect(result.standardOutput).not.toContain('Reliability:');
  });
}, 30000);

test('under opt-in an unrated document is told it is unrated, not left at zero stars unexplained', async () => {
  await withScratchCorpus(corpusWith(OPT_IN_LABELS), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    // Zero stars nobody chose would read as a decision, so the default that answered is named.
    expect(result.standardOutput).toContain('Reliability: ☆☆☆☆☆ (0), by the opt-in default (unrated)');
  });
}, 30000);

test('--json carries the resolved rating after imageRead, at schemaVersion 2', async () => {
  await withScratchCorpus(corpusWith(RATED_LABELS), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK, '--json'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    const payload = JSON.parse(result.standardOutput);
    expect(Object.keys(payload)).toEqual(['schemaVersion', 'documentPath', 'manifest', 'history', 'imageRead', 'reliability', 'card']);
    expect(payload.schemaVersion).toBe(2);
    expect(payload.reliability).toEqual({ reliability: 0.4, route: 'inherited', viaPath: 'Vendor decks' });
  });
}, 30000);

test('--json states the rating on an unrated corpus too, where the printed page says nothing', async () => {
  await withScratchCorpus(corpusWith(null), async (workingDirectory) => {
    const result = await runVkb(['doc', DECK, '--json'], { workingDirectory });
    const payload = JSON.parse(result.standardOutput);
    expect(payload.reliability).toEqual({ reliability: 1, route: 'default', viaPath: null });
  });
}, 30000);

test('a card carrying a quality estimate prints it under --card, whatever the corpus decided about reliability', async () => {
  const withBasis = corpusWith(null, (card) => {
    card.quality = {
      estimate: 0.8,
      basis:    '\nFinal and dated, and its figures agree with its own tables.\nNothing in it contradicts the deck it summarizes.',
    };
  });
  await withScratchCorpus(withBasis, async (workingDirectory) => {
    const result = await runVkb(['doc', DECK, '--card'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    // Not gated on `reliabilityIsInUse`: the estimate is card content, labelled as the agent's.
    expect(result.standardOutput).toContain(
      'Quality estimate: 0.8 (the reader\'s estimate) — Final and dated, and its figures agree with its own tables.',
    );
    expect(result.standardOutput).not.toContain('Quality estimate: 0.8 (the reader\'s estimate) — Nothing in it contradicts');
  });
}, 30000);

test('an estimate whose basis is empty prints the number alone, with no dangling dash', async () => {
  const withoutBasis = corpusWith(null, (card) => {
    card.quality = { estimate: 0.2, basis: '' };
  });
  await withScratchCorpus(withoutBasis, async (workingDirectory) => {
    const result = await runVkb(['doc', DECK, '--card'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    expect(result.standardOutput).toContain('Quality estimate: 0.2 (the reader\'s estimate)\n');
  });
}, 30000);
