/**
 * CLI-layer regressions where vkb was silently wrong, run against the real binary in a subprocess:
 * `lib/platform/Paths.ts` resolves the working directory at module load, and the exit code is what
 * a gate or a CI loop acts on.
 */
import { createHash }                             from 'crypto';
import { mkdtemp, rm }                            from 'fs/promises';
import { tmpdir }                                 from 'os';
import { join }                                   from 'path';
import { describe, expect, test }                 from 'bun:test';
import { writeTestCardSync }                      from './knowledge/card/CardFixtures';
import { CARD_SCHEMA_VERSION, type CardDocument } from './knowledge/card/CardSchema';
import { VKB_ENTRY_POINT }                        from './tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';

interface CommandResult {
  standardOutput: string;
  standardError:  string;
  exitCode:       number;
}

async function runVkb(workingDirectory: string, ...args: string[]): Promise<CommandResult> {
  const process_ = Bun.spawn(['bun', VKB_ENTRY_POINT, ...args], {
    env:    { ...Bun.env, VKB_WORK_ROOT: workingDirectory },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(process_.stdout).text(),
    new Response(process_.stderr).text(),
    process_.exited,
  ]);
  return { standardOutput, standardError, exitCode };
}

/** Three documents, each indexed as text and as card, so rows and documents are different counts. */
async function createScratchCorpus(): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-cli-test-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-cli-fixes-test',
    }),
  );

  // "treasury" is the term every document shares.
  const extractions: Record<string, string> = {
    'Finance/one.pdf':   'alpha alpha beta treasury forecast for the programme\n',
    'Finance/two.pdf':   'beta beta beta treasury alpha governance notes about the approval meeting\n',
    'Finance/three.pdf': 'alpha treasury programme summary\n',
  };

  const manifestFiles: Record<string, unknown> = {};
  for (const [documentPath, text] of Object.entries(extractions)) {
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), text);
    await Bun.write(join(workingDirectory, '01 - Sources', documentPath), 'placeholder\n');
    manifestFiles[documentPath] = {
      version: 1,
      size:    12,
      sha256:  createHash('sha256').update('placeholder\n').digest('hex'),
      mtime:   '2026-01-01T00:00:00Z',
      status:  'active',
    };
    writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', documentPath.replace(/\.pdf$/, '.json')), {
      title:   documentPath,
      sources: [documentPath],
      date:    { text: '2026-01-01' },
      purpose: 'A written reading of this report about treasury matters.',
    });
  }
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }));
  return workingDirectory;
}

function rankedHits(result: CommandResult): { documents: { doc: string; score: number }[] } {
  const parsed = JSON.parse(result.standardOutput) as { documents: { doc: string; score: number }[] };
  return { documents: parsed.documents.map((hit) => ({ doc: hit.doc, score: hit.score })) };
}

async function withScratchCorpus(body: (workingDirectory: string) => Promise<void>): Promise<void> {
  const workingDirectory = await createScratchCorpus();
  try {
    await body(workingDirectory);
  } finally {
    await rm(workingDirectory, { recursive: true, force: true });
  }
}


describe('the search heading counts documents on both sides of the \'of\'', () => {
  test('the rows are stated separately, because a hit is a chunk', async () => {
    // At most three chunks of one document are returned, so counting rows printed "showing 12 of 8".
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');
      const asJson = rankedHits(await runVkb(workingDirectory, 'search', 'treasury', '--json'));
      const printed = await runVkb(workingDirectory, 'search', 'treasury');

      const distinctDocuments = new Set(asJson.documents.map((hit) => hit.doc)).size;
      expect(asJson.documents.length, 'the fixture is only interesting while rows outnumber documents').toBeGreaterThan(distinctDocuments);

      const heading = printed.standardOutput.split('\n').find((line) => line.startsWith('DOCUMENTS —'));
      const counted = /showing (\d+) of (\d+)(?: \((\d+) hits\))?/.exec(heading ?? '');
      expect(counted, `no countable DOCUMENTS heading in:\n${printed.standardOutput.slice(0, 400)}`).not.toBeNull();
      const [shown, matched, rows] = [Number(counted![1]), Number(counted![2]), Number(counted![3])];
      expect(shown, 'the left number is the documents on screen').toBe(distinctDocuments);
      expect(shown, 'which can never exceed the documents that matched').toBeLessThanOrEqual(matched);
      expect(rows, 'and the rows are stated separately, because they differ here').toBe(asJson.documents.length);
    });
  }, 30000);
});


