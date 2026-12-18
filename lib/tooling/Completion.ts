/**
 * Shell completion for the vkb CLI: one declarative spec of the command surface, and a generator per
 * shell. The scripts are static and never run vkb, so only what the source knows is offered —
 * document paths and categories are corpus state and are left uncompleted.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'fs';
import { homedir }                             from 'os';
import { join }                                from 'path';
import { CONFIG }                              from '../Config';
import { EMBEDDING_MODEL_IDS }                 from '../content/Embedding';
import { LANGUAGE_CODES, languageDisplayName } from '../content/language/Language';
import { SETTABLE_CONFIG_KEYS }                from '../platform/CorpusConfig';
import { SOURCE_KIND_NAMES }                   from '../ui/Contracts';

export interface CompletionOption {
  /** Written without the leading dashes: `top` is offered as `--top`. */
  name:        string;
  description: string;
  /** Consumes the next word (`--top 5`), which the word scanner must skip. */
  takesValue?: boolean;
  /** The closed set the value comes from; absent means a free value. */
  values?:     readonly string[];
}

export interface CompletionArgument {
  /** Shown as the group heading while completing this argument. */
  label:  string;
  values: readonly string[];
}

export interface CompletionCommand {
  name:            string;
  /** One line, shown next to the candidate in zsh. */
  description:     string;
  options?:        readonly CompletionOption[];
  subcommands?:    readonly CompletionCommand[];
  /** Closed-set values for positional arguments, by position after the command itself. */
  argumentValues?: readonly CompletionArgument[];
}

const JSON_OPTION: CompletionOption = { name: 'json', description: 'Machine-readable output' };

