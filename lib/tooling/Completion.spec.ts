/**
 * A command missing from the completion spec simply never completes, so these tests guard drift
 * between the spec, the CLI's command table, and the other lists the CLI validates against.
 */
import { describe, expect, test }   from 'bun:test';
import { COMMAND_NAMES }            from '../../cli/CommandTable';
import { helpText }                 from '../../cli/HelpText';
import { OPTION_NAMES_WITH_VALUES } from '../../cli/arguments/OptionsWithValues';
import { CARD_SUBCOMMANDS }         from '../../cli/card/CardCommand';
import { EMBED_SUBCOMMANDS }        from '../../cli/embed/EmbedCommand';
import { GLOSSARY_SUBCOMMANDS }     from '../../cli/glossary/GlossaryCommand';
import { PICTURE_SUBCOMMANDS }      from '../../cli/picture/PictureCommand';
import { LANGUAGE_CODES }           from '../content/language/Language';
import { SETTABLE_CONFIG_KEYS }     from '../platform/CorpusConfig';
import {
  COMPLETION_SPEC,
  HIDDEN_COMMAND_NAMES,
  SUPPORTED_COMPLETION_SHELLS,
  bashCompletionScript,
  completionScriptFor,
  topLevelCommandNames,
  zshCompletionScript,
} from './Completion';

/** Every surface `vkb` documents itself on: the rendered top-level help. */
const DOCUMENTED_SURFACES = () => HELP_TEXT;

/** The help text as `vkb` prints it; the settings are placeholders no check reads. */
const HELP_TEXT = helpText({
  documentsDirectory:            '01 - Sources',
  searchResultLimit:             12,
  contextWindowCharacters:       160,
  contextMaximumHits:            80,
  contextMaximumHitsPerDocument: 5,
});


/** The command names the dispatch table handles; imported, not scraped, so it cannot vacuously return `[]`. */
function dispatchedCommandNames(): string[] {
  return [...COMMAND_NAMES];
}

/** The option names `OPTION_NAMES_WITH_VALUES` declares, imported rather than scraped. */
function optionNamesWithValuesInCli(): string[] {
  return [...OPTION_NAMES_WITH_VALUES];
}

