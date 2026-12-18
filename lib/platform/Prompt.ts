import { createInterface, type Interface } from 'readline/promises';

export interface Asker {
  ask(question: string, defaultValue?: string): Promise<string>;
  close(): void;
}

/**
 * Asks questions on an interactive terminal or from piped answers (Bun's readline does not reliably
 * serve several lines from a non-TTY stdin, so piped input is read at once).
 *
 * On a TTY, `close()` releases the terminal and the next `ask` reopens it, so one asker can be used
 * around a child process that prompts on the same terminal.
 */
export async function makeAsker(): Promise<Asker> {
  const render = (question: string, defaultValue: string) => `  ${question}${defaultValue ? ` [${defaultValue}]` : ''}: `;
  if (process.stdin.isTTY) {
    let readline: Interface | null = null;
    const openReadline = (): Interface => (readline ??= createInterface({ input: process.stdin, output: process.stdout }));
    return {
      ask:   async (question, defaultValue = '') => (await openReadline().question(render(question, defaultValue))).trim() || defaultValue,
      close: () => {
        readline?.close();
        readline = null;
      },
    };
  }
  const pipedLines = (await Bun.stdin.text()).split(/\r?\n/);
  let lineIndex = 0;
  return {
    ask: async (question, defaultValue = '') => {
      const answer = (pipedLines[lineIndex++] ?? '').trim() || defaultValue;
      process.stdout.write(render(question, defaultValue) + answer + '\n');
      return answer;
    },
    close: () => {},
  };
}