/** The whole command surface, in the order `vkb` prints its help. */
export const COMPLETION_SPEC: readonly CompletionCommand[] = [
  { name: 'init', description: 'Interactive setup: working directory, source directory, tooling' },
  { name: 'update', description: 'Bring an existing working directory up to the latest layout' },
  {
    name:        'config',
    description: 'Show the config, or change a key',
    subcommands: [
      { name: 'show', description: 'Print the active configuration' },
      { name: 'set-source', description: 'Point this working directory at a source directory' },
      {
        name:           'set',
        description:    'Set one config key',
        argumentValues: [{ label: 'config key', values: SETTABLE_CONFIG_KEYS }],
      },
    ],
  },
  {
    name:        'source',
    description: 'List the sources this corpus draws from, or add and remove one',
    subcommands: [
      { name: 'list', description: 'The configured sources: mount, kind and whether each is reachable' },
      {
        name:        'add',
        description: 'Draw from one more source, mirrored into its own folder of the working copy',
        options:     [
          { name: 'mount', description: 'Folder of the working copy this source populates', takesValue: true },
          {
            name: 'kind', description: 'What the source is: a folder of documents, or an org chart the org tool reads', takesValue: true, values: SOURCE_KIND_NAMES
          },
        ],
      },
      {
        name:        'remove',
        description: 'Stop drawing from a source (its copy is kept unless --purge)',
        options:     [{ name: 'purge', description: 'Also delete its copy, so the next sync marks those documents deleted' }],
      },
    ],
  },
  {
    name:        'sync',
    description: 'Mirror every source, extract changes, rebuild the index',
    options:     [
      { name: 'dry-run', description: 'Write nothing; name the files the mirror would copy or remove' },
      { name: 'no-copy', description: 'Scan the existing working copy without re-mirroring' },
      { name: 'accept-deletions', description: 'Record the deletions even when a whole mount came out empty' },
      { name: 'mirror-only', description: 'Mirror the sources and stop, before anything is classified or extracted' },
    ],
  },
  {
    name:        'new',
    description: 'What changed since the last review, and what still needs prose',
    options:     [
      { name: 'done', description: 'Set the review checkpoint' },
      { name: 'force', description: 'Set the checkpoint even while cards are incomplete' },
      { name: 'all', description: 'With --json: every document in the corpus, not only the window' },
      JSON_OPTION,
    ],
  },
  {
    name:        'batch',
    description: 'The picture and card fan-outs, prepared as workflow scripts a runner executes',
    subcommands: [
      {
        name:        'prepare',
        description: 'Generate one stage\'s fan-out scripts, each item\'s packet already in its agent\'s prompt',
        options:     [
          { name: 'group-size', description: 'Items per generated script (default 20 documents, 320 pictures)', takesValue: true },
          { name: 'only', description: 'Prepare just this document or picture key; repeatable', takesValue: true },
          JSON_OPTION,
        ],
        // Pictures before cards: a description is spliced into the text a card agent reads.
        argumentValues: [{ label: 'batch stage', values: ['describe', 'verify-pictures', 'create'] }],
      },
    ],
  },
  {
    name:        'search',
    description: 'BM25 search over cards and extracted texts',
    options:     [
      { name: 'top', description: 'How many documents to print', takesValue: true },
      // One per language pack, derived as the command derives them.
      ...LANGUAGE_CODES.map((code): CompletionOption => ({
        name:        code,
        description: `A phrasing in ${languageDisplayName(code)}; repeatable, and its best documents are kept in the answer`,
        takesValue:  true,
      })),
      { name: 'also', description: 'Another query to fuse in by rank; repeatable', takesValue: true },
      { name: 'category', description: 'Restrict to one top-level folder', takesValue: true },
      { name: 'lexical', description: 'BM25 alone — leave dense retrieval out of the ranking' },
      { name: 'hybrid', description: 'Accepted for compatibility: fusion is the default' },
      { name: 'embedding-only', description: 'Rank by dense retrieval alone, BM25 not consulted; refuses where the default would fall back' },
      JSON_OPTION,
    ],
  },
  {
    name:        'coverage',
    description: 'Read an outline or a draft as queries: what the corpus holds that it does not cite',
    options:     [
      ...LANGUAGE_CODES.map((code): CompletionOption => ({
        name:        code,
        description: `The draft's version in ${languageDisplayName(code)}; read with the others as one draft`,
        takesValue:  true,
      })),
      { name: 'per-section', description: 'How many candidate documents to report per section', takesValue: true },
      { name: 'depth', description: 'How deep each section\'s candidate pool goes', takesValue: true },
      { name: 'category', description: 'Restrict to one top-level folder', takesValue: true },
      { name: 'not-near', description: 'Also list the in-scope documents no section came near (needs --category)' },
      { name: 'max-sections', description: 'Refuse a draft cut into more sections than this', takesValue: true },
      { name: 'lexical', description: 'BM25 alone — leave dense retrieval out of the ranking' },
      { name: 'hybrid', description: 'Accepted for compatibility: fusion is the default' },
      JSON_OPTION,
    ],
  },
  {
    name:        'context',
    description: 'Exact/regex occurrences in the extracted texts, cited by slide or page anchor',
    options:     [
      { name: 'path', description: 'Sweep one document or one subtree instead of the whole corpus', takesValue: true },
      { name: 'category', description: 'Sweep one top-level category instead of the whole corpus', takesValue: true },
      { name: 'window', description: 'Characters of context on each side of a hit', takesValue: true },
      { name: 'max-hits', description: 'Ceiling on hits over the whole corpus', takesValue: true },
      { name: 'per-file', description: 'Ceiling on hits from any one document', takesValue: true },
      { name: 'extracted-only', description: 'Sweep the mechanical extraction alone — no picture descriptions' },
      { name: 'ignore-case', description: 'Match case-insensitively (also -i)' },
      { name: 'anchor', description: 'Print one anchor\'s text of one document instead of sweeping the corpus', takesValue: true },
      JSON_OPTION,
    ],
  },
  { name: 'acronym', description: 'Look up one or more abbreviations in the glossary', options: [JSON_OPTION] },
  {
    name:        'glossary',
    description: 'Work with the corpus glossary',
    subcommands: [
      {
        name:        'scan',
        description: 'Abbreviation candidates the glossary does not list yet',
        options:     [
          { name: 'pending', description: 'Scope to the documents vkb new lists' },
          JSON_OPTION,
        ],
      },
      {
        name:        'add',
        description: 'Record one term — additive, concurrency-safe, never overwrites',
        options:     [
          { name: 'context', description: 'Where the term is used', takesValue: true },
          { name: 'new-sense', description: 'A different sense of a term that already has a meaning' },
          { name: 'uncertain', description: 'File it as a meaning the corpus never settles' },
          { name: 'section', description: 'Write into a named section', takesValue: true },
          JSON_OPTION,
        ],
      },
    ],
  },
  {
    name:        'doc',
    description: 'Metadata, history and the card\'s path for one document',
    options:     [
      { name: 'card', description: 'Print the card itself — rendered, or as stored with --json' },
      { name: 'json', description: 'Machine-readable output; with --card, the card exactly as stored' },
    ],
  },
  {
    name:        'card',
    description: 'Summary cards',
    subcommands: [
      { name: 'new', description: 'Scaffold a card with the deterministic fields prefilled' },
      {
        name:        'fill',
        description: 'Write the fields you authored, from a JSON object on stdin',
        options:     [{ name: 'restamp', description: 'Record that you re-read the card against the document as it is now' }],
      },
      {
        name:        'packet',
        description: 'Everything needed to write or revise one card, in one read: the card as stored, the document map, the glossary, the diff, the extraction',
        options:     [
          { name: 'part', description: 'The N-th part of a packet cut under the 30 KB a tool result may carry inline', takesValue: true },
        ],
      },
      { name: 'move', description: 'Adopt an existing card for a document that moved and was edited' },
    ],
  },
  {
    name:        'picture',
    description: 'The descriptions of the pictures inside documents, keyed on the picture rather than on the document',
    subcommands: [
      {
        name:        'fill',
        description: 'Store what you wrote about one picture, from a JSON object on stdin, in every folder that places it',
        options:     [
          { name: 'replace', description: 'Write over stored copies that disagree with each other, once a person has settled which reading is right' },
          JSON_OPTION,
        ],
      },
      {
        name:        'verify',
        description: 'Record the verifying pass\'s verdict on a description, from a JSON object on stdin',
        options:     [JSON_OPTION],
      },
      {
        name:        'packet',
        description: 'The crop, the record and each placement\'s own text, for one or more pictures',
        options:     [JSON_OPTION],
      },
    ],
  },
  {
    name:        'extract',
    description: 'Re-run extraction, language detection and pre-rendering; never touches a version or a card',
    options:     [
      { name: 'all', description: 'Every extractable document in the corpus' },
      { name: 'no-render', description: 'Skip the page rendering, leaving any existing pages alone' },
    ],
    subcommands: [{ name: 'fill', description: 'Store an authored reading of an image, from a JSON object on stdin' }],
  },
  {
    name:        'render',
    description: 'Render a document\'s pages to PNG',
    options:     [{ name: 'page', description: 'Render one page, counting from 1', takesValue: true }],
  },
  {
    name:        'diff',
    description: 'Slide/page-aware diff against the previous extraction',
    options:     [JSON_OPTION],
  },
  {
    name:        'lint',
    description: 'Check every card\'s anchors against its sources',
    options:     [JSON_OPTION],
  },
  { name: 'status', description: 'Key figures: corpus, working copy, documents, index, checkpoint' },
  { name: 'index', description: 'Rebuild the search index and INDEX.md' },
  {
    name:        'open',
    description: 'The local UI in the browser, holding the embedding model open',
    options:     [
      { name: 'port', description: 'Bind this port instead of an OS-assigned one', takesValue: true },
      { name: 'no-browser', description: 'Serve without opening a browser' },
    ],
  },
  {
    name:        'embed',
    description: 'The embedding model dense retrieval uses',
    subcommands: [
      {
        name:           'install',
        description:    'Download the pinned model file and verify its sha256 — the one network action',
        argumentValues: [{ label: 'embedding model', values: EMBEDDING_MODEL_IDS }],
      },
      { name: 'status', description: 'Tool path, models present, and whether a server is running' },
      { name: 'serve', description: 'Hold the model open until stopped, for searches to reuse — no page, no token' },
    ],
  },
  {
    name:        'copilot',
    description: 'Prompt packs for an external assistant',
    subcommands: [
      {
        name:        'brief',
        description: 'A prompt pack for one synthesis task',
        options:     [
          { name: 'search', description: 'Pick the documents by BM25 search; repeatable, the rankings are fused', takesValue: true },
          { name: 'category', description: 'Pick a whole category', takesValue: true },
          { name: 'docs', description: 'Pick documents by name, semicolon-separated', takesValue: true },
          { name: 'top', description: 'How many documents the search may contribute', takesValue: true },
          { name: 'per-prompt', description: 'Documents per prompt (default 7)', takesValue: true },
          { name: 'name', description: 'Slug for the pack directory', takesValue: true },
          { name: 'no-sources', description: 'Do not copy the documents themselves into the pack' },
          JSON_OPTION,
        ],
      },
      {
        name:        'map',
        description: 'The whole corpus as a map that fits in one prompt',
        options:     [
          { name: 'category', description: 'Restrict to one category', takesValue: true },
          JSON_OPTION,
        ],
      },
    ],
  },
  {
    name:        'completion',
    description: 'Shell completion for vkb',
    subcommands: [
      { name: 'zsh', description: 'Print the zsh completion script' },
      { name: 'bash', description: 'Print the bash completion script' },
      {
        name:           'install',
        description:    'Write the script and source it from your shell rc file',
        argumentValues: [{ label: 'shell', values: ['zsh', 'bash'] }],
      },
    ],
  },
];

