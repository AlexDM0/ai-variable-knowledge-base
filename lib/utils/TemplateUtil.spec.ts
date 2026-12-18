import { describe, expect, test } from 'bun:test';
import { TemplateUtil }           from './TemplateUtil';

const { substituteTemplate } = TemplateUtil;

describe('TemplateUtil.substituteTemplate', () => {
  test('replaces a known variable', () => {
    expect(substituteTemplate('Hello {{NAME}}.', { NAME: 'Alex Example' })).toBe('Hello Alex Example.');
  });

  test('replaces every occurrence of the same variable', () => {
    expect(substituteTemplate('{{A}}-{{A}}-{{A}}', { A: 'x' })).toBe('x-x-x');
  });

  test('replaces several different variables in one pass', () => {
    expect(substituteTemplate('{{CORPUS}} / {{OWNER}}', { CORPUS: 'Example Agency', OWNER: 'Alex Example' })).toBe(
      'Example Agency / Alex Example',
    );
  });

  test('leaves an unknown variable standing verbatim', () => {
    expect(substituteTemplate('Do {{TASK}} now.', {})).toBe('Do {{TASK}} now.');
  });

  test('leaves an unknown variable standing even when other variables resolve', () => {
    expect(substituteTemplate('{{KNOWN}} then {{UNKNOWN}}', { KNOWN: 'first' })).toBe('first then {{UNKNOWN}}');
  });

  test('substitutes an explicitly empty value rather than leaving the placeholder', () => {
    expect(substituteTemplate('a{{GAP}}b', { GAP: '' })).toBe('ab');
  });

  test('only \\w+ is a variable, so other doubled braces pass through untouched', () => {
    expect(substituteTemplate('{{ SPACED }} {{a-b}} {{}} {{a.b}}', { 'a-b': 'no', '': 'no', 'a.b': 'no' })).toBe(
      '{{ SPACED }} {{a-b}} {{}} {{a.b}}',
    );
  });

  test('digits and underscores are part of a variable name', () => {
    expect(substituteTemplate('{{KB_DIR_2}}', { KB_DIR_2: '02 - Knowledgebase' })).toBe('02 - Knowledgebase');
  });

  test('a single brace pair is not a placeholder', () => {
    expect(substituteTemplate('{NAME}', { NAME: 'replaced' })).toBe('{NAME}');
  });

  test('a replacement value containing braces is not re-scanned', () => {
    expect(substituteTemplate('{{OUTER}}', { OUTER: '{{INNER}}', INNER: 'must not appear' })).toBe('{{INNER}}');
  });

  // `$&`, `$1` and friends are replacement-string directives; the callback form must emit them as text.
  test('a replacement value containing a dollar pattern is inserted literally', () => {
    expect(substituteTemplate('{{V}}', { V: 'costs $5 and $& and $1' })).toBe('costs $5 and $& and $1');
  });

  test('a template with no placeholders is returned unchanged', () => {
    expect(substituteTemplate('plain text', { NAME: 'unused' })).toBe('plain text');
  });

  describe('a name inherited from Object.prototype is not a supplied variable', () => {
    for (const inheritedName of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']) {
      test(`{{${inheritedName}}} stands verbatim`, () => {
        expect(substituteTemplate(`a {{${inheritedName}}} b`, {})).toBe(`a {{${inheritedName}}} b`);
      });
    }

    test('{{__proto__}} stands verbatim', () => {
      expect(substituteTemplate('{{__proto__}}', {})).toBe('{{__proto__}}');
    });

    test('the whole set stands together in one template', () => {
      const template = '{{constructor}} {{toString}} {{valueOf}} {{hasOwnProperty}} {{__proto__}}';
      expect(substituteTemplate(template, {})).toBe(template);
    });

    test('an explicitly supplied inherited name is substituted', () => {
      expect(substituteTemplate('{{constructor}}', { constructor: 'Example Agency' })).toBe('Example Agency');
    });

    test('an explicitly supplied inherited name may be empty', () => {
      expect(substituteTemplate('a{{toString}}b', { toString: '' })).toBe('ab');
    });

    test('a null-prototype variables object behaves the same', () => {
      const variables: Record<string, string> = Object.create(null);
      variables['NAME'] = 'Alex Example';
      expect(substituteTemplate('{{NAME}} {{constructor}}', variables)).toBe('Alex Example {{constructor}}');
    });
  });

  test('an empty template stays empty', () => {
    expect(substituteTemplate('', { NAME: 'unused' })).toBe('');
  });

  test('placeholders spanning lines in a multi-line template all resolve', () => {
    expect(substituteTemplate('# {{TITLE}}\n\n{{BODY}}\n', { TITLE: 'Example Agency', BODY: 'text' })).toBe(
      '# Example Agency\n\ntext\n',
    );
  });

  test('does not mutate the variables it is given', () => {
    const variables = { NAME: 'Alex Example' };
    substituteTemplate('{{NAME}} {{OTHER}}', variables);
    expect(variables).toEqual({ NAME: 'Alex Example' });
  });
});
