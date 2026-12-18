/**
 * Image readings through the real CLI: the per-file `data` gate must hold at the write path, in the
 * worklist and at `vkb new --done`, and `vkb context`, `vkb search` and `vkb doc` must each label a
 * reading as authored. Spawned because `lib/platform/Paths.ts` resolves the working directory once
 * at module load.
 */
import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { writeTestCardSync } from '../../knowledge/card/CardFixtures';
import { TOOL_ROOT }         from '../../platform/ToolRoot';
import { tinyPng }           from '../../tooling/dev/TinyImage';

const KB_DIRECTORY = '02 - Knowledgebase';
const ORGANOGRAM = 'Organisatie/organogram EXA.png';

interface CommandResult {
  standardOutput: string;
  standardError:  string;
  exitCode:       number;
}

async function runVkb(workingDirectory: string, args: string[], standardInput?: string): Promise<CommandResult> {
  const started = Bun.spawn(['bun', join(TOOL_ROOT, 'vkb.ts'), ...args], {
    env:    { ...Bun.env, VKB_WORK_ROOT: workingDirectory },
    // Never inherited: a command that reads stdin must not block on the test runner's terminal.
    stdin:  standardInput === undefined ? new Blob(['']) : new Blob([standardInput]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(started.stdout).text(),
    new Response(started.stderr).text(),
    started.exited,
  ]);
  return { standardOutput, standardError, exitCode };
}

/** One image under a folder labelled `data` (inherited, not on the file), plus one ordinary document. */
async function corpusWithAnImage(labels?: Record<string, 'data' | 'ignored'>): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-image-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-image-test',
    }),
  );
  await Bun.write(join(workingDirectory, '.vkb', 'labels.json'), JSON.stringify({ mode: 'blacklist', labels: labels ?? { Organisatie: 'data' } }));
  await Bun.write(join(workingDirectory, '01 - Sources', ORGANOGRAM), tinyPng(1200, 800));
  await Bun.write(join(workingDirectory, '01 - Sources', 'Organisatie/Plan.pptx'), 'placeholder\n');
  await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Organisatie/Plan.pptx', 'text.txt'), '=== Slide 1 ===\nThe organogram is discussed here.\n');
  await Bun.write(
    join(workingDirectory, KB_DIRECTORY, 'manifest.json'),
    JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     {
        [ORGANOGRAM]: {
          path: ORGANOGRAM, version: 1, size: 100, mtime: '2026-01-01T00:00:00Z', sha256: 'unused' 
        },
        'Organisatie/Plan.pptx': {
          path: 'Organisatie/Plan.pptx', version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', sha256: 'unused' 
        },
      },
    }),
  );
  await Bun.write(
    join(workingDirectory, KB_DIRECTORY, 'changelog.jsonl'),
    [
      JSON.stringify({
        ts: '2026-01-02T00:00:00Z', type: 'new', path: ORGANOGRAM, version: 1 
      }),
      JSON.stringify({
        ts: '2026-01-02T00:00:01Z', type: 'new', path: 'Organisatie/Plan.pptx', version: 1 
      }),
    ].join('\n') + '\n',
  );
  // `vkb new --done` refuses over an unreadable `index/pictures.json`, so build it as a sync would.
  await runVkb(workingDirectory, ['index']);
  return workingDirectory;
}

const GOOD_READING = JSON.stringify({
  text:
    'Alex Example (Programma Wonen, 12 FTE) reports_to Sam Example (Directie)\n' +
    'Legend: solid line = reports to; dotted line = advises\n',
  shape:      'nodes-and-edges',
  legibility: 'full',
  method:     'docpix tile --grid 3x3 --overlap 0.08, then a read of each tile',
});

async function labelTheImageExplicitly(workingDirectory: string, label: 'data' | 'ignored' = 'data'): Promise<void> {
  await Bun.write(join(workingDirectory, '.vkb', 'labels.json'), JSON.stringify({ mode: 'blacklist', labels: { Organisatie: 'data', [ORGANOGRAM]: label } }));
}