export const SUPPORTED_COMPLETION_SHELLS = ['zsh', 'bash'] as const;
export type CompletionShell = (typeof SUPPORTED_COMPLETION_SHELLS)[number];

export function isSupportedCompletionShell(shell: string): shell is CompletionShell {
  return (SUPPORTED_COMPLETION_SHELLS as readonly string[]).includes(shell);
}

/**
 * Every option in the spec that consumes the next word — the full set, because the scanner must skip
 * `Finance` in `vkb search --category Finance …` before it knows the command.
 */
function optionNamesTakingAValue(): string[] {
  const names = new Set<string>();
  const walk = (commands: readonly CompletionCommand[]): void => {
    for (const command of commands) {
      for (const option of command.options ?? []) if (option.takesValue) names.add(`--${option.name}`);
      if (command.subcommands) walk(command.subcommands);
    }
  };
  walk(COMPLETION_SPEC);
  return [...names].sort();
}

/** Every top-level command name. */
export function topLevelCommandNames(): string[] {
  return COMPLETION_SPEC.map((command) => command.name);
}

/**
 * Dispatched commands deliberately absent from the spec, help and completion. Listed so the drift
 * test still fails for a forgotten command; developer commands only.
 */
export const HIDDEN_COMMAND_NAMES: readonly string[] = ['fixture'];

