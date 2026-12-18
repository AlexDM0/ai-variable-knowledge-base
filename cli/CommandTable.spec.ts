import { describe, expect, test }       from 'bun:test';
import { runVkb }                       from '../lib/tooling/dev/CliProcess';
import { COMMAND_NAMES, COMMAND_TABLE } from './CommandTable';

describe('the command table', () => {
  test('every command in the table resolves to a handler', async () => {
    for (const [name, loadCommand] of Object.entries(COMMAND_TABLE)) {
      expect(typeof (await loadCommand()), `\`vkb ${name}\` failed to load its handler`).toBe('function');
    }
    expect(COMMAND_NAMES.length).toBeGreaterThan(0);
  });

  test('every declared command is its own property, not one it inherited', () => {
    for (const name of COMMAND_NAMES) expect(Object.hasOwn(COMMAND_TABLE, name)).toBe(true);
  });
});

describe('a word that is not a command', () => {
  // Inherited, never declared; `constructor` and `toString` are callable, so an unguarded lookup succeeds.
  const INHERITED_PROPERTY_NAMES = [
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    '__proto__',
    'propertyIsEnumerable',
    'toLocaleString',
  ];

  test('is refused the same way whether it is a plain word or an inherited property', async () => {
    const plain = await runVkb(['nosuchthing']);
    expect(plain.exitCode, 'a plain unknown command must exit non-zero').toBe(1);
    expect(plain.standardError).toContain('Unknown command: "nosuchthing".');

    for (const name of INHERITED_PROPERTY_NAMES) {
      const result = await runVkb([name]);
      expect(result.exitCode, `\`vkb ${name}\` must be refused, not run`).toBe(1);
      expect(result.standardError, `\`vkb ${name}\` must say it is unknown`).toContain(`Unknown command: "${name}".`);
      expect(result.standardError, `\`vkb ${name}\` must not crash`).not.toContain('TypeError');
      expect(result.standardOutput, `\`vkb ${name}\` must still print the help`).toContain('vkb — variable knowledge base');
    }
  });

  test('no inherited property is also a real command, so the cases above test what they claim', () => {
    // Guards the guard: a command named after one of these would fail the loop above for the wrong reason.
    expect(COMMAND_NAMES.filter((name) => INHERITED_PROPERTY_NAMES.includes(name))).toEqual([]);
  });
});

describe('vkb with no command', () => {
  test('prints the help on stdout and exits 0', async () => {
    const result = await runVkb([]);
    expect(result.exitCode).toBe(0);
    expect(result.standardOutput).toContain('vkb — variable knowledge base');
    expect(result.standardError).toBe('');
  });
});
