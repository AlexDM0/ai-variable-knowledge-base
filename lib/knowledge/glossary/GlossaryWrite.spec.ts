/**
 * `vkb glossary add`, driven as real subprocesses: the concurrency tests are only meaningful when
 * the writers are separate processes contending for the same lock.
 */
import { mkdirSync } from 'fs';
import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { VKB_ENTRY_POINT as VKB } from '../../tooling/dev/CliProcess';

interface GlossaryCorpus {
  root:         string;
  glossaryFile: string;
  run:          (args: string[]) => { exitCode: number; stdout: string; stderr: string };
  glossary:     () => Promise<string>;
}

const INITIAL_GLOSSARY = ['# Example Corpus — glossary', '', '| Abbreviation | Meaning | Context |', '|---|---|---|', ''].join('\n');

async function glossaryCorpus(contentLanguage = 'en', initialGlossary = INITIAL_GLOSSARY): Promise<GlossaryCorpus> {
  const root = await mkdtemp(join(tmpdir(), 'vkb-glossary-add-'));
  mkdirSync(join(root, '.vkb'), { recursive: true });
  mkdirSync(join(root, 'kb'), { recursive: true });
  await writeFile(
    join(root, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Example Corpus',
      content_language: contentLanguage,
      docs_dir:         'docs',
      kb_dir:           'kb',
      output_dir:       'out',
      summaries_dir:    'summaries',
      glossary_file:    'glossary.md',
      project_id:       'vkb-glossary-add-test',
    }),
  );
  const glossaryFile = join(root, 'kb', 'glossary.md');
  await writeFile(glossaryFile, initialGlossary);
  return {
    root,
    glossaryFile,
    run: (args: string[]) => {
      const command = Bun.spawnSync(['bun', VKB, ...args], { env: { ...process.env, VKB_WORK_ROOT: root }, stdout: 'pipe', stderr: 'pipe' });
      return { exitCode: command.exitCode, stdout: command.stdout.toString(), stderr: command.stderr.toString() };
    },
    glossary: () => readFile(glossaryFile, 'utf8'),
  };
}

function rowsOf(markdown: string): string[] {
  return markdown
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .filter((line) => !/^\|\s*(Abbreviation|Afkorting)\s*\|/i.test(line) && !/^\|[\s:-]+\|/.test(line));
}

/** A legacy conflicts section, which nothing writes but every reader still honours. */
const GLOSSARY_WITH_A_LEGACY_CONFLICTS_SECTION = [
  '# Example Corpus — glossary',
  '',
  '| Abbreviation | Meaning | Context |',
  '|---|---|---|',
  '| BV | Besloten Vennootschap |  |',
  '',
  '## Conflicts — one term, more than one meaning',
  '',
  '| Abbreviation | Meaning | Context |',
  '|---|---|---|',
  '| BV | Bruto Vloeroppervlak | conflicts with: Besloten Vennootschap |',
  '',
].join('\n');

async function withCorpus(action: (corpus: GlossaryCorpus) => Promise<void>, contentLanguage?: string, initialGlossary?: string): Promise<void> {
  const corpus = await glossaryCorpus(contentLanguage, initialGlossary);
  try {
    await action(corpus);
  } finally {
    await rm(corpus.root, { recursive: true, force: true });
  }
}