/** A single-quoted zsh word, with `:` escaped because it separates a `_describe` candidate from its description. */
function zshCandidate(candidate: string, description: string): string {
  const escaped = `${candidate}:${description.replace(/:/g, '\\:')}`;
  return `'${escaped.replace(/'/g, '\'\\\'\'')}'`;
}

function zshCandidateList(indent: string, pairs: [string, string][]): string {
  return pairs.map((pair) => `${indent}${zshCandidate(pair[0], pair[1])}`).join('\n');
}

function zshLeafBody(command: CompletionCommand, indent: string): string {
  const lines: string[] = [];
  const options = command.options ?? [];
  const freeValueOptions = options.filter((option) => option.takesValue && !option.values);
  const closedValueOptions = options.filter((option) => option.takesValue && option.values);

  if (freeValueOptions.length || closedValueOptions.length) {
    lines.push(`${indent}case $previous_word in`);
    // A free value is the caller's own text; offering the option list there would complete `--top` with `--json`.
    if (freeValueOptions.length) {
      lines.push(`${indent}  ${freeValueOptions.map((option) => `--${option.name}`).join('|')}) return ;;`);
    }
    for (const option of closedValueOptions) {
      lines.push(`${indent}  --${option.name})`);
      lines.push(`${indent}    candidates=( ${option.values!.map((value) => `'${value}'`).join(' ')} )`);
      lines.push(`${indent}    _describe -t values '${option.name} value' candidates`);
      lines.push(`${indent}    return ;;`);
    }
    lines.push(`${indent}esac`);
  }

  for (const [argumentIndex, argument] of (command.argumentValues ?? []).entries()) {
    lines.push(`${indent}if (( positional_count == ${commandDepth(command) + argumentIndex} )); then`);
    lines.push(`${indent}  candidates=( ${argument.values.map((value) => `'${value}'`).join(' ')} )`);
    lines.push(`${indent}  _describe -t values '${argument.label}' candidates`);
    lines.push(`${indent}  return`);
    lines.push(`${indent}fi`);
  }

  if (options.length) {
    lines.push(`${indent}candidates=(`);
    lines.push(zshCandidateList(`${indent}  `, options.map((option): [string, string] => [`--${option.name}`, option.description])));
    lines.push(`${indent})`);
    lines.push(`${indent}_describe -t options 'option' candidates`);
  }
  lines.push(`${indent}return`);
  return lines.join('\n');
}