describe('option and positional parsing', () => {
  test('--option=value is honoured, so --category=X really scopes the search', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');
      const scoped = rankedHits(await runVkb(workingDirectory, 'search', 'treasury', '--category=finance', '--top=20', '--json'));
      expect(scoped.documents.length).toBeGreaterThan(0);
      expect(scoped.documents.every((hit) => hit.doc.startsWith('Finance/'))).toBe(true);
      // A category the corpus does not have returns nothing, so the filter really selects.
      const excluded = rankedHits(await runVkb(workingDirectory, 'search', 'treasury', '--category=marketing', '--top=20', '--json'));
      expect(excluded.documents, 'the inline filter was applied').toEqual([]);

      const capped = rankedHits(await runVkb(workingDirectory, 'search', 'treasury', '--top=2', '--json'));
      expect(capped.documents).toHaveLength(2);
    });
  });

  test('an option given without a value stops rather than falling back to the default', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');
      const result = await runVkb(workingDirectory, 'search', 'treasury', '--category');
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('--category needs a value');
    });
  });

  test('every positional is part of a free-text query, and a positional spelled like an option eats nothing', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');
      const joined = await runVkb(workingDirectory, 'search', 'alpha', 'beta', '--json');
      expect(JSON.parse(joined.standardOutput).query).toBe('alpha beta');
      // "top" as a positional is just a word, and the argument behind it must survive.
      const afterOptionLikeWord = await runVkb(workingDirectory, 'search', 'top', 'alpha', '--json');
      expect(JSON.parse(afterOptionLikeWord.standardOutput).query).toBe('top alpha');
    });
  });

  test('an argument the command has no place for stops it, instead of being dropped', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      const result = await runVkb(workingDirectory, 'doc', 'Finance/one.pdf', 'stray');
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('Unexpected extra argument');
    });
  });

  test('an unknown command exits non-zero, so a typo in a script cannot read as success', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      const result = await runVkb(workingDirectory, 'serach', 'risk');
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('Unknown command');
    });
  });

  test('an unknown option on a free-text command stops it, instead of its value joining the query', async () => {
    // An unrecognised option's value would otherwise stay a positional and silently join the search term.
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');

      const search = await runVkb(workingDirectory, 'search', 'treasury', '--doc', 'Finance/one.pdf', '--json');
      expect(search.exitCode).toBe(1);
      expect(search.standardError).toContain('Unknown option(s): --doc');
      expect(search.standardOutput, 'nothing was answered').toBe('');

      const context = await runVkb(workingDirectory, 'context', 'treasury', '--doc', 'Finance/one.pdf');
      expect(context.exitCode).toBe(1);
      expect(context.standardError).toContain('Unknown option(s): --doc');
      expect(context.standardOutput).not.toContain('No occurrences');
    });
  });

  test('an unknown SHORT flag stops a free-text command too, but a term merely starting with a dash does not', async () => {
    // Only one letter behind the dash counts as a short option, so dash-led free text still searches.
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');

      const shortFlag = await runVkb(workingDirectory, 'context', 'treasury', '-d', 'Finance/one.pdf');
      expect(shortFlag.exitCode).toBe(1);
      expect(shortFlag.standardError).toContain('Unknown option(s): -d');
      expect(shortFlag.standardOutput).not.toContain('No occurrences');

      const shortFlagOnSearch = await runVkb(workingDirectory, 'search', 'treasury', '-x', 'foo', '--json');
      expect(shortFlagOnSearch.exitCode).toBe(1);
      expect(shortFlagOnSearch.standardError).toContain('Unknown option(s): -x');

      const ignoreCase = await runVkb(workingDirectory, 'context', 'treasury', '-i', '--json');
      expect(ignoreCase.exitCode).toBe(0);
      expect(JSON.parse(ignoreCase.standardOutput).ignoreCase).toBe(true);

      for (const dashTerm of ['-30%', '-based']) {
        const asPattern = await runVkb(workingDirectory, 'context', dashTerm, '--json');
        expect(asPattern.exitCode, `"${dashTerm}" is a pattern, not a flag`).toBe(0);
        expect(JSON.parse(asPattern.standardOutput).pattern).toBe(dashTerm);
      }
    });
  });

  test('a short flag has its own namespace, so `--i` is not a spelling of `-i`', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      const longSpelling = await runVkb(workingDirectory, 'context', 'treasury', '--i', '--json');
      expect(longSpelling.exitCode).toBe(1);
      expect(longSpelling.standardError).toContain('Unknown option(s): --i');

      const shortSpelling = await runVkb(workingDirectory, 'context', 'treasury', '-i', '--json');
      expect(shortSpelling.exitCode).toBe(0);
      expect(JSON.parse(shortSpelling.standardOutput).ignoreCase).toBe(true);
    });
  });

  test('an option given an empty value stops, in both spellings', async () => {
    // An empty `--path` would read as "no scope" and sweep the whole corpus under one document's label.
    await withScratchCorpus(async (workingDirectory) => {
      for (const args of [
        ['context', 'treasury', '--path', ''],
        ['context', 'treasury', '--path='],
        ['context', 'treasury', '--category', ''],
        ['search', 'treasury', '--category', ''],
      ]) {
        const result = await runVkb(workingDirectory, ...args);
        expect(result.exitCode, `\`vkb ${args.join(' ')}\` should stop`).toBe(1);
        expect(result.standardError).toContain('needs a value');
        expect(result.standardOutput).toBe('');
      }
    });
  });

  test('a bare `--` ends the options, so an argument may look like one', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      const asPattern = await runVkb(workingDirectory, 'context', '--json', '--', '-x');
      expect(asPattern.exitCode).toBe(0);
      expect(JSON.parse(asPattern.standardOutput).pattern).toBe('-x');

      const literalDashI = await runVkb(workingDirectory, 'context', '--json', '--', '-i');
      const parsed = JSON.parse(literalDashI.standardOutput);
      expect(parsed.pattern).toBe('-i');
      expect(parsed.ignoreCase, 'the flag was not set by its own pattern').toBe(false);

      const asFlag = await runVkb(workingDirectory, 'context', 'treasury', '-i', '--json');
      expect(JSON.parse(asFlag.standardOutput).ignoreCase).toBe(true);
      const unknown = await runVkb(workingDirectory, 'context', 'treasury', '-q');
      expect(unknown.exitCode).toBe(1);

      // After the separator an option is part of the pattern, per POSIX, so no JSON is printed.
      const optionAfterSeparator = await runVkb(workingDirectory, 'context', '--', '-x', '--json');
      expect(optionAfterSeparator.standardOutput).not.toContain('"schemaVersion"');
    });
  });

  test('the options each free-text command really has still work', async () => {
    // A known-options list missing a real option would turn a working call into an error.
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');
      for (const args of [
        ['search', 'treasury', '--top', '2', '--category', 'finance', '--json'],
        ['context', 'treasury', '--window', '10', '--max-hits', '5', '--per-file', '2', '-i', '--json'],
      ]) {
        const result = await runVkb(workingDirectory, ...args);
        expect(result.standardError).not.toContain('Unknown option');
        expect(result.exitCode, `\`vkb ${args.join(' ')}\` should be accepted`).toBe(0);
      }
    });
  });
});


