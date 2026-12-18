/**
 * The theme's contract for everything under `lib/ui/web/`: only `Theme.css` writes a colour literal;
 * every dark value has a light twin; all three theme blocks map the same live names; nothing outside
 * `Theme.css` reads a palette value directly; every `var(--name)` read is declared; and every text
 * colour meets WCAG AA on every ground, composited layers included. Every file in the folder must be
 * in a class this suite reads or one it names as out of scope.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative }                      from 'path';
import { describe, expect, test }              from 'bun:test';
import { LIB_ROOT }                            from '../platform/ToolRoot';

const WEB_DIRECTORY = join(LIB_ROOT, 'ui', 'web');
const THEME_STYLESHEET = 'Theme.css';

/** Declarations, and in markup a `style` attribute. */
const STYLESHEET_EXTENSIONS = ['.css', '.html', '.htm', '.svg'];
/** String literals, inline `style` objects and JSX colour attributes. */
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.mts'];
const DATA_EXTENSIONS = ['.json'];
/** Their bytes are not text a colour could be written in. Named, never assumed. */
const UNREADABLE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.map'];

/** CSS Color Level 4, lower case. `transparent` and `currentcolor` follow the theme, so they are absent. */
const NAMED_COLOURS = new Set([
  'aliceblue',
  'antiquewhite',
  'aqua',
  'aquamarine',
  'azure',
  'beige',
  'bisque',
  'black',
  'blanchedalmond',
  'blue',
  'blueviolet',
  'brown',
  'burlywood',
  'cadetblue',
  'chartreuse',
  'chocolate',
  'coral',
  'cornflowerblue',
  'cornsilk',
  'crimson',
  'cyan',
  'darkblue',
  'darkcyan',
  'darkgoldenrod',
  'darkgray',
  'darkgreen',
  'darkgrey',
  'darkkhaki',
  'darkmagenta',
  'darkolivegreen',
  'darkorange',
  'darkorchid',
  'darkred',
  'darksalmon',
  'darkseagreen',
  'darkslateblue',
  'darkslategray',
  'darkslategrey',
  'darkturquoise',
  'darkviolet',
  'deeppink',
  'deepskyblue',
  'dimgray',
  'dimgrey',
  'dodgerblue',
  'firebrick',
  'floralwhite',
  'forestgreen',
  'fuchsia',
  'gainsboro',
  'ghostwhite',
  'gold',
  'goldenrod',
  'gray',
  'green',
  'greenyellow',
  'grey',
  'honeydew',
  'hotpink',
  'indianred',
  'indigo',
  'ivory',
  'khaki',
  'lavender',
  'lavenderblush',
  'lawngreen',
  'lemonchiffon',
  'lightblue',
  'lightcoral',
  'lightcyan',
  'lightgoldenrodyellow',
  'lightgray',
  'lightgreen',
  'lightgrey',
  'lightpink',
  'lightsalmon',
  'lightseagreen',
  'lightskyblue',
  'lightslategray',
  'lightslategrey',
  'lightsteelblue',
  'lightyellow',
  'lime',
  'limegreen',
  'linen',
  'magenta',
  'maroon',
  'mediumaquamarine',
  'mediumblue',
  'mediumorchid',
  'mediumpurple',
  'mediumseagreen',
  'mediumslateblue',
  'mediumspringgreen',
  'mediumturquoise',
  'mediumvioletred',
  'midnightblue',
  'mintcream',
  'mistyrose',
  'moccasin',
  'navajowhite',
  'navy',
  'oldlace',
  'olive',
  'olivedrab',
  'orange',
  'orangered',
  'orchid',
  'palegoldenrod',
  'palegreen',
  'paleturquoise',
  'palevioletred',
  'papayawhip',
  'peachpuff',
  'peru',
  'pink',
  'plum',
  'powderblue',
  'purple',
  'rebeccapurple',
  'red',
  'rosybrown',
  'royalblue',
  'saddlebrown',
  'salmon',
  'sandybrown',
  'seagreen',
  'seashell',
  'sienna',
  'silver',
  'skyblue',
  'slateblue',
  'slategray',
  'slategrey',
  'snow',
  'springgreen',
  'steelblue',
  'tan',
  'teal',
  'thistle',
  'tomato',
  'turquoise',
  'violet',
  'wheat',
  'white',
  'whitesmoke',
  'yellow',
  'yellowgreen',
]);