/** How many positional words this command occupies (`source add` → 2). */
const COMMAND_DEPTHS = new WeakMap<CompletionCommand, number>();

function commandDepth(command: CompletionCommand): number {
  return COMMAND_DEPTHS.get(command) ?? 1;
}

function recordCommandDepths(commands: readonly CompletionCommand[], depth: number): void {
  for (const command of commands) {
    COMMAND_DEPTHS.set(command, depth);
    if (command.subcommands) recordCommandDepths(command.subcommands, depth + 1);
  }
}
recordCommandDepths(COMPLETION_SPEC, 1);

function zshCommandBranch(command: CompletionCommand, indent: string): string {
  const lines: string[] = [`${indent}${command.name})`];
  if (command.subcommands) {
    lines.push(`${indent}  if (( positional_count == ${commandDepth(command)} )); then`);
    lines.push(`${indent}    candidates=(`);
    lines.push(zshCandidateList(`${indent}      `, command.subcommands.map((sub): [string, string] => [sub.name, sub.description])));
    lines.push(`${indent}    )`);
    lines.push(`${indent}    _describe -t subcommands '${command.name} subcommand' candidates`);
    lines.push(`${indent}    return`);
    lines.push(`${indent}  fi`);
    lines.push(`${indent}  case $subcommand_word in`);
    for (const subcommand of command.subcommands) {
      lines.push(`${indent}    ${subcommand.name})`);
      lines.push(zshLeafBody(subcommand, `${indent}      `));
      lines.push(`${indent}      ;;`);
    }
    lines.push(`${indent}  esac`);
    lines.push(`${indent}  ;;`);
    return lines.join('\n');
  }
  lines.push(zshLeafBody(command, `${indent}  `));
  lines.push(`${indent}  ;;`);
  return lines.join('\n');
}

export function zshCompletionScript(): string {
  const optionsWithValues = optionNamesTakingAValue().map((option) => `'${option}'`).join(' ');
  return `#compdef vkb
# vkb completion for zsh — generated by \`vkb completion zsh\`. Do not edit; regenerate instead.
#
# Source it from ~/.zshrc:
#     source ~/.vkb/completions/vkb.zsh
#
# Static by design: it never runs vkb, so a tab press costs nothing and works outside a working
# directory. Commands, subcommands, options and closed-set option values are completed; document
# paths and categories are corpus state and are not.

(( $+functions[compdef] )) || { autoload -Uz compinit && compinit }

_vkb() {
  local -a options_with_values=( ${optionsWithValues} )
  local -a positional_words=()
  local -a candidates=()
  local word previous_word=""
  local -i word_index=2

  # Walk the line the way vkb's own positional scanner does: options are skipped, and so is the
  # value of an option that takes one — or \`vkb search --category Finance <TAB>\` would complete as
  # though "Finance" were the command.
  while (( word_index < CURRENT )); do
    word=\${words[word_index]}
    if [[ $word == -* ]]; then
      (( \${options_with_values[(I)$word]} )) && (( word_index++ ))
    else
      positional_words+=( $word )
    fi
    (( word_index++ ))
  done
  (( CURRENT > 1 )) && previous_word=\${words[CURRENT-1]}

  local command_word=\${positional_words[1]:-}
  local subcommand_word=\${positional_words[2]:-}
  local -i positional_count=\${#positional_words}

  if (( positional_count == 0 )); then
    candidates=(
${zshCandidateList('      ', COMPLETION_SPEC.map((command): [string, string] => [command.name, command.description]))}
    )
    _describe -t commands 'vkb command' candidates
    return
  fi

  case $command_word in
${COMPLETION_SPEC.map((command) => zshCommandBranch(command, '    ')).join('\n')}
  esac
}

compdef _vkb vkb
`;
}