describe('the spec covers the CLI', () => {
  test('every dispatched command has a completion entry, unless it is declared hidden', () => {
    const missing = dispatchedCommandNames()
      .filter((name) => !HIDDEN_COMMAND_NAMES.includes(name))
      .filter((name) => !topLevelCommandNames().includes(name));
    expect(missing).toEqual([]);
  });

  test('every hidden command is one the CLI actually dispatches', () => {
    // Otherwise the exemption outlives the command and silently covers a future typo.
    const dispatched = dispatchedCommandNames();
    expect(HIDDEN_COMMAND_NAMES.filter((name) => !dispatched.includes(name))).toEqual([]);
  });

  test('no hidden command appears in the completion spec or the help text', () => {
    for (const name of HIDDEN_COMMAND_NAMES) {
      expect(topLevelCommandNames()).not.toContain(name);
      expect(DOCUMENTED_SURFACES()).not.toContain(`\n  ${name} `);
    }
  });

  test('every completion entry is documented in the help text', () => {
    // Completion offering a command the help denies is the most confusing shape of this drift.
    const undocumented = topLevelCommandNames().filter((name) => !new RegExp(`^  ${name}[ \n]`, 'm').test(DOCUMENTED_SURFACES()));
    expect(undocumented, `\`vkb help\` documents no ${undocumented.join(', ')} — add an entry beside the others.`).toEqual([]);
  });

  test('every option the completion spec offers is named in the help text', () => {
    // A flag a user can tab-complete but cannot read about.
    const undocumented: string[] = [];
    interface OptionNamingCommand {
      name:         string;
      options?:     readonly { name: string }[];
      subcommands?: readonly OptionNamingCommand[];
    }
    const walk = (commands: readonly OptionNamingCommand[], path: string): void => {
      for (const command of commands) {
        const commandPath = path ? `${path} ${command.name}` : command.name;
        if (HIDDEN_COMMAND_NAMES.includes(command.name)) continue;
        for (const option of command.options ?? []) if (!DOCUMENTED_SURFACES().includes(`--${option.name}`)) undocumented.push(`${commandPath} --${option.name}`);
        walk(command.subcommands ?? [], commandPath);
      }
    };
    walk(COMPLETION_SPEC, '');
    expect(undocumented, `\`vkb help\` never mentions ${undocumented.join(', ')}.`).toEqual([]);
  });

  test('no completion entry names a command the CLI does not dispatch', () => {
    const dispatched = dispatchedCommandNames();
    const unknown = topLevelCommandNames().filter((name) => !dispatched.includes(name));
    expect(unknown).toEqual([]);
  });

  test('every option that takes a value is one the CLI\'s positional scanner skips', () => {
    // `positionals()` skips an option's value by this list; otherwise the value is read as an argument.
    const declaredInCli = new Set(optionNamesWithValuesInCli());
    const valueOptions = new Set<string>();
    const walk = (commands: typeof COMPLETION_SPEC): void => {
      for (const command of commands) {
        for (const option of command.options ?? []) if (option.takesValue) valueOptions.add(option.name);
        if (command.subcommands) walk(command.subcommands);
      }
    };
    walk(COMPLETION_SPEC);
    expect([...valueOptions].filter((name) => !declaredInCli.has(name))).toEqual([]);
  });

  test('every option the CLI reads a value for is marked takesValue in the spec', () => {
    // The reverse direction: a value-option the spec leaves unmarked completes the option again instead of a value.
    const declaredInCli = optionNamesWithValuesInCli();
    // Per name, as `OPTION_NAMES_WITH_VALUES` is: a name may take a value under one command only.
    const namesOfferedBySpec = new Set<string>();
    const namesMarkedTakesValue = new Set<string>();
    const walk = (commands: typeof COMPLETION_SPEC): void => {
      for (const command of commands) {
        for (const option of command.options ?? []) {
          namesOfferedBySpec.add(option.name);
          if (option.takesValue) namesMarkedTakesValue.add(option.name);
        }
        if (command.subcommands) walk(command.subcommands);
      }
    };
    walk(COMPLETION_SPEC);
    // Free-text value options are deliberately not completable.
    const unmarked = declaredInCli.filter((name) => namesOfferedBySpec.has(name) && !namesMarkedTakesValue.has(name));
    expect(unmarked).toEqual([]);
  });

  /** `vkb glossary` dispatches on a positional, which the command-table check cannot reach. */
  test('the glossary subcommands are the ones the CLI accepts, and every one is in `vkb help`', () => {
    const accepted = [...GLOSSARY_SUBCOMMANDS].sort();
    const specified = COMPLETION_SPEC.find((command) => command.name === 'glossary')?.subcommands?.map((sub) => sub.name);
    expect(specified?.sort()).toEqual(accepted);
    for (const subcommand of accepted) {
      expect(new RegExp(`^  glossary ${subcommand}[ \n]`, 'm').test(DOCUMENTED_SURFACES()), `\`vkb help\` has no entry for "glossary ${subcommand}"`).toBe(true);
    }
  });

  /** `vkb card` dispatches on a positional too. */
  test('the card subcommands are the ones the CLI accepts, and every one is in `vkb help`', () => {
    const accepted = [...CARD_SUBCOMMANDS].sort();
    const specified = COMPLETION_SPEC.find((command) => command.name === 'card')?.subcommands?.map((sub) => sub.name);
    expect(specified?.sort()).toEqual(accepted);
    for (const subcommand of accepted) {
      expect(new RegExp(`^  card ${subcommand}[ \n]`, 'm').test(DOCUMENTED_SURFACES()), `\`vkb help\` has no entry for "card ${subcommand}"`).toBe(true);
    }
  });

  /** `vkb picture` dispatches on a positional too. */
  test('the picture subcommands are the ones the CLI accepts, and every one is in `vkb help`', () => {
    const accepted = [...PICTURE_SUBCOMMANDS].sort();
    const specified = COMPLETION_SPEC.find((command) => command.name === 'picture')?.subcommands?.map((sub) => sub.name);
    expect(specified?.sort()).toEqual(accepted);
    for (const subcommand of accepted) {
      expect(new RegExp(`^  picture ${subcommand}[ \n]`, 'm').test(DOCUMENTED_SURFACES()), `\`vkb help\` has no entry for "picture ${subcommand}"`).toBe(true);
    }
  });

  /** `vkb embed` dispatches on a positional too; `serve` is the subcommand an agent starts. */
  test('the embed subcommands are the ones the CLI accepts, and every one is in `vkb help`', () => {
    const accepted = [...EMBED_SUBCOMMANDS].sort();
    const specified = COMPLETION_SPEC.find((command) => command.name === 'embed')?.subcommands?.map((sub) => sub.name);
    expect(specified?.sort()).toEqual(accepted);
    for (const subcommand of accepted) {
      expect(new RegExp(`^  embed ${subcommand}[ \n]`, 'm').test(DOCUMENTED_SURFACES()), `\`vkb help\` has no entry for "embed ${subcommand}"`).toBe(true);
    }
  });

  test('`config set` completes exactly the settable keys', () => {
    const configSet = COMPLETION_SPEC.find((command) => command.name === 'config')?.subcommands?.find(
      (sub) => sub.name === 'set',
    );
    expect(configSet?.argumentValues?.[0]?.values).toEqual(SETTABLE_CONFIG_KEYS);
  });
});

/**
 * One flag per language pack, derived from `LANGUAGE_CODES` everywhere except `cli/HelpText.ts`,
 * which spells them by hand — so these tests make the help drift loudly.
 */
