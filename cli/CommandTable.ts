// Each entry is a lazy loader, so `vkb --help` does not evaluate every command's import tree.
import type { ArgumentParser } from './arguments/ArgumentParser';

export type CommandHandler = (commandArguments: ArgumentParser) => Promise<void>;

/** How a command is reached: import its module, return its handler. Runs nothing. */
export type CommandLoader = () => Promise<CommandHandler>;

export const COMMAND_TABLE = {
  init:       async () => (await import('../lib/tooling/Init')).runInit,
  update:     async () => (await import('../lib/tooling/Update')).runUpdate,
  config:     async () => (await import('./config/ConfigCommand')).configCommand,
  source:     async () => (await import('./source/SourceCommand')).sourceCommand,
  completion: async () => (await import('./config/ConfigCommand')).completionCommand,
  // Developer-only: kept out of the help and the completion script.
  fixture:    async () => {
    const { runFixtureCommand } = await import('../lib/tooling/Fixture');
    // The raw arguments: this command parses its own flags, which stay out of the shared parser.
    return (commandArguments: ArgumentParser) => runFixtureCommand(commandArguments.rawArguments);
  },
  sync:     async () => (await import('./sync/SyncCommand')).syncCommand,
  new:      async () => (await import('./worklist/NewCommand')).newCommand,
  batch:    async () => (await import('./batch/BatchCommand')).batchCommand,
  search:   async () => (await import('./search/SearchCommand')).searchCommand,
  context:  async () => (await import('./search/SearchCommand')).contextCommand,
  coverage: async () => (await import('./coverage/CoverageCommand')).coverageCommand,
  doc:      async () => (await import('./document/DocumentCommand')).docCommand,
  card:     async () => (await import('./card/CardCommand')).cardCommand,
  picture:  async () => (await import('./picture/PictureCommand')).pictureCommand,
  copilot:  async () => (await import('./copilot/CopilotCommand')).copilotCommand,
  extract:  async () => (await import('./document/DocumentCommand')).extractCommand,
  render:   async () => (await import('./document/DocumentCommand')).renderCommand,
  diff:     async () => (await import('./document/DocumentCommand')).diffCommand,
  glossary: async () => (await import('./glossary/GlossaryCommand')).glossaryCommand,
  lint:     async () => (await import('./lint/LintCommand')).lintCommand,
  status:   async () => (await import('./status/StatusCommand')).statusCommand,
  index:    async () => (await import('./artifacts/IndexCommand')).indexCommand,
  open:     async () => (await import('./open/OpenCommand')).openCommand,
  acronym:  async () => (await import('./glossary/GlossaryCommand')).acronymCommand,
  embed:    async () => (await import('./embed/EmbedCommand')).embedCommand,
} as const satisfies Record<string, CommandLoader>;

export const COMMAND_NAMES = Object.keys(COMMAND_TABLE) as readonly (keyof typeof COMMAND_TABLE)[];

/**
 * The loader for a command word, or `undefined`. `Object.hasOwn` because an object literal inherits
 * `Object.prototype`: `vkb constructor` would otherwise find `Object` and exit 0 having done nothing.
 */
export function commandLoaderFor(command: string): CommandLoader | undefined {
  if (!Object.hasOwn(COMMAND_TABLE, command)) return undefined;
  return COMMAND_TABLE[command as keyof typeof COMMAND_TABLE];
}