const HEX_COLOUR = /#[0-9a-fA-F]{3,8}\b/;
/** A literal first argument; `rgba(var(--warn-rgb), .28)` is the themed form and passes. */
const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[-+.\d]/i;
/** Custom properties included: `--x: red` is a colour too. */
const CSS_COLOUR_PROPERTIES = [
  '--[a-z0-9-]+',
  'color',
  'background(?:-color)?',
  'border(?:-(?:top|right|bottom|left|block|inline))?(?:-color)?',
  'outline(?:-color)?',
  'fill',
  'stroke',
  'caret-color',
  'accent-color',
  'text-decoration(?:-color)?',
  'column-rule(?:-color)?',
  'box-shadow',
  'text-shadow',
  'stop-color',
  'flood-color',
];
const CSS_COLOUR_DECLARATION = new RegExp(`(?:^|[\\s;{"'])(${CSS_COLOUR_PROPERTIES.join('|')})\\s*:\\s*([^;{}"']*)`, 'gi');
const STYLE_OBJECT_COLOUR_KEYS = [
  'color',
  'background(?:Color)?',
  'border(?:Top|Right|Bottom|Left|Block|Inline)?(?:Color)?',
  'outline(?:Color)?',
  'fill',
  'stroke',
  'caretColor',
  'accentColor',
  'textDecoration(?:Color)?',
  'columnRule(?:Color)?',
  'boxShadow',
  'textShadow',
  'stopColor',
  'floodColor',
];
const STYLE_OBJECT_COLOUR = new RegExp(`\\b(${STYLE_OBJECT_COLOUR_KEYS.join('|')})\\s*:\\s*(['"\`])([^'"\`]*)\\2`, 'g');
const COLOUR_ATTRIBUTE = /\b(fill|stroke|color|stopColor|stop-color|floodColor|flood-color|lightingColor)\s*=\s*\{?\s*(['"`])([^'"`]*)\2/g;

/** The page, a panel, and the raised fill of a badge, a button or a chip. */
const CONTRAST_GROUNDS = ['bg', 'surface', 'surface2'];
const CONTRAST_TEXT_TOKENS = ['ink', 'ink2', 'ink3', 'accent', 'ok', 'warn', 'bad'];
/** Held to the non-text minimum. */
const CONTRAST_STROKE_TOKENS = ['accent-edge'];

/** Red, green and blue from 0 to 255, and alpha from 0 to 1. */
type ColourChannels = readonly [number, number, number, number];

function channelsOfHex(hexColour: string): ColourChannels {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((offset) => Number.parseInt(hexColour.slice(offset, offset + 2), 16));
  return [red, green, blue, 1];
}

function relativeLuminanceOf(colour: ColourChannels): number {
  const [red = 0, green = 0, blue = 0] = colour.slice(0, 3).map((channel) => {
    const scaled = channel / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatioOf(firstColour: ColourChannels, secondColour: ColourChannels): number {
  const firstLuminance = relativeLuminanceOf(firstColour);
  const secondLuminance = relativeLuminanceOf(secondColour);
  return (Math.max(firstLuminance, secondLuminance) + 0.05) / (Math.min(firstLuminance, secondLuminance) + 0.05);
}

function contrastRatio(firstColour: string, secondColour: string): number {
  return contrastRatioOf(channelsOfHex(firstColour), channelsOfHex(secondColour));
}

/** Composited channel by channel, in sRGB. */
function laidOver(layer: ColourChannels, ground: ColourChannels): ColourChannels {
  const [red, green, blue] = [0, 1, 2].map((index) => layer[index]! * layer[3] + ground[index]! * (1 - layer[3]));
  return [red!, green!, blue!, 1];
}

/**
 * A colour painted over a wash or fill, with every ground beneath it. What lies beneath is read off the
 * layout by hand, so a new wash elsewhere needs a new entry — nothing finds it. A test fails when `rule`
 * is gone or no longer reads `reads`.
 */
interface CompositedPair {
  where:       string;
  rule:        string;
  reads:       readonly string[];
  foregrounds: readonly string[];
  /** Bottom first: an opaque ground, then each translucent layer over it. */
  layers:      readonly string[];
  minimum:     number;
}

/** WCAG 2.2 AA for text under 18.66 px bold or 24 px regular, which is all the page's text. */
const TEXT_CONTRAST_MINIMUM = 4.5;
/** WCAG 2.2 AA for a user-interface component's indicator, a focus ring among them. */
const NON_TEXT_CONTRAST_MINIMUM = 3;

const COMPOSITED_PAIRS: readonly CompositedPair[] = [
  {
    where:       'the keyboard-focused active row of the Labels tab\'s tree, in its --surface panel: the name, the count, the twisty, the icons, a rating\'s stars',
    rule:        '.label-tree-viewport:focus-visible .label-row.active',
    reads:       ['accent-wash'],
    foregrounds: ['ink', 'ink2', 'ink3', 'accent', 'warn'],
    layers:      ['surface', 'accent-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'an undecided image\'s badge, on a label row at rest',
    rule:        '.label-badge.image.undecided',
    reads:       ['warn', 'warn-wash'],
    foregrounds: ['warn'],
    layers:      ['surface', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'an undecided image\'s badge, on a hovered or active label row',
    rule:        '.label-badge.image.undecided',
    reads:       ['warn', 'warn-wash'],
    foregrounds: ['warn'],
    layers:      ['surface2', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'an undecided image\'s badge, on the keyboard-focused active label row',
    rule:        '.label-badge.image.undecided',
    reads:       ['warn', 'warn-wash'],
    foregrounds: ['warn'],
    layers:      ['surface', 'accent-wash', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the DATA state of a label row\'s control, on the control\'s --surface2 track',
    rule:        '.label-state.on.data',
    reads:       ['ok', 'ok-fill'],
    foregrounds: ['ok'],
    layers:      ['surface2', 'ok-fill'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the IGNORED state of a label row\'s control, on the control\'s --surface2 track',
    rule:        '.label-state.on.ignored',
    reads:       ['bad', 'bad-fill'],
    foregrounds: ['bad'],
    layers:      ['surface2', 'bad-fill'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a rating\'s clear button hovered, on a hovered label row',
    rule:        '.label-star-clear:hover:not(:disabled)',
    reads:       ['bad', 'bad-fill'],
    foregrounds: ['bad'],
    layers:      ['surface2', 'bad-fill'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a rating\'s clear button hovered, on the keyboard-focused active label row',
    rule:        '.label-star-clear:hover:not(:disabled)',
    reads:       ['bad', 'bad-fill'],
    foregrounds: ['bad'],
    layers:      ['surface', 'accent-wash', 'bad-fill'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a pressed chip on the page, the Corpus tab\'s catalog filters',
    rule:        '.chip[aria-pressed="true"]',
    reads:       ['ink', 'accent-wash', 'accent-edge'],
    foregrounds: ['ink'],
    layers:      ['bg', 'accent-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a pressed chip in a --surface panel, the Quality tab\'s severity filters',
    rule:        '.chip[aria-pressed="true"]',
    reads:       ['ink', 'accent-wash', 'accent-edge'],
    foregrounds: ['ink'],
    layers:      ['surface', 'accent-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a pressed chip\'s border against its own fill, on the page',
    rule:        '.chip[aria-pressed="true"]',
    reads:       ['accent-wash', 'accent-edge'],
    foregrounds: ['accent-edge'],
    layers:      ['bg', 'accent-wash'],
    minimum:     NON_TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a pressed chip\'s border against its own fill, in a --surface panel',
    rule:        '.chip[aria-pressed="true"]',
    reads:       ['accent-wash', 'accent-edge'],
    foregrounds: ['accent-edge'],
    layers:      ['surface', 'accent-wash'],
    minimum:     NON_TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the selected glossary row, in the --surface search column: the abbreviation, the meaning and the two marks',
    rule:        '.glossary-row[aria-selected="true"]',
    reads:       ['accent-wash', 'accent-edge'],
    foregrounds: ['ink', 'ink3', 'warn', 'accent'],
    layers:      ['surface', 'accent-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the selected glossary row\'s border against its own fill',
    rule:        '.glossary-row[aria-selected="true"]',
    reads:       ['accent-wash', 'accent-edge'],
    foregrounds: ['accent-edge'],
    layers:      ['surface', 'accent-wash'],
    minimum:     NON_TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a lint error\'s severity, in a --surface panel',
    rule:        '.severity-error',
    reads:       ['bad', 'bad-wash'],
    foregrounds: ['bad'],
    layers:      ['surface', 'bad-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the lint panel\'s failing exit code',
    rule:        '.exit-code-failing',
    reads:       ['bad', 'bad-wash'],
    foregrounds: ['bad'],
    layers:      ['surface', 'bad-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a lint warning\'s severity, in a --surface panel',
    rule:        '.severity-warning',
    reads:       ['warn', 'warn-wash'],
    foregrounds: ['warn'],
    layers:      ['surface', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a coverage candidate marked UNCITED, in its --surface section panel',
    rule:        '.citation-uncited',
    reads:       ['warn', 'warn-wash'],
    foregrounds: ['warn'],
    layers:      ['surface', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the lint panel\'s clean exit code',
    rule:        '.exit-code-clean',
    reads:       ['ok', 'ok-wash'],
    foregrounds: ['ok'],
    layers:      ['surface', 'ok-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a coverage candidate marked cited, in its --surface section panel',
    rule:        '.citation-cited',
    reads:       ['ok', 'ok-wash'],
    foregrounds: ['ok'],
    layers:      ['surface', 'ok-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the Labels tab\'s permissive mode note, on the page',
    rule:        '.label-mode-note.permissive',
    reads:       ['ok', 'ok-wash'],
    foregrounds: ['ok'],
    layers:      ['bg', 'ok-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the Labels tab\'s restrictive mode note, on the page',
    rule:        '.label-mode-note.restrictive',
    reads:       ['warn', 'warn-wash'],
    foregrounds: ['warn'],
    layers:      ['bg', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'an actionable jump tile, on the page: its value, label, detail and cue',
    rule:        '.label-jump-tile.actionable',
    reads:       ['warn-wash'],
    foregrounds: ['ink', 'ink2', 'ink3', 'warn'],
    layers:      ['bg', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'an error notice on the page — the shell\'s, a tab\'s own: its text, its dismiss button, a remedy\'s failure',
    rule:        '.notice-bad',
    reads:       ['bad-wash'],
    foregrounds: ['ink', 'ink3', 'bad'],
    layers:      ['bg', 'bad-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'an error notice in a --surface panel',
    rule:        '.notice-bad',
    reads:       ['bad-wash'],
    foregrounds: ['ink', 'ink3', 'bad'],
    layers:      ['surface', 'bad-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a waiting notice on the page: its text and its dismiss button',
    rule:        '.notice-warn',
    reads:       ['warn-wash'],
    foregrounds: ['ink', 'ink3'],
    layers:      ['bg', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a warning notice in a --surface panel, the Labels and Sources tabs\' among them',
    rule:        '.notice-warn',
    reads:       ['warn-wash'],
    foregrounds: ['ink', 'ink3'],
    layers:      ['surface', 'warn-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the Sources tab\'s confirmation notice, on the page',
    rule:        '.notice-ok',
    reads:       ['ok-wash'],
    foregrounds: ['ink', 'ink3'],
    layers:      ['bg', 'ok-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the Sources tab\'s confirmation notice, in a --surface panel',
    rule:        '.notice-ok',
    reads:       ['ok-wash'],
    foregrounds: ['ink', 'ink3'],
    layers:      ['surface', 'ok-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the danger button, in a dialog and in the pending bar (--surface, the bar at 96% of it)',
    rule:        '.button-danger',
    reads:       ['bad', 'bad-fill'],
    foregrounds: ['bad'],
    layers:      ['surface', 'bad-fill'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'the danger button hovered',
    rule:        '.button-danger:hover:not(:disabled)',
    reads:       ['bad-fill-hover'],
    foregrounds: ['bad'],
    layers:      ['surface', 'bad-fill-hover'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'a highlighted query word in a --surface search hit',
    rule:        'mark',
    reads:       ['ink', 'accent-wash'],
    foregrounds: ['ink'],
    layers:      ['surface', 'accent-wash'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'text on the primary fill: a primary button, a pressed filter, the INHERIT state, a disputed pill',
    rule:        '.button-primary',
    reads:       ['action', 'on-action'],
    foregrounds: ['on-action'],
    layers:      ['action'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
  {
    where:       'text on the warning fill: an uncertain pill',
    rule:        '.pill-uncertain',
    reads:       ['warn', 'on-warn'],
    foregrounds: ['on-warn'],
    layers:      ['warn'],
    minimum:     TEXT_CONTRAST_MINIMUM,
  },
];

interface WebFile {
  name:      string;
  path:      string;
  extension: string;
}

function extensionOf(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.');
  return dotIndex < 0 ? '' : fileName.slice(dotIndex).toLowerCase();
}

function webFilesUnder(directory: string): WebFile[] {
  const files: WebFile[] = [];
  for (const entryName of readdirSync(directory).sort()) {
    const entryPath = join(directory, entryName);
    if (statSync(entryPath).isDirectory()) {
      files.push(...webFilesUnder(entryPath));
      continue;
    }
    files.push({ name: relative(WEB_DIRECTORY, entryPath).split('\\').join('/'), path: entryPath, extension: extensionOf(entryName) });
  }
  return files;
}

const WEB_FILES = webFilesUnder(WEB_DIRECTORY);

/** Strings kept: a realistic hex in a script sits inside quotes. */
function withoutComments(source: string, extension: string): string {
  const withoutBlockComments = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  if (!SCRIPT_EXTENSIONS.includes(extension)) return withoutBlockComments;
  // Except the `://` of an address.
  return withoutBlockComments.replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function namedColoursIn(value: string): string[] {
  const withoutVariableReferences = value.replace(/var\([^)]*\)/g, ' ');
  return (withoutVariableReferences.toLowerCase().match(/[a-z]+/g) ?? []).filter((word) => NAMED_COLOURS.has(word));
}

/** Shared by the sweep and its self-check. */
function colourLiteralsIn(file: WebFile): string[] {
  const source = withoutComments(readFileSync(file.path, 'utf8'), file.extension);
  const offences: string[] = [];
  source.split('\n').forEach((line, lineIndex) => {
    const where = `${file.name}:${lineIndex + 1}`;
    const report = (reason: string): void => {
      offences.push(`${where} (${reason}) ${line.trim().slice(0, 110)}`);
    };
    if (HEX_COLOUR.test(line)) report('hex');
    if (COLOUR_FUNCTION.test(line)) report('colour function');
    if (STYLESHEET_EXTENSIONS.includes(file.extension)) {
      for (const [, property, value] of line.matchAll(CSS_COLOUR_DECLARATION)) {
        const named = namedColoursIn(value ?? '');
        if (named.length) report(`named colour ${named.join(', ')} in ${property}`);
      }
    }
    if (SCRIPT_EXTENSIONS.includes(file.extension)) {
      for (const [, key, , value] of line.matchAll(STYLE_OBJECT_COLOUR)) {
        const named = namedColoursIn(value ?? '');
        if (named.length) report(`named colour ${named.join(', ')} in a style object's ${key}`);
      }
    }
    if (SCRIPT_EXTENSIONS.includes(file.extension) || STYLESHEET_EXTENSIONS.includes(file.extension)) {
      for (const [, attribute, , value] of line.matchAll(COLOUR_ATTRIBUTE)) {
        const named = namedColoursIn(value ?? '');
        if (named.length) report(`named colour ${named.join(', ')} in ${attribute}=`);
      }
    }
  });
  return offences;
}

describe('the files under lib/ui/web/', () => {
  test('every file is in a class this suite reads, or named as out of scope', () => {
    const readExtensions = [...STYLESHEET_EXTENSIONS, ...SCRIPT_EXTENSIONS, ...DATA_EXTENSIONS];
    const unclassified = WEB_FILES.filter((file) => !readExtensions.includes(file.extension) && !UNREADABLE_EXTENSIONS.includes(file.extension));
    expect(unclassified.map((file) => file.name)).toEqual([]);
  });

  test('the walk found the page and the palette at all', () => {
    // A walk that silently found nothing would pass every test below forever.
    const names = WEB_FILES.map((file) => file.name);
    for (const expected of [THEME_STYLESHEET, 'OpenPage.html', 'OpenPage.css', 'Main.tsx', 'App.tsx', 'Api.ts']) expect(names).toContain(expected);
  });
});

describe('the theme', () => {
  const themeSource = (): string => readFileSync(join(WEB_DIRECTORY, THEME_STYLESHEET), 'utf8');

  const liveNamesAssignedIn = (block: string): string[] =>
    [...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? '').filter((name) => !/^--(dark|light)-/.test(name));

  const blockAfter = (source: string, selector: string): string => {
    const start = source.indexOf(selector);
    expect(start, `Theme.css no longer has a block starting ${selector}`).toBeGreaterThan(-1);
    return source.slice(start, source.indexOf('\n}', start));
  };

  test('every live name is mapped in all three theme blocks', () => {
    const source = themeSource();
    const lightDefaults = liveNamesAssignedIn(blockAfter(source, ':root{'));
    const operatingSystemDark = liveNamesAssignedIn(blockAfter(source, ':root:not([data-theme="light"]){'));
    const chosenDark = liveNamesAssignedIn(blockAfter(source, ':root[data-theme="dark"]{'));
    expect(lightDefaults.length).toBeGreaterThan(20);
    expect([...operatingSystemDark].sort()).toEqual([...lightDefaults].sort());
    expect([...chosenDark].sort()).toEqual([...lightDefaults].sort());
  });

  test('every --dark- value has a --light- twin, and the other way round', () => {
    const source = themeSource();
    const declaredWithPrefix = (prefix: string): string[] =>
      [...source.matchAll(new RegExp(`--${prefix}-([a-z0-9-]+):`, 'g'))].map((match) => match[1] ?? '').sort();
    expect(declaredWithPrefix('dark').length).toBeGreaterThan(20);
    expect(declaredWithPrefix('dark')).toEqual(declaredWithPrefix('light'));
  });

  test('the sweep below can see a colour at all — it finds the ones Theme.css writes', () => {
    // A detector that matched nothing would pass the next test forever.
    const theme = WEB_FILES.find((file) => file.name === THEME_STYLESHEET);
    expect(theme).toBeDefined();
    const found = colourLiteralsIn(theme!);
    expect(found.some((offence) => offence.includes('(hex)'))).toBe(true);
    expect(found.some((offence) => offence.includes('(colour function)'))).toBe(true);
  });

  test('Theme.css is the only file under lib/ui/web/ that writes a colour', () => {
    const swept = WEB_FILES.filter((file) => file.name !== THEME_STYLESHEET && !UNREADABLE_EXTENSIONS.includes(file.extension));
    expect(swept.filter((file) => file.extension === '.tsx').length, 'the page\'s components are among the swept files').toBeGreaterThan(3);
    expect(swept.flatMap(colourLiteralsIn)).toEqual([]);
  });

  test('nothing outside Theme.css reads a palette value directly, rather than through a live name', () => {
    const offences: string[] = [];
    for (const file of WEB_FILES) {
      if (file.name === THEME_STYLESHEET || UNREADABLE_EXTENSIONS.includes(file.extension)) continue;
      const source = withoutComments(readFileSync(file.path, 'utf8'), file.extension);
      for (const match of source.matchAll(/var\(\s*(--(?:dark|light)-[a-z0-9-]+)/g)) offences.push(`${file.name} reads ${match[1]}`);
    }
    expect(offences).toEqual([]);
  });

  test('every text colour clears 4.5:1 and the stroke 3:1, on every ground, in both themes', () => {
    const source = themeSource();
    const paletteValue = (theme: 'dark' | 'light', token: string): string => {
      const value = new RegExp(`--${theme}-${token}:(#[0-9a-fA-F]{6})\\b`).exec(source)?.[1];
      expect(value, `--${theme}-${token} is a six-digit hex the contrast check can read`).toBeDefined();
      return value!;
    };
    const failures: string[] = [];
    for (const theme of ['dark', 'light'] as const) {
      for (const ground of CONTRAST_GROUNDS) {
        const groundValue = paletteValue(theme, ground);
        const check = (token: string, minimum: number): void => {
          const ratio = contrastRatio(paletteValue(theme, token), groundValue);
          if (ratio < minimum) failures.push(`${theme} --${token} on --${ground}: ${ratio.toFixed(2)}:1, needs ${minimum}:1`);
        };
        for (const textToken of CONTRAST_TEXT_TOKENS) check(textToken, TEXT_CONTRAST_MINIMUM);
        for (const strokeToken of CONTRAST_STROKE_TOKENS) check(strokeToken, NON_TEXT_CONTRAST_MINIMUM);
      }
    }
    expect(failures).toEqual([]);
  });

  test('the contrast arithmetic agrees with the published reference pairs', () => {
    // Known values, so a formula slip that made every ratio pass fails here.
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
    expect(contrastRatio('#ffffff', '#767676')).toBeCloseTo(4.54, 2);
    expect(laidOver([0, 0, 0, 0.5], [255, 255, 255, 1])).toEqual([127.5, 127.5, 127.5, 1]);
    expect(laidOver([10, 20, 30, 0], [200, 150, 100, 1])).toEqual([200, 150, 100, 1]);
    expect(laidOver([10, 20, 30, 1], [200, 150, 100, 1])).toEqual([10, 20, 30, 1]);
  });

  /** A six-digit hex, or an `rgba(…)` with literal arguments. */
  const paletteChannels = (source: string, theme: 'dark' | 'light', token: string): ColourChannels => {
    const value = new RegExp(`--${theme}-${token}:\\s*([^;]+);`).exec(source)?.[1]?.trim() ?? '';
    if (/^#[0-9a-fA-F]{6}$/.test(value)) return channelsOfHex(value);
    const rgbaArguments = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(value);
    expect(rgbaArguments, `--${theme}-${token} is a hex or an rgba() the contrast check can read; it is "${value}"`).not.toBeNull();
    const [, red = '0', green = '0', blue = '0', alpha = '1'] = rgbaArguments!;
    return [Number(red), Number(green), Number(blue), Number(alpha)];
  };

  test('every colour painted over a wash or a fill clears AA against what that layer lies over, in both themes', () => {
    const source = themeSource();
    const failures: string[] = [];
    for (const theme of ['dark', 'light'] as const) {
      for (const pair of COMPOSITED_PAIRS) {
        const [groundToken = '', ...layerTokens] = pair.layers;
        const ground = paletteChannels(source, theme, groundToken);
        expect(ground[3], `--${theme}-${groundToken} is opaque, so it can be the ground under ${pair.where}`).toBe(1);
        const composite = layerTokens.reduce((below, layerToken) => laidOver(paletteChannels(source, theme, layerToken), below), ground);
        for (const foreground of pair.foregrounds) {
          const ratio = contrastRatioOf(paletteChannels(source, theme, foreground), composite);
          if (ratio >= pair.minimum) continue;
          const layered = pair.layers.map((token) => `--${token}`).join(' + ');
          failures.push(`${theme} --${foreground} on ${layered}: ${ratio.toFixed(2)}:1, needs ${pair.minimum}:1 — ${pair.where}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  test('every composited pair names a rule that exists and reads the tokens it is said to paint', () => {
    // A renamed rule, or one no longer reading its wash, would go on passing about a colour nothing paints.
    const stylesheets = WEB_FILES.filter((file) => file.extension === '.css' && file.name !== THEME_STYLESHEET)
      .map((file) => withoutComments(readFileSync(file.path, 'utf8'), file.extension))
      .join('\n');
    const stale: string[] = [];
    for (const pair of COMPOSITED_PAIRS) {
      const escapedSelector = pair.rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const body = new RegExp(`(?:^|[}\\s,])${escapedSelector}\\s*\\{([^}]*)\\}`, 'm').exec(stylesheets)?.[1];
      if (body === undefined) {
        stale.push(`${pair.rule} is no longer a rule in the page's stylesheets — ${pair.where}`);
        continue;
      }
      for (const token of pair.reads) if (!new RegExp(`var\\(\\s*--${token}\\s*\\)`).test(body)) stale.push(`${pair.rule} no longer reads --${token} — ${pair.where}`);
    }
    expect(COMPOSITED_PAIRS.length).toBeGreaterThan(20);
    expect(stale).toEqual([]);
  });

  test('every custom property the folder reads is declared in it', () => {
    const declared = new Set<string>();
    const readings: { file: string; name: string }[] = [];
    for (const file of WEB_FILES) {
      if (UNREADABLE_EXTENSIONS.includes(file.extension)) continue;
      const source = withoutComments(readFileSync(file.path, 'utf8'), file.extension);
      for (const match of source.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) declared.add(match[1] ?? '');
      for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) readings.push({ file: file.name, name: match[1] ?? '' });
    }
    expect(readings.length).toBeGreaterThan(50);
    const undeclared = readings.filter((reading) => !declared.has(reading.name)).map((reading) => `${reading.file} reads ${reading.name}`);
    expect([...new Set(undeclared)]).toEqual([]);
  });
});