describe('the language flags', () => {
  const languageCodes: readonly string[] = LANGUAGE_CODES;

  /** One command's entry in `vkb help`: from its `  <name> ` line up to the next command's. */
  function helpEntryOf(commandName: string): string {
    const entryStart = HELP_TEXT.search(new RegExp(`^  ${commandName}[ \n]`, 'm'));
    expect(entryStart, `\`vkb help\` has no ${commandName} entry`).toBeGreaterThanOrEqual(0);
    // The next entry starts with two spaces and a letter; continuation lines are indented further.
    const afterFirstWord = entryStart + 3;
    const nextEntryOffset = HELP_TEXT.slice(afterFirstWord).search(/^ {2}[a-z]/m);
    return HELP_TEXT.slice(entryStart, nextEntryOffset < 0 ? undefined : afterFirstWord + nextEntryOffset);
  }

  test('every command offering a language flag offers one per language, and its help entry names exactly those', () => {
    const offeringCommands = COMPLETION_SPEC.filter((command) => (command.options ?? []).some((option) => languageCodes.includes(option.name)));
    // Named, so the loop below cannot pass by finding nothing to check.
    expect(offeringCommands.map((command) => command.name)).toContain('search');
    for (const command of offeringCommands) {
      const offeredLanguageFlags = (command.options ?? []).map((option) => option.name).filter((name) => languageCodes.includes(name));
      expect(offeredLanguageFlags.sort(), `${command.name}'s completion entry`).toEqual([...languageCodes].sort());
      // Every language is spelled, so a new pack fails here until the help names its flag.
      const spelledTwoLetterFlags = [...helpEntryOf(command.name).matchAll(/--([a-z]{2})(?![a-z-])/g)].map((match) => match[1]!);
      expect([...new Set(spelledTwoLetterFlags)].sort(), `\`vkb help\`'s ${command.name} entry`).toEqual([...languageCodes].sort());
    }
  });

  test('no language flag collides with another option of search or coverage, or with a flag that takes no value', () => {
    // A language code spelled like an existing option would be offered twice and read as a phrasing.
    for (const commandName of ['search', 'coverage']) {
      const command = COMPLETION_SPEC.find((entry) => entry.name === commandName);
      expect(command, `${commandName} has a completion entry`).toBeDefined();
      const optionNames = (command!.options ?? []).map((option) => option.name);
      expect(optionNames.filter((name, position) => optionNames.indexOf(name) !== position), `${commandName} offers an option twice`).toEqual([]);
    }
    // One set for the whole CLI, so `--<code>` consumes the next word under every command.
    for (const code of languageCodes) expect(OPTION_NAMES_WITH_VALUES.has(code), `--${code} takes its value`).toBe(true);
    const booleanFlagsSpelledLikeALanguage: string[] = [];
    const walk = (commands: readonly CompletionCommandLike[], path: string): void => {
      for (const command of commands) {
        const commandPath = path ? `${path} ${command.name}` : command.name;
        for (const option of command.options ?? []) {
          if (languageCodes.includes(option.name) && !option.takesValue) booleanFlagsSpelledLikeALanguage.push(`${commandPath} --${option.name}`);
        }
        walk(command.subcommands ?? [], commandPath);
      }
    };
    walk(COMPLETION_SPEC, '');
    expect(booleanFlagsSpelledLikeALanguage).toEqual([]);
  });
});

interface CompletionCommandLike {
  name:         string;
  options?:     readonly { name: string; takesValue?: boolean }[];
  subcommands?: readonly CompletionCommandLike[];
}

describe('the generated scripts', () => {
  test('zsh: defines the completer and registers it', () => {
    const script = zshCompletionScript();
    expect(script).toContain('_vkb() {');
    expect(script).toContain('compdef _vkb vkb');
    // `_describe` reads `candidate:description`, so an unescaped colon cuts the description short.
    const candidateLines = script.split('\n').filter((line) => /^\s*'.*'$/.test(line));
    expect(candidateLines.length).toBeGreaterThan(0);
    for (const line of candidateLines) {
      const unescapedColonCount = (line.replace(/\\:/g, '').match(/:/g) ?? []).length;
      expect({ line, unescapedColonCount }).toEqual({ line, unescapedColonCount: 1 });
    }
  });

  test('bash: defines the completer and registers it', () => {
    const script = bashCompletionScript();
    expect(script).toContain('_vkb_complete() {');
    expect(script).toContain('complete -F _vkb_complete vkb');
  });

  test('both name every top-level command', () => {
    for (const shell of SUPPORTED_COMPLETION_SHELLS) {
      const script = completionScriptFor(shell);
      for (const name of topLevelCommandNames()) expect(script).toContain(name);
    }
  });

  test('both are deterministic — an install can compare them byte for byte', () => {
    for (const shell of SUPPORTED_COMPLETION_SHELLS) {
      expect(completionScriptFor(shell)).toBe(completionScriptFor(shell));
    }
  });
});
