/**
 * A copy of a JavaScript or TypeScript source with comments, string, template and regular-expression
 * literals blanked, so a guard sees only code positions. A `/` starts a regular expression unless the
 * previous token could end an expression; keywords that may precede one are listed because minified
 * code writes `return/…/`.
 */
export function stripJavaScriptLiteralsAndComments(source: string): string {
  const keywordsThatCanPrecedeARegularExpression = new Set([
    'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await',
  ]);
  const codeCharacters: string[] = [];
  // Per open template literal, how deep into `${ … }` we are, so an object's `}` inside a substitution does not end the template.
  const templateSubstitutionBraceDepths: number[] = [];
  let position = 0;

  const previousMeaningfulTokenCanEndAnExpression = (): boolean => {
    let index = codeCharacters.length - 1;
    while (index >= 0 && /\s/.test(codeCharacters[index]!)) index -= 1;
    if (index < 0) return false;
    const character = codeCharacters[index]!;
    if (')]'.includes(character)) return true;
    if (!/[A-Za-z0-9_$]/.test(character)) return false;
    let wordEnd = index + 1;
    while (index >= 0 && /[A-Za-z0-9_$]/.test(codeCharacters[index]!)) index -= 1;
    return !keywordsThatCanPrecedeARegularExpression.has(codeCharacters.slice(index + 1, wordEnd).join(''));
  };

  const skipDelimitedRun = (closingPattern: RegExp, isBackslashEscaped: boolean, stopsAtNewline = false): void => {
    while (position < source.length) {
      const character = source[position]!;
      if (isBackslashEscaped && character === '\\') { position += 2; continue; }
      if (stopsAtNewline && character === '\n') return;
      if (closingPattern.test(character)) { position += 1; return; }
      position += 1;
    }
  };

  while (position < source.length) {
    const character = source[position]!;
    const nextCharacter = source[position + 1];
    // Template text is data, checked first so a quote or `/` inside it starts nothing.
    if (templateSubstitutionBraceDepths.at(-1) === -1) {
      if (character === '\\') { position += 2; continue; }
      if (character === '`') { templateSubstitutionBraceDepths.pop(); position += 1; continue; }
      if (character === '$' && nextCharacter === '{') { templateSubstitutionBraceDepths[templateSubstitutionBraceDepths.length - 1] = 0; position += 2; continue; }
      position += 1;
      continue;
    }
    if (character === '/' && nextCharacter === '/') { position += 2; skipDelimitedRun(/\n/, false, false); continue; }
    if (character === '/' && nextCharacter === '*') {
      position += 2;
      while (position < source.length && !(source[position] === '*' && source[position + 1] === '/')) position += 1;
      position += 2;
      continue;
    }
    if (character === '\'' || character === '"') { position += 1; skipDelimitedRun(new RegExp(`[${character}]`), true, true); continue; }
    if (character === '`') { templateSubstitutionBraceDepths.push(-1); position += 1; continue; }
    if (character === '/' && !previousMeaningfulTokenCanEndAnExpression()) {
      position += 1;
      let insideCharacterClass = false;
      while (position < source.length) {
        const regularExpressionCharacter = source[position]!;
        if (regularExpressionCharacter === '\\') { position += 2; continue; }
        if (regularExpressionCharacter === '[') insideCharacterClass = true;
        else if (regularExpressionCharacter === ']') insideCharacterClass = false;
        else if (regularExpressionCharacter === '/' && !insideCharacterClass) { position += 1; break; }
        else if (regularExpressionCharacter === '\n') break;
        position += 1;
      }
      continue;
    }
    if (templateSubstitutionBraceDepths.length > 0) {
      const depth = templateSubstitutionBraceDepths.at(-1)!;
      if (character === '{') templateSubstitutionBraceDepths[templateSubstitutionBraceDepths.length - 1] = depth + 1;
      else if (character === '}') templateSubstitutionBraceDepths[templateSubstitutionBraceDepths.length - 1] = depth === 0 ? -1 : depth - 1;
    }
    codeCharacters.push(character);
    position += 1;
  }
  return codeCharacters.join('');
}