describe('vkb glossary add', () => {
  test('appends a row to the glossary\'s own table', async () => {
    await withCorpus(async (corpus) => {
      const result = corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership', '--context', 'used in the tender decks']);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain('Added "TCO"');
      expect(rowsOf(await corpus.glossary())).toEqual(['| TCO | Total Cost of Ownership | used in the tender decks |']);
    });
  });

  test('the added term is findable through the reader\'s own command', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'B.V.', 'Besloten Vennootschap']);
      const lookup = corpus.run(['acronym', 'bv']);
      expect(lookup.exitCode, lookup.stderr).toBe(0);
      expect(lookup.stdout).toContain('Besloten Vennootschap');
    });
  });

  test('a term the glossary already records with this meaning is left alone, byte for byte', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership']);
      const afterFirstAdd = await corpus.glossary();
      const second = corpus.run(['glossary', 'add', 'tco', 'total  cost of ownership.']);
      expect(second.exitCode, second.stderr).toBe(0);
      expect(second.stdout).toContain('Unchanged');
      expect(await corpus.glossary()).toBe(afterFirstAdd);
    });
  });

  test('a different meaning for a known term writes nothing until the caller decides the sense', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'EXA', 'Example Agency', '--context', 'the client']);
      const before = await corpus.glossary();
      const result = corpus.run(['glossary', 'add', 'EXA', 'The Example Agency', '--context', 'in the methodology annex']);
      expect(result.exitCode, result.stderr).toBe(2); // nothing written, a decision owed
      expect(result.stdout).toContain('Not written');
      expect(result.stdout).toContain('already recorded: Example Agency');
      expect(result.stdout, 'the way forward is named, not left to be guessed').toContain('--new-sense');
      expect(await corpus.glossary(), 'an undecided sense must leave the file byte for byte').toBe(before);
    });
  });

  test('--new-sense appends another meaning to the main table, beside the one already there', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'EXA', 'Example Agency', '--context', 'the client']);
      const result = corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis', '--context', 'in the methodology annex', '--new-sense']);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain('as another meaning');
      expect(result.stdout).toContain('also means: Example Agency');

      const glossary = await corpus.glossary();
      expect(rowsOf(glossary)).toEqual(['| EXA | Example Agency | the client |', '| EXA | Extended Analysis | in the methodology annex |']);
      expect(glossary).not.toContain('## ');
      expect(glossary).not.toContain('conflicts with');

      const lookup = corpus.run(['acronym', 'EXA']);
      expect(lookup.stdout).toContain('Example Agency');
      expect(lookup.stdout).toContain('Extended Analysis');
      expect(lookup.stdout).toContain('2 meanings');

      const resent = corpus.run(['glossary', 'add', 'exa', 'extended  analysis.', '--new-sense']);
      expect(resent.exitCode, resent.stderr).toBe(0);
      expect(resent.stdout).toContain('Unchanged');
      expect(rowsOf(await corpus.glossary()).length).toBe(2);
    });
  });

  test('--new-sense and --uncertain together are refused — one claims a meaning, the other that there is none', async () => {
    await withCorpus(async (corpus) => {
      const before = await corpus.glossary();
      const result = corpus.run(['glossary', 'add', 'ZQX', 'never spelled out', '--new-sense', '--uncertain']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('cannot be combined');
      expect(await corpus.glossary()).toBe(before);
    });
  });

  test('--uncertain files the term where an unsettled meaning belongs', async () => {
    await withCorpus(async (corpus) => {
      const result = corpus.run(['glossary', 'add', 'ZQX', 'appears only as a column header; never spelled out', '--uncertain']);
      expect(result.exitCode, result.stderr).toBe(0);
      const glossary = await corpus.glossary();
      expect(glossary).toContain('## Uncertain');
      expect(glossary).toContain('| ZQX | appears only as a column header; never spelled out |');
    });
  });

  test('a second uncertain term joins the section rather than starting another one', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'ZQX', 'never spelled out', '--uncertain']);
      corpus.run(['glossary', 'add', 'QRS', 'also never spelled out', '--uncertain']);
      const glossary = await corpus.glossary();
      expect(glossary.match(/^## /gm)?.length, 'one uncertain section, not one per term').toBe(1);
      expect(rowsOf(glossary).length).toBe(2);
    });
  });

  test('filing a settled term as uncertain is refused — it would undo the reading somebody made', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership']);
      const before = await corpus.glossary();
      const result = corpus.run(['glossary', 'add', 'TCO', 'not sure', '--uncertain']);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain('already settles this term');
      expect(await corpus.glossary()).toBe(before);
    });
  });

  test('uses the corpus\'s own language for every word it writes, not only the heading', async () => {
    await withCorpus(
      async (corpus) => {
        corpus.run(['glossary', 'add', 'ZQX', 'komt alleen als kolomkop voor', '--uncertain']);
        const uncertainSection = await corpus.glossary();
        expect(uncertainSection).toContain('## Onzeker');
        expect(uncertainSection).toContain('| Afkorting | Betekenis | Context |');
        expect(uncertainSection).not.toContain('| Abbreviation | Meaning | Context |\n|---|---|---|\n| ZQX');

      },
      'nl',
      ['# Voorbeeldcorpus — begrippenlijst', '', '| Afkorting | Betekenis | Context |', '|---|---|---|', ''].join('\n'),
    );
  });

  test('adopts a section the corpus already keeps for unsettled terms, whatever it calls it', async () => {
    await withCorpus(
      async (corpus) => {
        corpus.run(['glossary', 'add', 'ZQX', 'never spelled out', '--uncertain']);
        const glossary = await corpus.glossary();
        expect(glossary).toContain('## Still to verify');
        expect(glossary, 'a second section for the same role is how a glossary becomes unreadable').not.toContain('## Uncertain');
      },
      'en',
      [
        '# Example Corpus — glossary',
        '',
        '| Abbreviation | Meaning | Context |',
        '|---|---|---|',
        '',
        '## Still to verify',
        '',
        '| Abbreviation | Meaning | Context |',
        '|---|---|---|',
        '',
      ].join('\n'),
    );
  });

  test('keeps uncertain terms out of a conflicts section the glossary still holds', async () => {
    await withCorpus(
      async (corpus) => {
        const result = corpus.run(['glossary', 'add', 'ZQX', 'never spelled out', '--uncertain', '--json']);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout).section).toContain('Uncertain');

        const glossary = await corpus.glossary();
        const conflictsSection = glossary.slice(glossary.indexOf('## Conflicts'), glossary.indexOf('## Uncertain'));
        expect(conflictsSection).not.toContain('ZQX');
      },
      'en',
      GLOSSARY_WITH_A_LEGACY_CONFLICTS_SECTION,
    );
  });

  test('--section puts the row exactly where it was asked to go', async () => {
    await withCorpus(
      async (corpus) => {
        corpus.run(['glossary', 'add', 'EXA', 'Example Agency', '--section', 'Organisations']);
        const glossary = await corpus.glossary();
        const organisationsSection = glossary.slice(glossary.indexOf('## Organisations'));
        expect(organisationsSection).toContain('| EXA | Example Agency |');
      },
      'en',
      [
        '# Example Corpus — glossary',
        '',
        '| Abbreviation | Meaning | Context |',
        '|---|---|---|',
        '',
        '## Organisations',
        '',
        '| Abbreviation | Meaning | Context |',
        '|---|---|---|',
        '',
      ].join('\n'),
    );
  });

  test('a heading with no table under it gets one, instead of a second heading beside it', async () => {
    await withCorpus(
      async (corpus) => {
        corpus.run(['glossary', 'add', 'EXA', 'Example Agency', '--section', 'Organisations']);
        const glossary = await corpus.glossary();
        expect(glossary.match(/^## Organisations$/gm)?.length).toBe(1);
        expect(rowsOf(glossary)).toEqual(['| EXA | Example Agency |  |']);
      },
      'en',
      ['# Example Corpus — glossary', '', '| Abbreviation | Meaning | Context |', '|---|---|---|', '', '## Organisations', ''].join('\n'),
    );
  });

  test('counts a meaning a legacy conflicts section holds when judging the next one', async () => {
    await withCorpus(
      async (corpus) => {
        const third = corpus.run(['glossary', 'add', 'BV', 'Beheerd Vermogen', '--json']);
        expect(third.exitCode).toBe(2);
        const report = JSON.parse(third.stdout);
        expect(report.outcome).toBe('undecided-sense');
        expect(report.existingMeanings.sort()).toEqual(['Besloten Vennootschap', 'Bruto Vloeroppervlak']);

        const decided = JSON.parse(corpus.run(['glossary', 'add', 'BV', 'Beheerd Vermogen', '--new-sense', '--json']).stdout);
        expect(decided.outcome).toBe('another-meaning-added');
        expect(decided.section).toBe('');
        expect(decided.existingMeanings.sort()).toEqual(['Besloten Vennootschap', 'Bruto Vloeroppervlak']);
        const glossary = await corpus.glossary();
        expect(glossary.slice(0, glossary.indexOf('## Conflicts'))).toContain('| BV | Beheerd Vermogen |  |');
      },
      'en',
      GLOSSARY_WITH_A_LEGACY_CONFLICTS_SECTION,
    );
  });

  test('settling a term filed as uncertain is an add, and says the unresolved row is now stale', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'PSA', 'possibly a service agreement; not spelled out', '--uncertain']);
      const settled = corpus.run(['glossary', 'add', 'PSA', 'Product Service Agreement']);
      expect(settled.exitCode, settled.stderr).toBe(0);
      expect(settled.stdout).toContain('Added "PSA"');
      expect(settled.stdout).toContain('still listed as unresolved');
      expect(await corpus.glossary(), 'the uncertain row must survive').toContain('possibly a service agreement');
    });
  });

  test('refuses a term the glossary\'s own parser cannot read back', async () => {
    await withCorpus(async (corpus) => {
      // `:---` rather than `---`, which the argument parser reads as an option.
      for (const unstorableTerm of ['A', ':---', 'Abbreviation', 'Afkorting']) {
        const result = corpus.run(['glossary', 'add', unstorableTerm, 'Some meaning']);
        expect(result.exitCode, `"${unstorableTerm}" was accepted`).toBe(1);
        expect(result.stderr).toContain('not readable back');
      }
      expect(rowsOf(await corpus.glossary())).toEqual([]);
    });
  });

  test('a multi-word term does not claim its individual words as keys', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'Total Cost of Ownership', 'The lifetime cost of a system']);
      const separateTerm = corpus.run(['glossary', 'add', 'cost', 'An amount charged on the invoice', '--json']);
      expect(JSON.parse(separateTerm.stdout).outcome).toBe('added');
      const lookup = corpus.run(['acronym', 'of']);
      expect(lookup.stdout, '`of` must not resolve to the phrase that merely contains it').not.toContain('lifetime cost');
    });
  });

  test('a `##` inside a fenced code block is example text, not a section', async () => {
    await withCorpus(
      async (corpus) => {
        const result = corpus.run(['glossary', 'add', 'ZQX', 'never spelled out', '--uncertain', '--json']);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout).section).toBe('Uncertain — meaning not settled');
        const glossary = await corpus.glossary();
        expect(glossary.indexOf('| ZQX |')).toBeGreaterThan(glossary.lastIndexOf('```'));
      },
      'en',
      [
        '# Example Corpus — glossary',
        '',
        'Add a term with:',
        '',
        '```',
        '## Uncertain — meaning not settled',
        '| Abbreviation | Meaning | Context |',
        '```',
        '',
        '| Abbreviation | Meaning | Context |',
        '|---|---|---|',
        '',
      ].join('\n'),
    );
  });

  test('keeps the file\'s own line endings and its mode', async () => {
    await withCorpus(
      async (corpus) => {
        await chmod(corpus.glossaryFile, 0o600);
        expect(corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership']).exitCode).toBe(0);
        const glossary = await corpus.glossary();
        expect(glossary).toContain('| TCO | Total Cost of Ownership |  |\r\n');
        expect(glossary, 'one LF among CRLFs is a whole-file diff next time anything touches it').not.toMatch(/[^\r]\n/);
        expect((await stat(corpus.glossaryFile)).mode & 0o777, 'a confidential glossary must not be relaxed to 644').toBe(0o600);
      },
      'en',
      INITIAL_GLOSSARY.split('\n').join('\r\n'),
    );
  });

  test('writes through a symlinked glossary instead of replacing it with a regular file', async () => {
    await withCorpus(async (corpus) => {
      const realGlossary = join(corpus.root, 'kb', 'glossary.real.md');
      await rename(corpus.glossaryFile, realGlossary);
      await symlink(realGlossary, corpus.glossaryFile);
      expect(corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership']).exitCode).toBe(0);
      expect((await lstat(corpus.glossaryFile)).isSymbolicLink(), 'the symlink was replaced by a regular file').toBe(true);
      expect(await readFile(realGlossary, 'utf8'), 'the row went to the link, orphaning the real file').toContain('| TCO |');
    });
  });

  test('refuses a blank --section rather than quietly using the default table', async () => {
    await withCorpus(async (corpus) => {
      const result = corpus.run(['glossary', 'add', 'EXA', 'Example Agency', '--section', '   ']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('--section needs a heading');
    });
  });

  test('refuses an option it does not have, instead of running as if it were never typed', async () => {
    await withCorpus(async (corpus) => {
      const result = corpus.run(['glossary', 'add', 'GHI', 'A guess', '--uncertian']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('--uncertian');
      expect(rowsOf(await corpus.glossary())).toEqual([]);
    });
  });

  test('exits 2 on an undecided sense — nothing written, a decision owed — and 1 on a refusal', async () => {
    await withCorpus(async (corpus) => {
      expect(corpus.run(['glossary', 'add', 'EXA', 'Example Agency']).exitCode).toBe(0);
      expect(corpus.run(['glossary', 'add', 'EXA', 'Example Agency']).exitCode, 'unchanged is a success').toBe(0);
      expect(corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis']).exitCode).toBe(2);
      expect(corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis', '--json']).exitCode, 'still undecided, and still nothing written').toBe(2);
      expect(corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis', '--new-sense']).exitCode, 'another sense is a write').toBe(0);
      expect(corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis', '--json']).exitCode, 'the repeat is unchanged').toBe(0);
      expect(corpus.run(['glossary', 'add', 'TCO', 'Total Cost | of Ownership']).exitCode).toBe(1);
    });
  });

  test('--json answers in JSON on every path, refusals included', async () => {
    await withCorpus(async (corpus) => {
      const refused = corpus.run(['glossary', 'add', 'TCO', 'Total Cost | of Ownership', '--json']);
      expect(refused.exitCode).toBe(1);
      const report = JSON.parse(refused.stdout);
      expect(report.outcome).toBe('error');
      expect(report.message).toContain('cannot contain "|"');
      const added = corpus.run(['glossary', 'add', 'EXA', 'Example Agency', '--json']);
      expect(JSON.parse(added.stdout).outcome).toBe('added');
      const undecided = corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis', '--json']);
      expect(undecided.exitCode).toBe(2);
      expect(JSON.parse(undecided.stdout).outcome, 'a non-zero exit that is not an error still answers in JSON').toBe('undecided-sense');
    });
  });

  test('refuses a pipe rather than silently cutting the cell in two', async () => {
    await withCorpus(async (corpus) => {
      const before = await corpus.glossary();
      const result = corpus.run(['glossary', 'add', 'TCO', 'Total Cost | of Ownership']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('cannot contain "|"');
      expect(await corpus.glossary(), 'a refused write must leave the file alone').toBe(before);
    });
  });

  test('collapses a wrapped meaning onto one line instead of breaking the table', async () => {
    await withCorpus(async (corpus) => {
      const result = corpus.run(['glossary', 'add', 'TCO', 'Total Cost\n  of Ownership']);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(rowsOf(await corpus.glossary())).toEqual(['| TCO | Total Cost of Ownership |  |']);
    });
  });

  test('refuses an empty meaning, and says what to do with a term that has none', async () => {
    await withCorpus(async (corpus) => {
      const result = corpus.run(['glossary', 'add', 'ZQX', '   ']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('--uncertain');
      expect(rowsOf(await corpus.glossary())).toEqual([]);
    });
  });

  test('reports a corpus with no glossary file rather than inventing one', async () => {
    await withCorpus(async (corpus) => {
      await rm(corpus.glossaryFile);
      const result = corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('No glossary file');
    });
  });

  test('--json reports the outcome a caller has to branch on', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'EXA', 'Example Agency']);
      const added = JSON.parse(corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership', '--json']).stdout);
      expect(added.outcome).toBe('added');
      const unchanged = JSON.parse(corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership', '--json']).stdout);
      expect(unchanged.outcome).toBe('unchanged');
      const undecided = JSON.parse(corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis', '--json']).stdout);
      expect(undecided.outcome).toBe('undecided-sense');
      expect(undecided.existingMeanings).toEqual(['Example Agency']);
      const anotherMeaning = JSON.parse(corpus.run(['glossary', 'add', 'EXA', 'Extended Analysis', '--new-sense', '--json']).stdout);
      expect(anotherMeaning.outcome).toBe('another-meaning-added');
      expect(anotherMeaning.existingMeanings).toEqual(['Example Agency']);
      expect(anotherMeaning.reason).toBeNull();
      const firstSense = JSON.parse(corpus.run(['glossary', 'add', 'KPI', 'Key Performance Indicator', '--new-sense', '--json']).stdout);
      expect(firstSense.outcome).toBe('added');
    });
  });
});

describe('vkb glossary add under concurrency', () => {
  const CONCURRENT_WRITERS = 12;

  // Deterministic: racing real processes usually never overlaps, so that test passes without a lock.
  test('waits for a lock another live process holds, instead of writing over its reading', async () => {
    await withCorpus(async (corpus) => {
      const lockFile = `${corpus.glossaryFile}.lock`;
      await writeFile(lockFile, `${process.pid}\n`);
      const writer = Bun.spawn(['bun', VKB, 'glossary', 'add', 'TCO', 'Total Cost of Ownership'], {
        env:    { ...process.env, VKB_WORK_ROOT: corpus.root },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      await Bun.sleep(1500);
      expect(rowsOf(await corpus.glossary()), 'it wrote while another process held the lock').toEqual([]);

      await rm(lockFile);
      expect(await writer.exited).toBe(0);
      expect(rowsOf(await corpus.glossary())).toEqual(['| TCO | Total Cost of Ownership |  |']);
    });
  }, 30_000);

  // Between `open(wx)` and writing the pid the lock file is empty; that must read as ALIVE.
  test('never steals a lock it cannot read the owner of', async () => {
    await withCorpus(async (corpus) => {
      await writeFile(`${corpus.glossaryFile}.lock`, '');
      const result = corpus.run(['glossary', 'add', 'RACE', 'Written over a live holder']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('locked by another vkb process');
      expect(rowsOf(await corpus.glossary())).toEqual([]);
    });
  }, 30_000);

  // EPERM from `kill(pid, 0)` means ALIVE; pid 1 is a live process that is not ours on every platform here.
  test('reads a permission error from the liveness check as alive, not as a corpse', async () => {
    await withCorpus(async (corpus) => {
      await writeFile(`${corpus.glossaryFile}.lock`, '1\n');
      const result = corpus.run(['glossary', 'add', 'RACE', 'Written over another user\'s holder']);
      expect(result.exitCode).toBe(1);
      expect(rowsOf(await corpus.glossary())).toEqual([]);
    });
  }, 30_000);

  test('loses no row when a batch of separate processes writes at once', async () => {
    await withCorpus(async (corpus) => {
      const writers = Array.from({ length: CONCURRENT_WRITERS }, (_unusedSlot, index) =>
        Bun.spawn(['bun', VKB, 'glossary', 'add', `TRM${index}`, `Meaning number ${index}`], {
          env:    { ...process.env, VKB_WORK_ROOT: corpus.root },
          stdout: 'pipe',
          stderr: 'pipe',
        }),
      );
      const exitCodes = await Promise.all(writers.map((writer) => writer.exited));
      expect(exitCodes.every((code) => code === 0), `not every writer succeeded: ${exitCodes.join(',')}`).toBe(true);

      const rows = rowsOf(await corpus.glossary());
      expect(rows.length).toBe(CONCURRENT_WRITERS);
      for (let index = 0; index < CONCURRENT_WRITERS; index++) {
        expect(rows).toContain(`| TRM${index} | Meaning number ${index} |  |`);
      }
    }, 'en');
  }, 60_000);

  test('leaves no lock or temporary file behind', async () => {
    await withCorpus(async (corpus) => {
      corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership']);
      const knowledgeBaseFiles = await readdir(join(corpus.root, 'kb'));
      expect(knowledgeBaseFiles).toEqual(['glossary.md']);
    });
  });

  test('takes over a lock whose owning process is gone, instead of waiting out a dead agent', async () => {
    await withCorpus(async (corpus) => {
      // A pid no process holds: the state a killed agent leaves behind.
      const deadProcessId = 2_147_483_646;
      await writeFile(`${corpus.glossaryFile}.lock`, `${deadProcessId}\n`);
      const result = corpus.run(['glossary', 'add', 'TCO', 'Total Cost of Ownership']);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(rowsOf(await corpus.glossary()).length).toBe(1);
    });
  }, 30_000);
});