describe('vkb extract fill: the permission gate', () => {
  test('refuses an image whose `data` is inherited from a folder, and never writes the label itself', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      const labelsBefore = await Bun.file(join(workingDirectory, '.vkb', 'labels.json')).text();
      const result = await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('No permission to read');
      expect(result.standardError).toContain('inherited from `Organisatie`');
      expect(result.standardError).toContain('vkb open');
      expect(result.standardError).toContain('Never edit .vkb/labels.json');
      expect(await Bun.file(join(workingDirectory, '.vkb', 'labels.json')).text()).toBe(labelsBefore);
      expect(await Bun.file(join(workingDirectory, KB_DIRECTORY, '_extracted', ORGANOGRAM, 'text.txt')).exists()).toBe(false);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('refuses an unlabelled image even though the corpus is a blacklist and it is allowed', async () => {
    // Allowed into the corpus is not consent to a model read.
    const workingDirectory = await corpusWithAnImage({});
    try {
      const result = await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('nobody has chosen this file');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('refuses an image labelled `ignored` outright, for the older reason', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory, 'ignored');
      const result = await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('labelled `ignored`');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('accepts the read once the image itself is labelled `data`', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      const result = await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      expect(result.standardError).toBe('');
      expect(result.exitCode).toBe(0);
      expect(result.standardOutput).toContain('Read stored for');
      const extraction = await Bun.file(join(workingDirectory, KB_DIRECTORY, '_extracted', ORGANOGRAM, 'text.txt')).text();
      expect(extraction).toContain('reports_to');
      expect(extraction).toContain('dotted line = advises');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});

describe('vkb extract fill: what it stores and what it refuses to be told', () => {
  test('stamps the derived fields and claims no extractor version', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      const sidecar = await Bun.file(join(workingDirectory, KB_DIRECTORY, '_extracted', ORGANOGRAM, 'meta.json')).json();
      expect(sidecar.provenance).toBe('authored-reading');
      // No version stamp: it would promise `vkb extract --all` could improve this.
      expect(sidecar.extractorVersion).toBeNull();
      expect(sidecar.reading.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(sidecar.reading.shape).toBe('nodes-and-edges');
      expect(sidecar.reading.method).toContain('docpix');
      expect(sidecar.reading.pixels).toEqual({ width: 1200, height: 800 });
      expect(sidecar.anchors).toEqual({ unit: null, count: 0, sheetNames: [] });
      expect(sidecar.units[0].anchor).toBeNull();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('ignores a patch\'s attempt to call itself a measurement, and says which keys it dropped', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      const result = await runVkb(
        workingDirectory,
        ['extract', 'fill', ORGANOGRAM],
        JSON.stringify({
          ...JSON.parse(GOOD_READING), provenance: 'measured', extractorVersion: 6, sourceSha256: 'f'.repeat(64) 
        }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.standardOutput).toContain('Ignored');
      const sidecar = await Bun.file(join(workingDirectory, KB_DIRECTORY, '_extracted', ORGANOGRAM, 'meta.json')).json();
      expect(sidecar.provenance).toBe('authored-reading');
      expect(sidecar.extractorVersion).toBeNull();
      expect(sidecar.reading.sourceSha256).not.toBe('f'.repeat(64));
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('writes nothing when the patch does not validate, and names every field at once', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      const result = await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], JSON.stringify({ text: '', shape: 'graph', legibility: 'full' }));
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('nothing was written');
      for (const field of ['text:', 'shape:', 'method:']) expect(result.standardError).toContain(field);
      expect(await Bun.file(join(workingDirectory, KB_DIRECTORY, '_extracted', ORGANOGRAM, 'text.txt')).exists()).toBe(false);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('refuses a document that is not an image, and points a deck back at the real extractor', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      const result = await runVkb(workingDirectory, ['extract', 'fill', 'Organisatie/Plan.pptx'], GOOD_READING);
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('is not one');
      expect(result.standardError).toContain('vkb extract');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('`vkb extract` on an image refuses and names `extract fill` rather than leaving a dead end', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      const result = await runVkb(workingDirectory, ['extract', ORGANOGRAM]);
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('extract fill');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});

describe('the worklist', () => {
  test('lists an undecided image in its own group and never as needing a card', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      const human = await runVkb(workingDirectory, ['new']);
      expect(human.standardOutput).toContain('Images awaiting a read decision');
      expect(human.standardOutput).toContain('awaiting a read decision');
      expect(human.standardOutput).toContain('inherited from `Organisatie`');

      const worklist = JSON.parse((await runVkb(workingDirectory, ['new', '--json'])).standardOutput);
      expect(worklist.imagesAwaitingReadDecision.map((image: { documentPath: string }) => image.documentPath)).toEqual([ORGANOGRAM]);
      expect(worklist.imagesAwaitingReadDecision[0].labelRoute).toBe('inherited');
      expect(worklist.imagesAwaitingReadDecision[0].labelVia).toBe('Organisatie');
      const row = worklist.changed.find((entry: { documentPath: string }) => entry.documentPath === ORGANOGRAM);
      expect(row.imageRead).toMatchObject({ readPermitted: false, readingState: 'none', labelRoute: 'inherited' });
      expect(worklist.cardsNeedingProse).toEqual([]);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('moves the image out of that group and into ordinary work once it is labelled', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      const worklist = JSON.parse((await runVkb(workingDirectory, ['new', '--json'])).standardOutput);
      expect(worklist.imagesAwaitingReadDecision).toEqual([]);
      const row = worklist.changed.find((entry: { documentPath: string }) => entry.documentPath === ORGANOGRAM);
      expect(row.imageRead).toMatchObject({ readPermitted: true, readingState: 'none' });
      expect(row.missingCardReason).toContain('extract fill');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('an image labelled after the checkpoint moved past it is still listed, checkpoint or not', async () => {
    // The image is labelled `data` after its window closed; without its own group it would be in no list.
    const workingDirectory = await corpusWithAnImage();
    try {
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Organisatie', 'Plan.json'), {
        title:         'Organisatie/Plan.pptx',
        sources:       ['Organisatie/Plan.pptx'],
        sourceVersion: 1,
      });
      expect((await runVkb(workingDirectory, ['new', '--done'])).exitCode).toBe(0);
      await labelTheImageExplicitly(workingDirectory);

      const human = await runVkb(workingDirectory, ['new']);
      expect(human.standardOutput).toContain('Nothing changed in this window');
      expect(human.standardOutput).toContain('Images needing a read (whole corpus, checkpoint ignored)');
      expect(human.standardOutput).toContain(ORGANOGRAM);
      expect(human.standardOutput).toContain('vkb extract fill');

      const worklist = JSON.parse((await runVkb(workingDirectory, ['new', '--json'])).standardOutput);
      expect(worklist.changed).toEqual([]);
      expect(worklist.imagesAwaitingReadDecision).toEqual([]);
      expect(worklist.imagesNeedingARead).toMatchObject([{ documentPath: ORGANOGRAM, readingState: 'none' }]);

      await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      expect(JSON.parse((await runVkb(workingDirectory, ['new', '--json'])).standardOutput).imagesNeedingARead).toEqual([]);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a stale reading is listed outside the window too, not only while the document is pending', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Organisatie', 'Plan.json'), {
        title:         'Organisatie/Plan.pptx',
        sources:       ['Organisatie/Plan.pptx'],
        sourceVersion: 1,
      });
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Organisatie', 'organogram EXA.json'), {
        title:         ORGANOGRAM,
        sources:       [ORGANOGRAM],
        sourceVersion: 1,
      });
      expect((await runVkb(workingDirectory, ['new', '--done'])).exitCode).toBe(0);
      await Bun.write(join(workingDirectory, '01 - Sources', ORGANOGRAM), tinyPng(1200, 800, 0x7f));

      const worklist = JSON.parse((await runVkb(workingDirectory, ['new', '--json'])).standardOutput);
      expect(worklist.changed).toEqual([]);
      expect(worklist.imagesNeedingARead).toMatchObject([{ documentPath: ORGANOGRAM, readingState: 'stale' }]);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('reports a reading that no longer describes its image as stale', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      // Same dimensions, different pixels: only the content hash tells them apart.
      await Bun.write(join(workingDirectory, '01 - Sources', ORGANOGRAM), tinyPng(1200, 800, 0x7f));
      const worklist = JSON.parse((await runVkb(workingDirectory, ['new', '--json'])).standardOutput);
      const row = worklist.changed.find((entry: { documentPath: string }) => entry.documentPath === ORGANOGRAM);
      expect(row.imageRead.readingState).toBe('stale');
      expect((await runVkb(workingDirectory, ['new'])).standardOutput).toContain('read stale');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('the checkpoint refuses a permitted-but-unread image, and lets an undecided one pass', async () => {
    // An image nobody has ruled on is a person's question, so it must not block a batch checkpoint.
    const workingDirectory = await corpusWithAnImage();
    try {
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Organisatie', 'Plan.json'), {
        title:         'Organisatie/Plan.pptx',
        sources:       ['Organisatie/Plan.pptx'],
        sourceVersion: 1,
      });
      const undecided = await runVkb(workingDirectory, ['new', '--done']);
      expect(undecided.standardOutput + undecided.standardError).not.toContain(ORGANOGRAM);
      expect(undecided.exitCode).toBe(0);

      await labelTheImageExplicitly(workingDirectory);
      await Bun.write(
        join(workingDirectory, KB_DIRECTORY, 'changelog.jsonl'),
        JSON.stringify({
          ts: '2027-01-02T00:00:00Z', type: 'changed', path: ORGANOGRAM, version: 2 
        }) + '\n',
      );
      await rm(join(workingDirectory, KB_DIRECTORY, 'review.json'), { force: true });
      const permitted = await runVkb(workingDirectory, ['new', '--done']);
      expect(permitted.exitCode).toBe(1);
      expect(permitted.standardOutput).toContain('extract fill');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});

describe('provenance, wherever the text is served', () => {
  async function corpusWithAStoredReading(): Promise<string> {
    const workingDirectory = await corpusWithAnImage();
    await labelTheImageExplicitly(workingDirectory);
    await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
    writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Organisatie', 'organogram EXA.json'), {
      title:         ORGANOGRAM,
      sources:       [ORGANOGRAM],
      sourceVersion: 1,
      purpose:       'The EXA organisation as the picture shows it.',
      keyPoints:     '- Alex Example leads Programma Wonen.',
    });
    await runVkb(workingDirectory, ['index']);
    return workingDirectory;
  }

  test('vkb context labels every hit as a reading, per hit and in --json', async () => {
    const workingDirectory = await corpusWithAStoredReading();
    try {
      const human = await runVkb(workingDirectory, ['context', 'reports_to']);
      expect(human.standardOutput).toContain('authored reading');
      expect(human.standardOutput).toContain('verify against the picture');
      const swept = JSON.parse((await runVkb(workingDirectory, ['context', 'reports_to', '--json'])).standardOutput);
      expect(swept.hits[0].reading).toBe(true);
      expect(swept.hits[0].anchor).toBeNull();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('an ordinary extraction\'s hits carry no such flag, so the marker means something', async () => {
    const workingDirectory = await corpusWithAStoredReading();
    try {
      const swept = JSON.parse((await runVkb(workingDirectory, ['context', 'organogram is discussed', '--json'])).standardOutput);
      expect(swept.hits).toHaveLength(1);
      expect(swept.hits[0].documentPath).toBe('Organisatie/Plan.pptx');
      expect(swept.hits[0]).not.toHaveProperty('reading');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('vkb search labels the hit, in both renderings', async () => {
    const workingDirectory = await corpusWithAStoredReading();
    try {
      const human = await runVkb(workingDirectory, ['search', 'Example']);
      expect(human.standardOutput).toContain('authored reading');
      const results = JSON.parse((await runVkb(workingDirectory, ['search', 'Example', '--json'])).standardOutput);
      expect(results.documents.length).toBeGreaterThan(0);
      for (const hit of results.documents) expect(hit.reading).toBe(true);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('vkb doc says the extracted text is a reading rather than reporting an extraction', async () => {
    const workingDirectory = await corpusWithAStoredReading();
    try {
      const human = await runVkb(workingDirectory, ['doc', ORGANOGRAM]);
      expect(human.standardOutput).toContain('AUTHORED READING');
      expect(human.standardOutput).toContain('checked against the image itself');
      const document = JSON.parse((await runVkb(workingDirectory, ['doc', ORGANOGRAM, '--json'])).standardOutput);
      expect(document.imageRead).toMatchObject({
        readPermitted: true, readingState: 'current', shape: 'nodes-and-edges', legibility: 'full' 
      });
      const deck = JSON.parse((await runVkb(workingDirectory, ['doc', 'Organisatie/Plan.pptx', '--json'])).standardOutput);
      expect(deck.imageRead).toBeNull();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('vkb doc names the open decision when nobody has ruled on the image', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      const human = await runVkb(workingDirectory, ['doc', ORGANOGRAM]);
      expect(human.standardOutput).toContain('no reading');
      expect(human.standardOutput).toContain('vkb open');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});

describe('vkb lint', () => {
  test('warns on a card resting on a reading that does not cover the whole image', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      await runVkb(
        workingDirectory,
        ['extract', 'fill', ORGANOGRAM],
        JSON.stringify({ ...JSON.parse(GOOD_READING), legibility: 'partial', text: 'Alpha reports_to Beta\n[illegible: dense cluster, lower left]\n' }),
      );
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Organisatie', 'organogram EXA.json'), {
        title:         ORGANOGRAM,
        sources:       [ORGANOGRAM],
        sourceVersion: 1,
      });
      const result = await runVkb(workingDirectory, ['lint']);
      expect(result.standardOutput).toContain('rests on an authored reading');
      expect(result.standardOutput).toContain('legibility is `partial`');
      // A warning, never an error: a partial read is often the final answer.
      expect(result.standardOutput).toContain('0 error(s), 1 warning(s)');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('says nothing about a reading that covers the whole image', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Organisatie', 'organogram EXA.json'), {
        title:         ORGANOGRAM,
        sources:       [ORGANOGRAM],
        sourceVersion: 1,
      });
      expect((await runVkb(workingDirectory, ['lint'])).standardOutput).not.toContain('rests on an authored reading');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});

describe('vkb status', () => {
  test('counts the images nothing has read, split by whose move it is', async () => {
    const workingDirectory = await corpusWithAnImage();
    try {
      const undecided = await runVkb(workingDirectory, ['status']);
      expect(undecided.standardOutput).toContain('awaiting a read decision');

      await labelTheImageExplicitly(workingDirectory);
      const permitted = await runVkb(workingDirectory, ['status']);
      expect(permitted.standardOutput).toContain('not yet read');
      expect(permitted.standardOutput).toContain('vkb extract fill');

      await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      expect((await runVkb(workingDirectory, ['status'])).standardOutput).not.toContain('hold content nothing has read yet');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('never asks a person to settle an image they have already labelled `ignored`', async () => {
    // Between a label commit and the next sync the manifest still holds the ignored document.
    const workingDirectory = await corpusWithAnImage({ Organisatie: 'data', [ORGANOGRAM]: 'ignored' });
    try {
      const result = await runVkb(workingDirectory, ['status']);
      expect(result.standardOutput).toContain('1 ignored on disk');
      expect(result.standardOutput).not.toContain(ORGANOGRAM);
      expect(result.standardOutput).not.toContain('awaiting a read decision');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a reading is never counted among the extractions `vkb extract --all` would redo', async () => {
    // It records no extractor version by design, so counting it outdated would never clear.
    const workingDirectory = await corpusWithAnImage();
    try {
      await labelTheImageExplicitly(workingDirectory);
      await runVkb(workingDirectory, ['extract', 'fill', ORGANOGRAM], GOOD_READING);
      const result = await runVkb(workingDirectory, ['status']);
      const outdatedLine = result.standardOutput.split('\n').find((line) => line.includes('predate the current extractor'));
      expect(outdatedLine).toContain('1 of 1');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
