import { CONTEXT_SEARCH_DEFAULTS }     from '../lib/content/extraction/Context';
import { DEFAULT_SEARCH_RESULT_LIMIT } from '../lib/knowledge/search/Bm25';
import { CORPUS_CONFIG }               from '../lib/platform/Paths';
import { commandLoaderFor }            from './CommandTable';
import { helpText }                    from './HelpText';
import { createArgumentParser }        from './arguments/ArgumentParser';

function printHelp(): void {
  console.log(helpText({
    documentsDirectory:            CORPUS_CONFIG.docs_dir,
    searchResultLimit:             DEFAULT_SEARCH_RESULT_LIMIT,
    contextWindowCharacters:       CONTEXT_SEARCH_DEFAULTS.windowCharacters,
    contextMaximumHits:            CONTEXT_SEARCH_DEFAULTS.maximumHits,
    contextMaximumHitsPerDocument: CONTEXT_SEARCH_DEFAULTS.maximumHitsPerDocument,
  }));
}

/** Run one command line: everything after `vkb`. Importing this module runs nothing. */
export async function runCommandLine(argv: readonly string[]): Promise<void> {
  const [command, ...remainingArgs] = argv;

  const parsedArguments = createArgumentParser(remainingArgs);

  const loadCommand = command === undefined ? undefined : commandLoaderFor(command);
  if (!loadCommand) {
    // On stderr with exit 1, so a mistyped command in a script fails instead of passing silently.
    if (command) console.error(`Unknown command: "${command}".\n`);
    printHelp();
    if (command) process.exit(1);
    return;
  }
  const runCommand = await loadCommand();
  await runCommand(parsedArguments);
}