function bashLeafBody(command: CompletionCommand, indent: string): string {
  const lines: string[] = [];
  const options = command.options ?? [];
  const freeValueOptions = options.filter((option) => option.takesValue && !option.values);
  const closedValueOptions = options.filter((option) => option.takesValue && option.values);

  if (freeValueOptions.length || closedValueOptions.length) {
    lines.push(`${indent}case "$previous_word" in`);
    if (freeValueOptions.length) {
      lines.push(`${indent}  ${freeValueOptions.map((option) => `--${option.name}`).join('|')}) return ;;`);
    }
    for (const option of closedValueOptions) {
      lines.push(`${indent}  --${option.name}) candidates="${option.values!.join(' ')}" ;;`);
    }
    lines.push(`${indent}  *) candidates="${options.map((option) => `--${option.name}`).join(' ')}" ;;`);
    lines.push(`${indent}esac`);
  } else if (options.length) {
    lines.push(`${indent}candidates="${options.map((option) => `--${option.name}`).join(' ')}"`);
  }

  for (const [argumentIndex, argument] of (command.argumentValues ?? []).entries()) {
    lines.push(`${indent}if (( positional_count == ${commandDepth(command) + argumentIndex} )); then`);
    lines.push(`${indent}  candidates="${argument.values.join(' ')}"`);
    lines.push(`${indent}fi`);
  }
  return lines.length ? lines.join('\n') : `${indent}:`;
}

function bashCommandBranch(command: CompletionCommand, indent: string): string {
  const lines: string[] = [`${indent}${command.name})`];
  if (command.subcommands) {
    lines.push(`${indent}  if (( positional_count == ${commandDepth(command)} )); then`);
    lines.push(`${indent}    candidates="${command.subcommands.map((sub) => sub.name).join(' ')}"`);
    lines.push(`${indent}  else`);
    lines.push(`${indent}    case "$subcommand_word" in`);
    for (const subcommand of command.subcommands) {
      lines.push(`${indent}      ${subcommand.name})`);
      lines.push(bashLeafBody(subcommand, `${indent}        `));
      lines.push(`${indent}        ;;`);
    }
    lines.push(`${indent}    esac`);
    lines.push(`${indent}  fi`);
    lines.push(`${indent}  ;;`);
    return lines.join('\n');
  }
  lines.push(bashLeafBody(command, `${indent}  `));
  lines.push(`${indent}  ;;`);
  return lines.join('\n');
}