describe('vkb doc reads a card rather than showing its storage', () => {
  test('vkb doc --card prints the card as prose, not as the JSON it is stored in', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      const result = await runVkb(workingDirectory, 'doc', 'Finance/one.pdf', '--card');
      expect(result.standardOutput).toContain('## Purpose');
      expect(result.standardOutput).not.toContain('"purpose":');
      expect(result.standardOutput).not.toContain('"schemaVersion":');
    });
  }, 30000);

  test('vkb doc --card --json gives back the card as stored, not as it is rendered', async () => {
    // A caller correcting a card addresses fields as stored, so the JSON view is not the rendered one.
    await withScratchCorpus(async (workingDirectory) => {
      const result = await runVkb(workingDirectory, 'doc', 'Finance/one.pdf', '--card', '--json');
      const payload = JSON.parse(result.standardOutput) as {
        card: { path: string; staleAgainstVersion: number | null; document: CardDocument } | null;
      };

      const { card } = payload;
      if (!card) throw new Error('expected a card for Finance/one.pdf');
      expect(card.path.endsWith('.json')).toBe(true);
      expect(card.document.schemaVersion).toBe(CARD_SCHEMA_VERSION);
      expect(card.document.purpose).not.toContain('##');
      expect(card.document.purpose.length).toBeGreaterThan(0);
    });
  }, 30000);
});

