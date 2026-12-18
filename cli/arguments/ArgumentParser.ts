// A factory of closures rather than a class: a class cannot be destructured (`const { flag } = parser` loses `this`).
import { OPTION_NAMES_WITH_VALUES } from './OptionsWithValues';

export interface ArgumentParser {
  flag(name: string): boolean;
  /** A single-letter flag, e.g. `-i`. */
  shortFlag(letter: string): boolean;
  option(name: string): string | undefined;
  optionValues(name: string): string[];
  positionals(shortFlagsToDrop?: readonly string[]): string[];
  positional(): string | undefined;
  joinedPositionalsFrom(index: number): string | undefined;
  rejectExtraPositionals(consumedCount: number, usage: string): void;
  rejectUnknownOptions(knownOptionNames: readonly string[], usage: string, knownShortFlags?: readonly string[]): void;
  /** The arguments after the command word, untouched; `vkb fixture` parses its own. */
  readonly rawArguments: readonly string[];
}

export function createArgumentParser(remainingArgs: readonly string[]): ArgumentParser {
  // Options stop at a bare `--`; everything after it is positional (`vkb context -- "-x"`).
  const separatorIndex = remainingArgs.indexOf('--');
  const optionScanEnd = separatorIndex === -1 ? remainingArgs.length : separatorIndex;
  const optionArgs = remainingArgs.slice(0, optionScanEnd);
  const argsAfterSeparator = remainingArgs.slice(optionScanEnd + 1);

  function flag(name: string): boolean {
    return optionArgs.includes(`--${name}`);
  }

  function shortFlag(letter: string): boolean {
    return optionArgs.includes(`-${letter}`);
  }

  /**
   * Value of `--name value` or `--name=value`. A missing or empty value stops the command rather than
   * defaulting: an unset shell variable must not silently widen a scope to the whole corpus.
   */
  function option(name: string): string | undefined {
    const optionToken = `--${name}`;
    for (let argIndex = 0; argIndex < optionArgs.length; argIndex++) {
      const arg = optionArgs[argIndex]!;
      if (arg.startsWith(`${optionToken}=`)) {
        const inlineValue = arg.slice(optionToken.length + 1);
        if (inlineValue) return inlineValue;
        exitOnValuelessOption(name);
      }
      if (arg !== optionToken) continue;
      const nextArg = optionArgs[argIndex + 1];
      if (nextArg !== undefined && !nextArg.startsWith('--')) {
        if (nextArg) return nextArg;
        exitOnValuelessOption(name);
      }
      exitOnValuelessOption(name);
    }
    return undefined;
  }

  function exitOnValuelessOption(name: string): never {
    console.error(`--${name} needs a value: --${name} <value> (or --${name}=<value>).`);
    process.exit(1);
  }

  /** Every value of a repeatable option: `--also "y" --also "z"`. */
  function optionValues(name: string): string[] {
    const optionToken = `--${name}`;
    const values: string[] = [];
    for (let argIndex = 0; argIndex < optionArgs.length; argIndex++) {
      const arg = optionArgs[argIndex]!;
      if (arg.startsWith(`${optionToken}=`)) {
        const inlineValue = arg.slice(optionToken.length + 1);
        if (!inlineValue) exitOnValuelessOption(name);
        values.push(inlineValue);
        continue;
      }
      if (arg !== optionToken) continue;
      const nextArg = optionArgs[argIndex + 1];
      if (nextArg === undefined || nextArg.startsWith('--')) exitOnValuelessOption(name);
      values.push(nextArg);
    }
    return values;
  }

  /** Positionals in order, with options and their values removed; only a real `--option` token consumes the next argument. */
  function positionals(shortFlagsToDrop: readonly string[] = []): string[] {
    const values: string[] = [];
    let nextArgumentIsAnOptionValue = false;
    for (const arg of optionArgs) {
      if (nextArgumentIsAnOptionValue) {
        nextArgumentIsAnOptionValue = false;
        continue;
      }
      if (arg.startsWith('--')) {
        const optionName = arg.slice(2).split('=')[0] ?? '';
        nextArgumentIsAnOptionValue = !arg.includes('=') && OPTION_NAMES_WITH_VALUES.has(optionName);
        continue;
      }
      // Only before the separator: after `--`, `-i` is a positional.
      if (shortFlagsToDrop.includes(arg)) continue;
      values.push(arg);
    }
    values.push(...argsAfterSeparator);
    return values;
  }

  /** The first positional argument (skipping flags and their values). */
  function positional(): string | undefined {
    return positionals()[0];
  }

  /** The positionals from `index` on, joined into one free-text term. */
  function joinedPositionalsFrom(index: number): string | undefined {
    const terms = positionals().slice(index);
    return terms.length ? terms.join(' ') : undefined;
  }

  /** Stop on unexpected positionals: an unquoted path with a space must not be acted on by its first word. */
  function rejectExtraPositionals(consumedCount: number, usage: string): void {
    const extra = positionals().slice(consumedCount);
    if (!extra.length) return;
    console.error(`Unexpected extra argument(s): ${extra.map((argument) => `"${argument}"`).join(', ')}.`);
    console.error('  An argument containing spaces has to be quoted.');
    console.error(`  Usage: ${usage}`);
    process.exit(1);
  }

  /** Stop on an option this command does not have: a misspelled safety flag must not vanish silently. */
  function rejectUnknownOptions(knownOptionNames: readonly string[], usage: string, knownShortFlags: readonly string[] = []): void {
    const known = new Set(knownOptionNames);
    // Kept apart from the long names, so `--i` is not accepted as a known long option.
    const knownShort = new Set(knownShortFlags);
    const unknownLongOptions = optionArgs
      .filter((argument) => argument.startsWith('--'))
      .map((argument) => argument.slice(2).split('=')[0] ?? '')
      .filter((name) => !known.has(name))
      .map((name) => `--${name}`);
    // Only a single letter behind the dash is a short flag, so terms like "-30%" stay positionals.
    const unknownShortFlags = optionArgs
      .filter((argument) => /^-[A-Za-z]$/.test(argument))
      .filter((argument) => !knownShort.has(argument.slice(1)));
    const unknown = [...unknownLongOptions, ...unknownShortFlags];
    if (!unknown.length) return;
    console.error(`Unknown option(s): ${unknown.join(', ')}.`);
    console.error(`  Usage: ${usage}`);
    process.exit(1);
  }


  return {
    flag,
    shortFlag,
    option,
    optionValues,
    positionals,
    positional,
    joinedPositionalsFrom,
    rejectExtraPositionals,
    rejectUnknownOptions,
    rawArguments: remainingArgs,
  };
}
