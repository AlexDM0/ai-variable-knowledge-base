import { readFileSync }                       from 'fs';
import { join, relative }                     from 'path';
import { describe, expect, test }             from 'bun:test';
import { CONFIG }                             from './Config';
import { LIB_ROOT, TOOL_ROOT }                from './platform/ToolRoot';
import { stripJavaScriptLiteralsAndComments } from './tooling/dev/JavaScriptLiteralStripper';
import { typeScriptSourceFilesUnder }         from './tooling/dev/TypeScriptSourceFiles';

// Matches the object rather than an access form, so destructuring (`const { X } = process.env`) is caught too.
const ENVIRONMENT_READ = /\b(?:process|Bun)\s*\.\s*env\b/;

// Spreading the environment into a child process's arranges an environment rather than reading config.
const ENVIRONMENT_SPREAD = /\.\.\.\s*(?:process|Bun)\s*\.\s*env\b/;

const NOT_OUR_SOURCE = new Set(['node_modules', '.git', '.venv', '.claude', 'templates']);

const TEST_FILE = /\.spec\.tsx?$/;

describe('the environment is read in exactly one place', () => {
  test('no production module outside lib/Config.ts reads process.env', () => {
    const productionFiles = typeScriptSourceFilesUnder(TOOL_ROOT, { excludedEntryNames: NOT_OUR_SOURCE }).filter(
      (filePath) => !TEST_FILE.test(filePath) && filePath !== join(LIB_ROOT, 'Config.ts'),
    );
    const offenders = productionFiles.filter((filePath) => {
      // Comments and string literals are stripped first, so prose mentioning `process.env` is not a read.
      const source = stripJavaScriptLiteralsAndComments(readFileSync(filePath, 'utf8'));
      // A line that only spreads the environment onward builds a child's environment.
      return source.split('\n').some((line) => ENVIRONMENT_READ.test(line) && !ENVIRONMENT_SPREAD.test(line));
    });
    expect(
      offenders.map((filePath) => relative(TOOL_ROOT, filePath)),
      'Every environment variable vkb honours belongs in lib/Config.ts, so that one file lists what a machine can change about a run.',
    ).toEqual([]);
  });

  test('lib/Config.ts names every variable the tool actually honours', () => {
    const declared = Object.keys(CONFIG).sort();
    expect(declared).toEqual([
      'embeddingToolRequired',
      'loginShell',
      'officeXmlScriptOverride',
      'privateHomeDirectory',
      'testSkipRendering',
      'toolRootOverride',
      'workRootOverride',
    ]);
  });
});

describe('CONFIG reads the environment lazily', () => {
  test('a value assigned after this module was imported is still seen', () => {
    const previous = process.env['VKB_OFFICE_XML_SCRIPT'];
    try {
      process.env['VKB_OFFICE_XML_SCRIPT'] = '/tmp/example-office-xml.py';
      expect(CONFIG.officeXmlScriptOverride).toBe('/tmp/example-office-xml.py');
      process.env['VKB_OFFICE_XML_SCRIPT'] = '/tmp/example-other.py';
      expect(CONFIG.officeXmlScriptOverride).toBe('/tmp/example-other.py');
    } finally {
      if (previous === undefined) delete process.env['VKB_OFFICE_XML_SCRIPT'];
      else process.env['VKB_OFFICE_XML_SCRIPT'] = previous;
    }
  });

  test('an unset variable reads as undefined, not as an empty string', () => {
    const previous = process.env['VKB_OFFICE_XML_SCRIPT'];
    try {
      delete process.env['VKB_OFFICE_XML_SCRIPT'];
      expect(CONFIG.officeXmlScriptOverride).toBeUndefined();
    } finally {
      if (previous !== undefined) process.env['VKB_OFFICE_XML_SCRIPT'] = previous;
    }
  });
});

// A stripper regression would blank a file's tail and let the census above pass with an unseen read.
describe('stripJavaScriptLiteralsAndComments', () => {
  test('leaves code and removes data', () => {
    expect(stripJavaScriptLiteralsAndComments('const a = "process.env"; const b = process.env;')).toContain('process.env;');
    expect(stripJavaScriptLiteralsAndComments('const a = "process.env";').includes('process.env')).toBe(false);
    expect(stripJavaScriptLiteralsAndComments('// process.env\nconst a = 1;').includes('process.env')).toBe(false);
    expect(stripJavaScriptLiteralsAndComments('const a = `x ${process.env.HOME} y`;')).toContain('process.env.HOME');
    expect(stripJavaScriptLiteralsAndComments('const a = `x ${\'process.env\'} y`;').includes('process.env')).toBe(false);
    expect(stripJavaScriptLiteralsAndComments('if (/["\']/.test(s)) process.exit(1);')).toContain('process.exit');
  });
});