describe('vkb search never answers from an index the cards have moved past', () => {
  test('a card edited since the index was built forces a rebuild before the answer', async () => {
    // Nothing in the card-writing path rebuilds the index, so search must notice newer cards itself.
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'index');
      const cardPath = join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'two.json');
      await Bun.write(cardPath, (await Bun.file(cardPath).text()).replaceAll('treasury matters', 'quicksilver matters'));

      const afterTheEdit = await runVkb(workingDirectory, 'search', 'quicksilver', '--top', '20');
      expect(afterTheEdit.standardError).toContain('rebuilding first');
      expect(afterTheEdit.standardOutput).toContain('Finance/two.pdf');
    });
  }, 30000);
});


describe('vkb config set', () => {
  test('a trailing flag is not folded into the value', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      await runVkb(workingDirectory, 'config', 'set', 'corpus_name', 'Acme', '--json');
      expect((await Bun.file(join(workingDirectory, '.vkb', 'config.json')).json()).corpus_name).toBe('Acme');
    });
  });
});

describe('citations of a version archive', () => {
  /** The card's own source has no numbered anchors, so a cited slide must be vouched for by a mention. */
  async function corpusCiting(citedPath: string, workingDirectory: string): Promise<string> {
    const fiftySlides = Array.from({ length: 50 }, (_, index) => `=== Slide ${index + 1} ===\ncontent of slide ${index + 1}\n`).join('');
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/memo.pdf', 'text.txt'), 'a memo with no slides in it at all\n');
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/deck.pptx', 'text.txt'), fiftySlides);
    // The archive is three slides long: slide 40 does not exist in the version being cited.
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/deck.pptx', 'previous.v1.txt'), fiftySlides.split('=== Slide 4 ===')[0]!);
    writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'memo.json'), {
      title:     'Finance/memo.pdf',
      sources:   ['Finance/memo.pdf'],
      purpose:   'A memo that points at a deck.',
      keyPoints: `- See \`${citedPath}\`, slide 40 for the detail.`,
    });
    return (await runVkb(workingDirectory, 'lint')).standardOutput;
  }

  test('a card citing an archive is told the anchor cannot be checked, not quietly accepted', async () => {
    // The extension match ends at ".pptx", so "deck.pptx.v1" must not resolve to the 50-slide live deck.
    await withScratchCorpus(async (workingDirectory) => {
      const output = await corpusCiting('Finance/deck.pptx.v1', workingDirectory);
      expect(output).toContain('cannot be checked');
      expect(output).toContain('slide 40');
    });
  });

  test('an archive citation is reported whatever branch would have noticed it — or none would', async () => {
    // Three shapes the suffix check inside the anchor loops does not cover: a sheet citation, a
    // differently-cased suffix, and a card whose own source already covers the cited number.
    await withScratchCorpus(async (workingDirectory) => {
      const fiftySlides = Array.from({ length: 50 }, (_, index) => `=== Slide ${index + 1} ===\ncontent ${index + 1}\n`).join('');
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/memo.pdf', 'text.txt'), 'a memo with no slides and no sheets\n');
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/deck.pptx', 'text.txt'), fiftySlides);
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/deck.pptx', 'previous.v1.txt'), fiftySlides.split('=== Slide 4 ===')[0]!);
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/book.xlsx', 'text.txt'), '=== Sheet: Orders ===\nrows\n=== Sheet: Totals ===\nrows\n');
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/book.xlsx', 'previous.v1.txt'), '=== Sheet: Orders ===\nrows\n');

      const cases: [string, string, string][] = [
        ['a sheet citation', 'Finance/memo.pdf', '- See `Finance/book.xlsx.v1`, sheet `Nonexistent`.'],
        ['a differently-cased suffix', 'Finance/memo.pdf', '- See `Finance/deck.pptx.V1`, slide 40.'],
        ['the card\'s own earlier version', 'Finance/deck.pptx', '- In `Finance/deck.pptx.v1` stond dit nog op slide 40.'],
      ];
      for (const [label, source, keyPoints] of cases) {
        writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'memo.json'), {
          title:   source,
          sources: [source],
          purpose: 'A card that points at an archive.',
          keyPoints,
        });
        const output = (await runVkb(workingDirectory, 'lint')).standardOutput;
        expect(output, label).toContain('a version archive is an earlier extraction');
        expect(output, label).toContain('keyPoints cites');
      }
    });
  });

  test('a card that cites no archive raises nothing, including one that merely discusses versions', async () => {
    // "v1 → v2" and a bare "v1" are how a card talks about revisions; only a suffixed path cites an archive.
    await withScratchCorpus(async (workingDirectory) => {
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/memo.pdf', 'text.txt'), 'a memo\n');
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'memo.json'), {
        title:     'Finance/memo.pdf',
        sources:   ['Finance/memo.pdf'],
        purpose:   'Versie v1 is vervangen; zie ook memo.pdf. v1 stond nog los.',
        keyPoints: '- De overgang v1 → v2 wijzigde de opzet.\n- **v1 → v2:** de opzet is gewijzigd.',
      });
      const output = (await runVkb(workingDirectory, 'lint')).standardOutput;
      expect(output).not.toContain('a version archive is an earlier extraction');
    });
  });

  test('the same citation of the live document is still vouched for', async () => {
    // The control: without the suffix, slide 40 is genuinely supported.
    await withScratchCorpus(async (workingDirectory) => {
      const output = await corpusCiting('Finance/deck.pptx', workingDirectory);
      expect(output).not.toContain('cannot be checked');
    });
  });
});