export function bashCompletionScript(): string {
  return `# vkb completion for bash — generated by \`vkb completion bash\`. Do not edit; regenerate instead.
#
# Source it from ~/.bashrc:
#     source ~/.vkb/completions/vkb.bash
#
# Static by design: it never runs vkb, so a tab press costs nothing and works outside a working
# directory. Commands, subcommands, options and closed-set option values are completed; document
# paths and categories are corpus state and are not.

_vkb_complete() {
  local options_with_values=" ${optionNamesTakingAValue().join(' ')} "
  local current_word="\${COMP_WORDS[COMP_CWORD]}"
  local previous_word=""
  local candidates=""
  local -a positional_words=()
  local word
  local word_index=1

  (( COMP_CWORD > 0 )) && previous_word="\${COMP_WORDS[COMP_CWORD-1]}"

  # The same left-to-right walk as the zsh script: skip options, and skip the value of an option
  # that takes one, so the command is identified by its position among the real arguments.
  while (( word_index < COMP_CWORD )); do
    word="\${COMP_WORDS[word_index]}"
    if [[ $word == -* ]]; then
      [[ $options_with_values == *" $word "* ]] && (( word_index++ ))
    else
      positional_words+=( "$word" )
    fi
    (( word_index++ ))
  done

  local command_word="\${positional_words[0]:-}"
  local subcommand_word="\${positional_words[1]:-}"
  local positional_count=\${#positional_words[@]}

  if (( positional_count == 0 )); then
    candidates="${topLevelCommandNames().join(' ')}"
  else
    case "$command_word" in
${COMPLETION_SPEC.map((command) => bashCommandBranch(command, '      ')).join('\n')}
    esac
  fi

  COMPREPLY=( $(compgen -W "$candidates" -- "$current_word") )
}

complete -F _vkb_complete vkb
`;
}

export function completionScriptFor(shell: CompletionShell): string {
  return shell === 'zsh' ? zshCompletionScript() : bashCompletionScript();
}

/** Where the generated scripts live: beside the per-project config, never inside a corpus. */
export function completionDirectory(): string {
  return join(homedir(), '.vkb', 'completions');
}

export function completionScriptPath(shell: CompletionShell): string {
  return join(completionDirectory(), `vkb.${shell}`);
}

function shellRunCommandsPath(shell: CompletionShell): string {
  return join(homedir(), shell === 'zsh' ? '.zshrc' : '.bashrc');
}

export function detectShell(): CompletionShell | null {
  const shellPath = CONFIG.loginShell;
  if (!shellPath) return null;
  const shellName = shellPath.split(/[\\/]/).pop() ?? '';
  return isSupportedCompletionShell(shellName) ? shellName : null;
}

/** Write or refresh the generated script. Touches nothing outside ~/.vkb/completions/. */
export function writeCompletionScript(shell: CompletionShell): string[] {
  const scriptPath = completionScriptPath(shell);
  const script = completionScriptFor(shell);
  const scriptExists = existsSync(scriptPath);
  if (scriptExists && readFileSync(scriptPath, 'utf8') === script) return [];
  mkdirSync(completionDirectory(), { recursive: true });
  writeFileSync(scriptPath, script);
  return [`${scriptExists ? 'refreshed' : 'wrote'} ${scriptPath}`];
}

/** Make the rc file source the script. Sourced rather than put on fpath, which would land after compinit has run. */
export function linkCompletionFromRunCommands(shell: CompletionShell): string[] {
  const scriptPath = completionScriptPath(shell);
  const runCommandsPath = shellRunCommandsPath(shell);
  const existingContent = existsSync(runCommandsPath) ? readFileSync(runCommandsPath, 'utf8') : '';
  // Match on the script path, so a hand-edited variant of the line still counts as installed.
  if (existingContent.includes(scriptPath)) return [];
  const separator = existingContent.length && !existingContent.endsWith('\n') ? '\n' : '';
  writeFileSync(
    runCommandsPath,
    `${existingContent}${separator}\n# vkb shell completion\n[ -f "${scriptPath}" ] && source "${scriptPath}"\n`,
  );
  return [`${runCommandsPath}: sources the vkb completion (open a new terminal to pick it up)`];
}

/** What `vkb completion install` does. Idempotent; returns one line per change. */
export function installShellCompletion(shell: CompletionShell): string[] {
  return [...writeCompletionScript(shell), ...linkCompletionFromRunCommands(shell)];
}

/** Refresh already-installed scripts for `vkb update`; never installs into a shell that did not ask. */
export function refreshInstalledCompletionScripts(): string[] {
  const applied: string[] = [];
  for (const shell of SUPPORTED_COMPLETION_SHELLS) {
    if (!existsSync(completionScriptPath(shell))) continue;
    for (const change of writeCompletionScript(shell)) applied.push(`shell completion ${change}`);
  }
  return applied;
}