describe('scoped linting', () => {
  test('a subfolder that does not exist is an error, not a clean run', async () => {
    // A walk over a missing directory finds no cards and would report "0 error(s)", which CI reads as a pass.
    await withScratchCorpus(async (workingDirectory) => {
      const result = await runVkb(workingDirectory, 'lint', 'nosuchfolder');
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('No such subfolder');
    });
  });

  test('a subfolder that does exist is linted, so the guard above is not simply refusing everything', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      const result = await runVkb(workingDirectory, 'lint', 'Finance');
      expect(result.exitCode).toBe(0);
      expect(result.standardError).not.toContain('No such subfolder');
    });
  });
});

describe('the process-trace lint rule', () => {
  test('prose about the machinery warns with its field path, and never blocks', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'one.json'), {
        title:     'Finance/one.pdf',
        sources:   ['Finance/one.pdf'],
        purpose:   'De geëxtraheerde tekst van dit rapport is identiek aan de vorige versie.',
        keyPoints: '- Eén punt over het programma.\n- **v1 → v2:** `vkb diff` meldt 0 gewijzigde ankers.',
      });
      const result = await runVkb(workingDirectory, 'lint');
      // Asserted on the message text, which survives a rule rename.
      const processTraceLines = result.standardOutput.split('\n').filter((line) => line.includes('never how the card was produced'));
      expect(processTraceLines.join('\n')).toContain('purpose');
      expect(processTraceLines.join('\n')).toContain('keyPoints');
      expect(processTraceLines.every((line) => line.includes('warning'))).toBe(true);
      // Warnings never block: real content legitimately contains words like "verificatie".
      expect(result.exitCode).toBe(0);
    });
  });

  test('`vkb open` named in prose is a trace, and so is a command that has since been retired', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'one.json'), {
        title:     'Finance/one.pdf',
        sources:   ['Finance/one.pdf'],
        purpose:   'Een rapport over het programma; in `vkb open` staat de kaart als concept.',
        keyPoints: '- Eén punt over het programma.\n- De tijdlijn stond eerder in `vkb dashboard`.',
      });
      const result = await runVkb(workingDirectory, 'lint');
      const processTraceLines = result.standardOutput.split('\n').filter((line) => line.includes('never how the card was produced'));
      expect(processTraceLines.find((line) => line.includes('purpose'))).toContain('"vkb open"');
      expect(processTraceLines.find((line) => line.includes('keyPoints'))).toContain('"vkb dashboard"');
      expect(result.exitCode).toBe(0);
    });
  });

  test('clean cards raise nothing, including ones whose documents legitimately discuss extraction', async () => {
    await withScratchCorpus(async (workingDirectory) => {
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'one.json'), {
        title:     'Finance/one.pdf',
        sources:   ['Finance/one.pdf'],
        // Business content a stem vocabulary flagged and the phrase vocabulary must not.
        purpose:   'Het proces kent een stap Order verificatie; de diagnose noemt marge-extractie uit een dalend ledental.',
        keyPoints: '- Ledenverificatie loopt via formulier A-12.',
      });
      const result = await runVkb(workingDirectory, 'lint');
      expect(result.standardOutput).not.toContain('never how the card was produced');
      expect(result.exitCode).toBe(0);
    });
  });
});
