/**
 * Deterministic page rendering: document → PDF → one PNG per page, cached under the KB, so a
 * layout-dependent claim can be checked against the page. An ordered chain of converters
 * (`converterChainFor`) with LibreOffice first — Keynote exports native PowerPoint charts as empty
 * plot areas, and driving office applications re-prompts for automation permission — then
 * poppler's `pdftoppm`. All optional: a missing tool is reported with its install line.
 */
import { existsSync, mkdirSync, realpathSync } from 'fs';
import {
  readdir,
  rename,
  rm,
  stat
} from 'fs/promises';
import { homedir } from 'os';
import {
  basename,
  dirname,
  extname,
  join,
  relative
} from 'path';
import { RENDER_DPI_RANGE }                                                            from '../constants/CorpusDefaults';
import { PAGES_DIRECTORY_BASENAME, containedExtractionFolderFor, extractionFolderFor } from '../platform/ExtractionLayout';
import {
  CORPUS_CONFIG,
  DOCS,
  LIBREOFFICE_PROFILE,
  WORK_ROOT
} from '../platform/Paths';
import {
  IS_WINDOWS,
  fileUrl,
  findExecutable,
  resolveInsideRoot,
  toPosixPath
} from '../platform/Platform';

/**
 * `render_dpi`, read once at module load and refused outside the range pdftoppm renders legibly
 * rather than silently clamped.
 */
function configuredRenderDpi(): number {
  const dpi = CORPUS_CONFIG.render_dpi;
  if (!Number.isInteger(dpi) || dpi < RENDER_DPI_RANGE.lowest || dpi > RENDER_DPI_RANGE.highest) {
    throw new RenderConfigurationError(
      `render_dpi is ${JSON.stringify(dpi)} in .vkb/config.json — it takes a whole number between ${RENDER_DPI_RANGE.lowest} and ${RENDER_DPI_RANGE.highest}.`,
    );
  }
  return dpi;
}
/** A manifest that names no DPI was made at this. */
const LEGACY_RENDER_DPI = 150;
const CONVERSION_TIMEOUT_MILLISECONDS = 300_000;
// A modal dialog the automation cannot see would otherwise wait forever.
const AUTOMATION_TIMEOUT_MILLISECONDS = 180_000;

const OFFICE_EXTENSIONS = new Set(['.pptx', '.pptm', '.ppt', '.docx', '.docm', '.doc', '.xlsx', '.xlsm', '.xls', '.odp', '.odt', '.ods', '.rtf']);

/** The one list of renderable formats; ask it here rather than keeping a copy that could drift. */
export function isRenderableDocumentPath(relativeDocumentPath: string): boolean {
  const extension = extname(relativeDocumentPath).toLowerCase();
  return extension === '.pdf' || OFFICE_EXTENSIONS.has(extension);
}

export function unrenderableFormatMessage(relativeDocumentPath: string): string {
  const extension = extname(relativeDocumentPath).toLowerCase();
  return `cannot render ${extension ? `a ${extension}` : 'an extension-less'} file — supported: .pdf, ${[...OFFICE_EXTENSIONS].join(', ')}`;
}

/** `documentPath`, wherever an answer carries one, is the working copy's spelling — the only one to use downstream. */
export type WorkingCopyDocumentLookup =
  | { outcome: 'outside' }
  | { outcome: 'missing' }
  | { outcome: 'spelled-differently'; documentPath: string }
  | { outcome: 'folder'; documentPath: string }
  | { outcome: 'document'; documentPath: string; sourcePath: string; extractionFolder: string };

/**
 * The entry of `directory` this segment names: exact spelling first, then the same name under Unicode
 * composition, then a case-only match (for the refusal to name). An unreadable directory falls back
 * to a direct `stat`.
 */
async function workingCopyEntryOf(directory: string, segment: string): Promise<{ spelling: string; exact: boolean } | null> {
  let entryNames: string[];
  try {
    entryNames = (await readdir(directory)).sort();
  } catch {
    return (await stat(join(directory, segment)).catch(() => null)) ? { spelling: segment, exact: true } : null;
  }
  if (entryNames.includes(segment)) return { spelling: segment, exact: true };
  const composedSegment = segment.normalize('NFC');
  const composedMatch = entryNames.find((entryName) => entryName.normalize('NFC') === composedSegment);
  if (composedMatch !== undefined) return { spelling: composedMatch, exact: true };
  const caseFoldedSegment = composedSegment.toLowerCase();
  const caseMatch = entryNames.find((entryName) => entryName.normalize('NFC').toLowerCase() === caseFoldedSegment);
  return caseMatch === undefined ? null : { spelling: caseMatch, exact: false };
}

/**
 * What the working copy has at a document path, asked before anything is read or written.
 * Both the document and its extraction folder are contained, because the render directory is cleaned
 * and an escaping relpath would delete files elsewhere. The path is normalised first, and matched by
 * the working copy's own spelling segment by segment: a case-only difference is refused on every
 * filesystem, or a case-folding one would grow a second extraction folder. A composition-only
 * difference is no difference.
 */
export async function lookUpWorkingCopyDocument(relativeDocumentPath: string): Promise<WorkingCopyDocumentLookup> {
  const requestedSourcePath = resolveInsideRoot(DOCS, relativeDocumentPath);
  if (requestedSourcePath === null) return { outcome: 'outside' };
  const normalisedPath = toPosixPath(relative(DOCS, requestedSourcePath));
  if (containedExtractionFolderFor(normalisedPath) === null) return { outcome: 'outside' };
  if (!normalisedPath) return { outcome: 'folder', documentPath: '.' };

  const spelledSegments: string[] = [];
  let spelledExactly = true;
  for (const segment of normalisedPath.split('/')) {
    const entry = await workingCopyEntryOf(join(DOCS, ...spelledSegments), segment);
    if (entry === null) return { outcome: 'missing' };
    spelledSegments.push(entry.spelling);
    spelledExactly &&= entry.exact;
  }
  const documentPath = spelledSegments.join('/');
  if (!spelledExactly) return { outcome: 'spelled-differently', documentPath };
  // Contained again under the spelling that will be opened, not only the one that was asked for.
  const sourcePath = resolveInsideRoot(DOCS, documentPath);
  const extractionFolder = sourcePath === null ? null : containedExtractionFolderFor(documentPath);
  if (sourcePath === null || extractionFolder === null) return { outcome: 'outside' };
  const sourceStats = await stat(sourcePath).catch(() => null);
  if (!sourceStats) return { outcome: 'missing' };
  if (!sourceStats.isFile()) return { outcome: 'folder', documentPath };
  return {
    outcome: 'document', documentPath, sourcePath, extractionFolder 
  };
}

export class RenderError extends Error {}

/** A tool killed for its timeout; the one failure that can leave a GUI application holding our document open. */
export class ToolTimeoutError extends RenderError {}

/** Nothing on this machine can render: a fact about the machine, so the sync pre-render stops after one attempt. */
export class MissingRenderToolError extends RenderError {}

/** A `render_dpi` out of range: a fact about the corpus, so the pre-render reports it once rather than per document. */
export class RenderConfigurationError extends RenderError {}

function sofficeCandidates(): string[] {
  if (IS_WINDOWS)
    return ['C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe'];
  return ['/Applications/LibreOffice.app/Contents/MacOS/soffice', '/usr/bin/soffice', '/usr/local/bin/soffice', '/opt/homebrew/bin/soffice'];
}

function installHint(tool: 'soffice' | 'pdftoppm'): string {
  if (tool === 'soffice') {
    if (IS_WINDOWS) return 'winget install TheDocumentFoundation.LibreOffice  (or: choco install libreoffice-fresh)';
    if (process.platform === 'darwin') return 'brew install --cask libreoffice';
    return 'apt install libreoffice  (or your distribution\'s package)';
  }
  if (IS_WINDOWS) return 'scoop install poppler  ·  choco install poppler  ·  https://github.com/oschwartz10612/poppler-windows/releases';
  if (process.platform === 'darwin') return 'brew install poppler';
  return 'apt install poppler-utils';
}

function requireTool(tool: 'soffice' | 'pdftoppm'): string {
  const executable = findExecutable(tool, tool === 'soffice' ? sofficeCandidates() : []);
  if (executable) return executable;
  const purpose = tool === 'soffice' ? 'converting this document to PDF' : 'rasterizing PDF pages to PNG';
  throw new MissingRenderToolError(`${tool} not found — it is needed for ${purpose}.\n  Install it:  ${installHint(tool)}`);
}

/** Found exactly as `requireTool` finds it, LibreOffice install locations off PATH included. */
export function renderToolIsInstalled(tool: 'soffice' | 'pdftoppm'): boolean {
  return findExecutable(tool, tool === 'soffice' ? sofficeCandidates() : []) !== null;
}

export interface RenderResult {
  documentPath: string; // corpus-relative
  pdfPath:      string;
  pages:        { page: number; file: string }[];
  fromCache:    boolean;
  converter:    string;
}

const CONVERTER_CACHED = 'cache';
const CONVERTER_PDF_PASSTHROUGH = 'none (already a PDF)';

type ConverterName = 'powerpoint' | 'keynote' | 'word' | 'soffice';
const CONVERTER_PINS = ['auto', 'powerpoint', 'keynote', 'word', 'soffice'] as const;
type ConverterPin = (typeof CONVERTER_PINS)[number];

interface ConversionRequest {
  sourcePath:           string;
  outputPdfPath:        string;
  relativeDocumentPath: string;
  renderDirectory:      string;
}

interface DocumentConverter {
  name:  ConverterName;
  label: string;
  /** Must never launch the application: detection also runs when the chain does not use it. */
  isInstalled(): boolean;
  convert(request: ConversionRequest): Promise<void>;
}

function documentFileName(relativeDocumentPath: string): string {
  return toPosixPath(relativeDocumentPath).split('/').pop()!;
}

function documentFileStem(relativeDocumentPath: string): string {
  const fileName = documentFileName(relativeDocumentPath);
  return fileName.slice(0, fileName.length - extname(fileName).length);
}

const MAC_APPLICATION_DIRECTORIES = ['/Applications', join(homedir(), 'Applications')];

/** Bundle presence only: asking the application itself would launch it. */
function macApplicationIsInstalled(bundleName: string): boolean {
  return MAC_APPLICATION_DIRECTORIES.some((directory) => existsSync(join(directory, bundleName)));
}

/** `reg query` of the ProgID; `New-Object -ComObject` would start the application. */
function windowsComponentIsRegistered(programIdentifier: string): boolean {
  try {
    return Bun.spawnSync(['reg', 'query', `HKCR\\${programIdentifier}`], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
  } catch {
    return false; // no reg.exe: treat the application as absent rather than failing the render
  }
}

const installationCache = new Map<ConverterName, boolean>();

function isInstalledCached(name: ConverterName, detect: () => boolean): boolean {
  const cached = installationCache.get(name);
  if (cached !== undefined) return cached;
  const detected = detect();
  installationCache.set(name, detected);
  return detected;
}

/**
 * An identity is read from the application and only ever compared with other identities it reported,
 * never with a path built here: PowerPoint and Word report paths in different forms and Keynote
 * reports a UUID. Comparing against the set open before the conversion is what separates our
 * document from the user's identically named one.
 */
interface AutomatedApplication {
  applicationName:            string;
  documentElement:            string;
  documentIdentityProperty:   string;
  /** True when the identity is a file path (matched via `equivalentPathForms`); false for Keynote's UUID. */
  documentIdentityIsFilePath: boolean;
  /**
   * `missing value` for a document with no file of its own; set only where the identity is not a
   * path. Our Keynote document is an unsaved import, a user's document has a file.
   */
  unsavedDocumentProperty?:   string;
}

const POWERPOINT_APPLICATION: AutomatedApplication = {
  applicationName:            'Microsoft PowerPoint',
  documentElement:            'presentation',
  documentIdentityProperty:   'full name',
  documentIdentityIsFilePath: true,
};
const KEYNOTE_APPLICATION: AutomatedApplication = {
  applicationName:            'Keynote',
  documentElement:            'document',
  documentIdentityProperty:   'id',
  documentIdentityIsFilePath: false,
  unsavedDocumentProperty:    'file',
};
const WORD_APPLICATION: AutomatedApplication = {
  applicationName:            'Microsoft Word',
  documentElement:            'document',
  documentIdentityProperty:   'full name',
  documentIdentityIsFilePath: true,
};

/** Both are needed: `save as` rebinds the open document to the PDF it wrote, so afterwards it answers to the output's name. */
interface ConversionDocumentNames {
  sourcePath:         string;
  outputPdfPath:      string;
  sourceDocumentName: string;
  outputDocumentName: string;
}

function acceptableIdentityPaths(documents: ConversionDocumentNames): string[] {
  const forms = new Set<string>();
  for (const path of [documents.sourcePath, documents.outputPdfPath]) {
    if (!path) continue; // an empty argument would match the "" this script writes for an unreadable identity
    for (const form of equivalentPathForms(path)) forms.add(form);
  }
  return [...forms];
}

/**
 * Convert through an application driven by AppleScript. `is running` is read outside the tell block
 * so asking cannot launch it; only a document this run opened is closed (`saving no` would discard a
 * user's edits); `quit` comes after the tell block, since quitting inside it can hang. Paths are run
 * handler arguments, never escaped into script text: items 1-4 are the two paths and two names, the
 * rest the path spellings the cleanup accepts as proof of ownership.
 */
async function runAppleScript(automatedApplication: AutomatedApplication, script: string, documents: ConversionDocumentNames, description: string): Promise<void> {
  const scriptArguments = [
    documents.sourcePath,
    documents.outputPdfPath,
    documents.sourceDocumentName,
    documents.outputDocumentName,
    ...acceptableIdentityPaths(documents),
  ];
  let output: string;
  try {
    output = await runTool(['osascript', '-e', script, ...scriptArguments], description, { timeoutMilliseconds: AUTOMATION_TIMEOUT_MILLISECONDS });
  } catch (error) {
    // Killing osascript leaves the document it opened still open, usually behind the dialog that stalled it.
    if (error instanceof ToolTimeoutError) await recoverFromAutomationTimeout(automatedApplication, documents, description);
    throw error;
  }
  // Counted, not closed: a document is only closed on positive proof.
  const documentsLeftOpen = Number(output.trim()) || 0;
  if (documentsLeftOpen > 0)
    console.log(
      `  · ${automatedApplication.applicationName} has ${documentsLeftOpen} document(s) open under the same name that this render ` +
        'could not identify as its own — they were left alone.',
    );
}

/**
 * Best-effort cleanup after a timeout kill: closes only a document matched on its full path (POSIX
 * or HFS), source or output — a timeout after `save as` leaves it under the output's name. Anything
 * unmatched is reported, since a document left open is classified as the user's on the next run.
 */
async function recoverFromAutomationTimeout(automatedApplication: AutomatedApplication, documents: ConversionDocumentNames, description: string): Promise<void> {
  let documentsClosed = 0;
  try {
    const output = await runTool(
      [
        'osascript',
        '-e',
        appleScriptTimeoutRecovery(automatedApplication),
        documents.sourceDocumentName,
        documents.outputDocumentName,
        ...acceptableIdentityPaths(documents),
      ],
      `${description} cleanup`,
      { timeoutMilliseconds: AUTOMATION_RECOVERY_TIMEOUT_MILLISECONDS },
    );
    documentsClosed = Number(output.trim()) || 0;
  } catch {
  }
  if (documentsClosed > 0) {
    console.log(`  · closed the document again in ${automatedApplication.applicationName} after the timeout.`);
    return;
  }
  console.log(
    `  · ${automatedApplication.applicationName} may still have ${basename(documents.sourcePath)} open (possibly behind a dialog) — ` +
      'close it there; later renders leave documents you have open alone.',
  );
}

async function runPowerShell(script: string, description: string): Promise<void> {
  await runTool(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], description, { timeoutMilliseconds: AUTOMATION_TIMEOUT_MILLISECONDS, });
}

function powerShellLiteral(value: string): string {
  return `'${value.replace(/'/g, '\'\'')}'`;
}

// Raises the Apple Event's own 60-second reply timeout, which a cold PowerPoint launch can exceed.
const AUTOMATION_APPLESCRIPT_TIMEOUT_SECONDS = 150;
// Closing and quitting are best-effort: PowerPoint often answers a scripted `quit` with -128.
const APPLESCRIPT_CLEANUP_TIMEOUT_SECONDS = 20;
// Longer than the script's own timeout, so the script reports rather than being killed.
const AUTOMATION_RECOVERY_TIMEOUT_MILLISECONDS = (APPLESCRIPT_CLEANUP_TIMEOUT_SECONDS + 10) * 1000;
// Bounded so a misbehaving application cannot loop the cleanup forever.
const MAXIMUM_DOCUMENTS_CLOSED_PER_RUN = 3;

/**
 * Read what is open into `openDocumentNames`, `openDocumentIdentities` and `openDocumentsWithoutFile`
 * inside one `tell` block, so the user cannot shift the indexes between reads. Per index, never the
 * plural accessor, which PowerPoint answers wrongly when two open documents share a file name. An
 * unreadable value stays "", which never matches.
 */
function appleScriptReadOpenDocuments(automatedApplication: AutomatedApplication, indent: string): string {
  const {
    applicationName, documentElement, documentIdentityProperty, unsavedDocumentProperty 
  } = automatedApplication;
  const readUnsavedFlag = unsavedDocumentProperty
    ? [
      '			try',
      `				set candidateHasNoFileOfItsOwn to ((${unsavedDocumentProperty} of ${documentElement} candidateIndex) is missing value)`,
      '			end try',
    ]
    : [];
  return [
    'set openDocumentNames to {}',
    'set openDocumentIdentities to {}',
    'set openDocumentsWithoutFile to {}',
    'set openDocumentCount to 0',
    'try',
    `	tell application "${applicationName}" to set openDocumentCount to (count of every ${documentElement})`,
    'end try',
    'if openDocumentCount is missing value then set openDocumentCount to 0',
    'try',
    `	tell application "${applicationName}"`,
    '		repeat with candidateIndex from 1 to openDocumentCount',
    '			set candidateName to ""',
    '			set candidateIdentity to ""',
    '			set candidateHasNoFileOfItsOwn to false',
    '			try',
    `				set candidateName to (name of ${documentElement} candidateIndex) as text`,
    '			end try',
    '			try',
    `				set candidateIdentity to (${documentIdentityProperty} of ${documentElement} candidateIndex) as text`,
    '			end try',
    ...readUnsavedFlag,
    '			set end of openDocumentNames to candidateName',
    '			set end of openDocumentIdentities to candidateIdentity',
    '			set end of openDocumentsWithoutFile to candidateHasNoFileOfItsOwn',
    '		end repeat',
    '	end tell',
    'end try',
  ]
    .map((line) => indent + line)
    .join('\n');
}

/** `acceptablePaths`: every POSIX spelling passed from `firstPathArgumentIndex` on, plus the HFS form Word reports. */
function appleScriptCollectAcceptablePaths(firstPathArgumentIndex: number, indent: string): string {
  return [
    'set acceptablePaths to {}',
    `repeat with pathArgumentIndex from ${firstPathArgumentIndex} to (count of argumentList)`,
    '	set candidatePosixPath to item pathArgumentIndex of argumentList',
    '	if candidatePosixPath is not "" then',
    '		set acceptablePaths to acceptablePaths & {candidatePosixPath}',
    '		try',
    '			set acceptablePaths to acceptablePaths & {((POSIX file candidatePosixPath) as text)}',
    '		end try',
    '	end if',
    'end repeat',
  ]
    .map((line) => indent + line)
    .join('\n');
}

/**
 * Runs on both the success and the error path. A document is closed only on positive proof: its
 * identity was absent before the conversion and is either a path we handed over or (Keynote) our
 * expected name on a document with no file. A name alone is counted in `documentsLeftOpen`, never
 * closed. Quitting re-reads its conditions, and every uncertainty leaves the application running.
 */
function appleScriptCleanup(automatedApplication: AutomatedApplication, indent: string): string {
  const { applicationName, documentElement, documentIdentityIsFilePath } = automatedApplication;
  const identifiesOurDocument = documentIdentityIsFilePath
    ? 'acceptablePaths contains candidateIdentity'
    : '(namesWeMayClose contains candidateName) and (item candidateIndex of openDocumentsWithoutFile)';
  return [
    `with timeout of ${APPLESCRIPT_CLEANUP_TIMEOUT_SECONDS} seconds`,
    '	if identitiesOpenBeforeAreKnown then',
    `		repeat ${MAXIMUM_DOCUMENTS_CLOSED_PER_RUN} times`,
    '			set indexOfOurDocument to 0',
    '			set documentsLeftOpen to 0',
    '			try',
    appleScriptReadOpenDocuments(automatedApplication, '\t\t\t\t'),
    '				repeat with candidateIndex from 1 to (count of openDocumentNames)',
    '					set candidateName to item candidateIndex of openDocumentNames',
    '					set candidateIdentity to item candidateIndex of openDocumentIdentities',
    // An unreadable identity ("") proves nothing, so that document is never touched.
    '					if candidateIdentity is not "" and (identitiesOpenBefore does not contain candidateIdentity) then',
    `						if ${identifiesOurDocument} then`,
    '							set indexOfOurDocument to candidateIndex',
    '							exit repeat',
    '						else if namesWeMayClose contains candidateName then',
    '							set documentsLeftOpen to documentsLeftOpen + 1',
    '						end if',
    '					end if',
    '				end repeat',
    `				if indexOfOurDocument is not 0 then tell application "${applicationName}" to close ${documentElement} indexOfOurDocument saving no`,
    '			end try',
    '			if indexOfOurDocument is 0 then exit repeat',
    '		end repeat',
    '	end if',
    '	if not applicationWasAlreadyRunning then',
    // Re-asked outside any tell block: the application may have quit, or someone may have started using it.
    '		set applicationIsRunningNow to false',
    '		try',
    `			set applicationIsRunningNow to (application "${applicationName}" is running)`,
    '		end try',
    '		if applicationIsRunningNow then',
    '			set namesStillOpen to {"unknown"}',
    '			try',
    `				tell application "${applicationName}" to set namesStillOpen to name of every ${documentElement}`,
    '				if namesStillOpen is missing value then set namesStillOpen to {}',
    '			end try',
    // A visible window with no document is a user who launched it meanwhile. Visible only, because the
    // closed document's window lingers invisibly. Known limit: Keynote's theme chooser is not a
    // scriptable window, so a Keynote launched mid-conversion is still quit.
    '			set windowVisibilityFlags to {}',
    '			try',
    `				tell application "${applicationName}" to set windowVisibilityFlags to visible of every window`,
    '				if windowVisibilityFlags is missing value then set windowVisibilityFlags to {}',
    '			end try',
    '			set windowsStillOpen to 0',
    '			repeat with visibilityFlag in windowVisibilityFlags',
    '				if (contents of visibilityFlag) is true then set windowsStillOpen to windowsStillOpen + 1',
    '			end repeat',
    '			if (count of namesStillOpen) is 0 and windowsStillOpen is 0 then',
    '				try',
    `					quit application "${applicationName}"`,
    '				end try',
    '			end if',
    '		end if',
    '	end if',
    'end timeout',
  ]
    .map((line) => indent + line)
    .join('\n');
}

/**
 * Every spelling an application might report for one path: as opened, symlink-resolved, and both
 * sides of macOS `/private` — PowerPoint answers `/tmp/x` for `/private/tmp/x`, the opposite of `realpath`.
 */
function equivalentPathForms(absolutePath: string): string[] {
  const forms = new Set<string>([absolutePath]);
  try {
    forms.add(realpathSync(absolutePath));
  } catch {
    // The document may already be gone; the spellings we have are still worth matching.
  }
  for (const form of [...forms]) forms.add(form.startsWith('/private/') ? form.slice('/private'.length) : `/private${form}`);
  return [...forms];
}

/**
 * Standalone cleanup for the timeout path, run in its own osascript process. It has no
 * pre-conversion snapshot to work from — the process that held it was killed — so it identifies our
 * document by full path, in every POSIX spelling the caller passes plus the HFS one Word reports,
 * and never quits anything. A document it cannot identify is reported, not guessed at.
 *
 * The paths it is given are those of *both* files: `save as` in Word and PowerPoint rebinds the
 * open document to the PDF it just wrote, so a timeout that struck after the save leaves a document
 * whose name and path are the output's. Matching only the input would find nothing there and leave
 * it open — which is exactly what makes the next run treat it as the user's forever.
 *
 * For an application whose documents have no path (Keynote, which imports a .pptx into an unsaved
 * document) the fallback is name + no file of its own. A document the user opened themselves has a
 * file, so it stays out of reach of this; only a same-named unsaved import is at risk, and the
 * alternative is leaving one of ours open in every timed-out run.
 */
function appleScriptTimeoutRecovery(automatedApplication: AutomatedApplication): string {
  const { applicationName, documentElement } = automatedApplication;
  // Without a path identity, an unsaved document bearing one of our names is all there is to go on.
  const identifiesOurDocument = automatedApplication.unsavedDocumentProperty
    ? '(acceptablePaths contains candidateIdentity) or ((documentNames contains candidateName) and (item candidateIndex of openDocumentsWithoutFile))'
    : 'acceptablePaths contains candidateIdentity';
  return `on run argumentList
	set documentNames to {item 1 of argumentList, item 2 of argumentList}
${appleScriptCollectAcceptablePaths(3, '\t')}
	set documentsClosed to 0
	if application "${applicationName}" is running then
		with timeout of ${APPLESCRIPT_CLEANUP_TIMEOUT_SECONDS} seconds
			repeat ${MAXIMUM_DOCUMENTS_CLOSED_PER_RUN} times
				set indexOfOurDocument to 0
				try
${appleScriptReadOpenDocuments(automatedApplication, '\t\t\t\t\t')}
					repeat with candidateIndex from 1 to (count of openDocumentNames)
						set candidateName to item candidateIndex of openDocumentNames
						set candidateIdentity to item candidateIndex of openDocumentIdentities
						if candidateIdentity is not "" and (${identifiesOurDocument}) then
							set indexOfOurDocument to candidateIndex
							exit repeat
						end if
					end repeat
					if indexOfOurDocument is not 0 then
						tell application "${applicationName}" to close ${documentElement} indexOfOurDocument saving no
						set documentsClosed to documentsClosed + 1
					end if
				end try
				if indexOfOurDocument is 0 then exit repeat
			end repeat
		end timeout
	end if
	return documentsClosed as text
end run`;
}

/**
 * One AppleScript per application: sample whether it was running before the tell block, snapshot
 * the open documents, convert under a raised Apple Event timeout, and clean up on both paths before
 * re-raising. `conversionStatements` run with `inputPath`, `outputPath` and `documentName` bound;
 * the fourth argument is the output's document name, because `save as` rebinds the document. Returns
 * how many same-named documents were left open for lack of proof they were ours.
 */
function appleScriptConverter(automatedApplication: AutomatedApplication, conversionStatements: string[]): string {
  const { applicationName } = automatedApplication;
  const conversionBody = conversionStatements.map((line) => `\t\t\t\t${line}`).join('\n');
  return `on run argumentList
	set inputPath to item 1 of argumentList
	set outputPath to item 2 of argumentList
	set documentName to item 3 of argumentList
	set namesWeMayClose to {documentName, item 4 of argumentList}
${appleScriptCollectAcceptablePaths(5, '\t')}
	set applicationWasAlreadyRunning to (application "${applicationName}" is running)
	set identitiesOpenBefore to {}
	set identitiesOpenBeforeAreKnown to false
	set documentsLeftOpen to 0
	try
		with timeout of ${AUTOMATION_APPLESCRIPT_TIMEOUT_SECONDS} seconds
${appleScriptReadOpenDocuments(automatedApplication, '\t\t\t')}
			set identitiesOpenBefore to openDocumentIdentities
			-- Only from here on can the cleanup tell our documents from the user's; before it, this
			-- run has opened nothing anyway.
			set identitiesOpenBeforeAreKnown to true
			tell application "${applicationName}"
${conversionBody}
			end tell
		end timeout
	on error errorDescription number errorNumber
${appleScriptCleanup(automatedApplication, '\t\t')}
		error errorDescription number errorNumber
	end try
${appleScriptCleanup(automatedApplication, '\t')}
	return documentsLeftOpen as text
end run`;
}

// `open` returns nothing, so the active presentation is checked by name: otherwise a failed open
// would leave the user's document active, and the script would close it.
const POWERPOINT_APPLESCRIPT = appleScriptConverter(POWERPOINT_APPLICATION, [
  'open (POSIX file inputPath)',
  'set openedPresentation to active presentation',
  'if (name of openedPresentation) is not documentName then error "opened " & (name of openedPresentation) & " instead of " & documentName',
  'save openedPresentation in (POSIX file outputPath) as save as PDF',
]);

// Keynote needs an `alias`: a plain `POSIX file` reports success and opens nothing. It refuses to
// export onto an existing file, so the caller clears the target first.
const KEYNOTE_APPLESCRIPT = appleScriptConverter(KEYNOTE_APPLICATION, [
  'set openedDocument to open ((POSIX file inputPath) as alias)',
  'export openedDocument to (POSIX file outputPath) as PDF',
]);

const WORD_APPLESCRIPT = appleScriptConverter(WORD_APPLICATION, [
  'open (POSIX file inputPath)',
  'set openedDocument to active document',
  'if (name of openedDocument) is not documentName then error "opened " & (name of openedDocument) & " instead of " & documentName',
  'save as openedDocument file name outputPath file format format PDF',
]);

const POWERPOINT_SAVE_AS_PDF = 32;
const WORD_SAVE_AS_PDF = 17;

// Read-only and window-less, so the source cannot change and focus is not stolen. Quit only when
// this script started the application.
function powerPointComScript(sourcePath: string, outputPdfPath: string): string {
  return `$ErrorActionPreference = 'Stop'
$applicationWasAlreadyRunning = [bool](Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)
$application = New-Object -ComObject PowerPoint.Application
$presentation = $application.Presentations.Open(${powerShellLiteral(sourcePath)}, $true, $false, $false)
try {
  $presentation.SaveAs(${powerShellLiteral(outputPdfPath)}, ${POWERPOINT_SAVE_AS_PDF})
} finally {
  $presentation.Close()
  if (-not $applicationWasAlreadyRunning) { $application.Quit() }
}`;
}

// Late-bound COM wants its arguments by reference, hence the [ref] casts.
function wordComScript(sourcePath: string, outputPdfPath: string): string {
  return `$ErrorActionPreference = 'Stop'
$applicationWasAlreadyRunning = [bool](Get-Process -Name WINWORD -ErrorAction SilentlyContinue)
$application = New-Object -ComObject Word.Application
$application.Visible = $false
$outputPath = ${powerShellLiteral(outputPdfPath)}
$document = $application.Documents.Open(${powerShellLiteral(sourcePath)}, $false, $true)
try {
  $document.SaveAs([ref]$outputPath, [ref]${WORD_SAVE_AS_PDF})
} finally {
  $document.Close([ref]$false)
  if (-not $applicationWasAlreadyRunning) { $application.Quit([ref]$false) }
}`;
}

const powerPointConverter: DocumentConverter = {
  name:        'powerpoint',
  label:       'Microsoft PowerPoint',
  isInstalled: () =>
    isInstalledCached('powerpoint', () => (IS_WINDOWS ? windowsComponentIsRegistered('PowerPoint.Application') : macApplicationIsInstalled('Microsoft PowerPoint.app'))),
  convert: async ({ sourcePath, outputPdfPath, relativeDocumentPath }) => {
    if (IS_WINDOWS) return runPowerShell(powerPointComScript(sourcePath, outputPdfPath), 'PowerPoint conversion to PDF');
    await runAppleScript(
      POWERPOINT_APPLICATION,
      POWERPOINT_APPLESCRIPT,
      {
        sourcePath, outputPdfPath, sourceDocumentName: documentFileName(relativeDocumentPath), outputDocumentName: basename(outputPdfPath) 
      },
      'PowerPoint conversion to PDF',
    );
  },
};

const keynoteConverter: DocumentConverter = {
  name:        'keynote',
  label:       'Keynote',
  isInstalled: () => !IS_WINDOWS && isInstalledCached('keynote', () => macApplicationIsInstalled('Keynote.app')),
  convert:     async ({ sourcePath, outputPdfPath, relativeDocumentPath }) => {
    await runAppleScript(
      KEYNOTE_APPLICATION,
      KEYNOTE_APPLESCRIPT,
      {
        sourcePath,
        outputPdfPath,
        sourceDocumentName: documentFileStem(relativeDocumentPath),
        outputDocumentName: documentFileStem(basename(outputPdfPath)),
      },
      'Keynote conversion to PDF',
    );
  },
};

const wordConverter: DocumentConverter = {
  name:        'word',
  label:       'Microsoft Word',
  isInstalled: () => isInstalledCached('word', () => (IS_WINDOWS ? windowsComponentIsRegistered('Word.Application') : macApplicationIsInstalled('Microsoft Word.app'))),
  convert:     async ({ sourcePath, outputPdfPath, relativeDocumentPath }) => {
    if (IS_WINDOWS) return runPowerShell(wordComScript(sourcePath, outputPdfPath), 'Word conversion to PDF');
    await runAppleScript(
      WORD_APPLICATION,
      WORD_APPLESCRIPT,
      {
        sourcePath, outputPdfPath, sourceDocumentName: documentFileName(relativeDocumentPath), outputDocumentName: basename(outputPdfPath) 
      },
      'Word conversion to PDF',
    );
  },
};

const sofficeConverter: DocumentConverter = {
  name:        'soffice',
  label:       'LibreOffice',
  isInstalled: () => isInstalledCached('soffice', () => findExecutable('soffice', sofficeCandidates()) !== null),
  convert:     async ({
    sourcePath, outputPdfPath, relativeDocumentPath, renderDirectory 
  }) => {
    const soffice = requireTool('soffice');
    // A private profile: with the default one, a running LibreOffice owns it and the conversion silently does nothing.
    const profileDirectory = LIBREOFFICE_PROFILE;
    mkdirSync(profileDirectory, { recursive: true });
    await runTool(
      [soffice, `-env:UserInstallation=${fileUrl(profileDirectory)}`, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', renderDirectory, sourcePath],
      'LibreOffice conversion to PDF',
    );
    // soffice names its output after the source stem; normalise to the name every converter produces.
    const producedPdf = join(renderDirectory, `${documentFileStem(relativeDocumentPath)}.pdf`);
    if (producedPdf !== outputPdfPath) {
      if (!(await Bun.file(producedPdf).exists()))
        throw new RenderError('LibreOffice reported success but produced no PDF — the document may be password-protected or corrupt.');
      await rename(producedPdf, outputPdfPath);
    }
  },
};

const PRESENTATION_EXTENSIONS = new Set(['.pptx', '.pptm', '.ppt']);
const TEXT_DOCUMENT_EXTENSIONS = new Set(['.docx', '.docm', '.doc']);

/**
 * LibreOffice leads on every platform and file type; the native office applications are the
 * fallback. Keynote exports native PowerPoint charts as empty plot areas, which reads as a finding
 * about the document, and the native applications need a GUI session and automation consent.
 * LibreOffice's cost is cosmetic (substituted fonts, U+2011 as a box); pin `render_converter` for
 * native typography. Spreadsheets have no native converter: Excel's export may cover only the
 * active sheet.
 */
function converterChainFor(extension: string): DocumentConverter[] {
  if (PRESENTATION_EXTENSIONS.has(extension)) {
    if (IS_WINDOWS) return [sofficeConverter, powerPointConverter];
    if (process.platform === 'darwin') return [sofficeConverter, powerPointConverter, keynoteConverter];
  }
  if (TEXT_DOCUMENT_EXTENSIONS.has(extension) && (IS_WINDOWS || process.platform === 'darwin')) return [sofficeConverter, wordConverter];
  return [sofficeConverter];
}

/** Read at conversion time, so a corpus that never converts is not stopped by a bad value. */
function configuredConverterPin(): ConverterPin {
  const configured = (CORPUS_CONFIG.render_converter ?? 'auto').trim().toLowerCase();
  if (!(CONVERTER_PINS as readonly string[]).includes(configured))
    throw new RenderError(`render_converter is "${CORPUS_CONFIG.render_converter}" in .vkb/config.json — valid values are: ${CONVERTER_PINS.join(', ')}.`);
  return configured as ConverterPin;
}

/** A pin applies only to the file types its converter handles; other types keep the normal chain. */
function selectConverters(extension: string): DocumentConverter[] {
  const chain = converterChainFor(extension);
  const pin = configuredConverterPin();
  const pinnedConverter = chain.filter((converter) => converter.name === pin);
  return pinnedConverter.length ? pinnedConverter : chain;
}

/** macOS refused the automation, which is permanent until the user changes it, so it gets its own instruction. */
function isAutomationConsentDenied(reason: string): boolean {
  // The numeric codes first: osascript localizes the message but prints -1743/-1728 as digits.
  return /-1743\b/.test(reason) || /-1728\b/.test(reason) || /not (?:authorized|allowed) to send apple events/i.test(reason);
}

function shortReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const lines = message
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  // Line 1 is this module's own header; line 2 is the tool's stderr.
  const chosen = (lines.length > 1 ? lines[1] : lines[0]) ?? 'unknown error';
  const withoutNoise = chosen.replace(/^[^:]*:\d+:\d+:\s*/, '').replace(/^execution error:\s*/i, '');
  return withoutNoise.length > 160 ? `${withoutNoise.slice(0, 159)}…` : withoutNoise;
}

export function renderDirectoryFor(relativeDocumentPath: string): string {
  return join(extractionFolderFor(relativeDocumentPath), PAGES_DIRECTORY_BASENAME);
}

const PAGE_FILE = /^page-(\d+)\.png$/;

/** No mtime is read: whether the pages are current is the cache manifest's `sourceSha256` to answer. */
async function existingPages(renderDirectory: string): Promise<{ page: number; file: string }[]> {
  let entries: string[];
  try {
    entries = await readdir(renderDirectory);
  } catch {
    return [];
  }
  const pages = [];
  for (const entry of entries) {
    const match = entry.match(PAGE_FILE);
    if (!match) continue;
    const file = join(renderDirectory, entry);
    pages.push({ page: Number(match[1]), file });
  }
  return pages.sort((left, right) => left.page - right.page);
}

// How long pipes are still read after the tool exits: a grandchild it left behind may never release them.
const PIPE_DRAIN_GRACE_MILLISECONDS = 2_000;

/**
 * Reading must start before the process is waited on, or a chatty tool blocks on a full pipe and
 * never exits; waiting for EOF must be abandonable, hence `finished` and `stopReading`.
 */
function drainPipe(stream: ReadableStream<Uint8Array>): { finished: Promise<void>; stopReading: () => void; collectedText: () => string } {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  let stopped = false;
  const finished = (async () => {
    try {
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
    } catch {
    }
  })();
  return {
    finished,
    stopReading: () => {
      stopped = true;
      reader.cancel().catch(() => {});
    },
    collectedText: () => {
      const decoder = new TextDecoder();
      return chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
    },
  };
}

async function runTool(command: string[], description: string, options: { timeoutMilliseconds?: number } = {}): Promise<string> {
  const timeoutMilliseconds = options.timeoutMilliseconds ?? CONVERSION_TIMEOUT_MILLISECONDS;
  const toolProcess = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' });
  const standardOutputPipe = drainPipe(toolProcess.stdout);
  const standardErrorPipe = drainPipe(toolProcess.stderr);
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    // SIGKILL: osascript waiting on an application's modal dialog ignores a polite signal.
    toolProcess.kill('SIGKILL');
  }, timeoutMilliseconds);
  // The deadline is on the process, not its output: `oosplash` inherits soffice's pipes and survives
  // the kill, so waiting for EOF would hand the timeout back to the tool.
  const exitCode = await toolProcess.exited;
  clearTimeout(timeout);
  // Cleared, not left to expire: a pending timer keeps the process alive.
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const graceElapsed = new Promise<void>((resolveGrace) => {
    graceTimer = setTimeout(resolveGrace, PIPE_DRAIN_GRACE_MILLISECONDS);
  });
  await Promise.race([Promise.all([standardOutputPipe.finished, standardErrorPipe.finished]), graceElapsed]);
  clearTimeout(graceTimer);
  standardOutputPipe.stopReading();
  standardErrorPipe.stopReading();
  const standardOutput = standardOutputPipe.collectedText();
  const standardError = standardErrorPipe.collectedText();
  if (timedOut) throw new ToolTimeoutError(`${description} timed out after ${Math.round(timeoutMilliseconds / 1000)}s.`);
  if (exitCode !== 0) {
    throw new RenderError(
      `${description} failed (exit ${exitCode})${standardError.trim() ? `:\n  ${standardError.trim().split('\n').slice(0, 5).join('\n  ')}` : '.'}`,
    );
  }
  return standardOutput;
}

/**
 * Page count as poppler reads it. Also the readability test: a converter that exits 0 after writing
 * a truncated file produces something `pdfinfo` refuses.
 */
type PdfInspection = { status: 'ok'; pageCount: number } | { status: 'unreadable' } | { status: 'no-inspector' };

let pdfinfoLookup: { executable: string | null } | null = null;

function findPdfinfo(): string | null {
  if (!pdfinfoLookup) {
    const pdftoppm = findExecutable('pdftoppm');
    pdfinfoLookup = { executable: findExecutable('pdfinfo', pdftoppm ? [join(dirname(pdftoppm), IS_WINDOWS ? 'pdfinfo.exe' : 'pdfinfo')] : []) };
  }
  return pdfinfoLookup.executable;
}

const PDFINFO_TIMEOUT_MILLISECONDS = 30_000;

async function inspectPdf(pdfPath: string): Promise<PdfInspection> {
  const pdfinfo = findPdfinfo();
  if (!pdfinfo) return { status: 'no-inspector' };
  let output: string;
  try {
    output = await runTool([pdfinfo, pdfPath], 'pdfinfo', { timeoutMilliseconds: PDFINFO_TIMEOUT_MILLISECONDS });
  } catch {
    return { status: 'unreadable' };
  }
  const pageCount = Number(output.match(/^Pages:\s+(\d+)/m)?.[1]);
  if (!Number.isInteger(pageCount) || pageCount < 1) return { status: 'unreadable' };
  return { status: 'ok', pageCount };
}

/**
 * Exit code 0 is not a usable PDF: a repair dialog or a kill mid-write leaves a truncated file behind.
 * Throwing inside the converter loop makes the chain fall through to the next converter.
 */
async function assertUsablePdf(pdfPath: string, converterLabel: string): Promise<void> {
  const producedFile = await stat(pdfPath).catch(() => null);
  const damaged = `${converterLabel} reported success but produced`;
  const cause = 'the document may be password-protected, corrupt, or waiting on a dialog';
  if (!producedFile) throw new RenderError(`${damaged} no PDF — ${cause}.`);
  if (producedFile.size === 0) throw new RenderError(`${damaged} an empty PDF — ${cause}.`);
  if ((await inspectPdf(pdfPath)).status === 'unreadable') throw new RenderError(`${damaged} a PDF that cannot be read — ${cause}.`);
}

/** Kept in one place: the cache check and the conversion must agree. */
function convertedPdfPathIn(renderDirectory: string): string {
  return join(renderDirectory, 'source.pdf');
}

/** The source itself for a PDF, the converted file otherwise; must exist on the cache-hit path too. */
function renderedPdfPathFor(relativeDocumentPath: string, sourcePath: string, renderDirectory: string): string {
  return extname(relativeDocumentPath).toLowerCase() === '.pdf' ? sourcePath : convertedPdfPathIn(renderDirectory);
}

/**
 * Written next to the pages. The expected count lets a cache hit require every page, which a
 * single-page render would otherwise fake. Freshness is the source's SHA-256, never its mtime: the
 * mirror preserves mtimes over changed bytes.
 */
interface RenderCacheManifest {
  expectedPageCount: number;
  sourceSha256:      string;
  /** Another DPI than the corpus now asks for is re-rasterised from the kept PDF. */
  dpi:               number;
}

const RENDER_CACHE_MANIFEST_FILE = 'pages.json';

async function sourceFingerprint(sourcePath: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(await Bun.file(sourcePath).arrayBuffer());
  return hasher.digest('hex');
}

async function readRenderCacheManifest(renderDirectory: string): Promise<RenderCacheManifest | null> {
  try {
    const parsed = (await Bun.file(join(renderDirectory, RENDER_CACHE_MANIFEST_FILE)).json()) as Partial<RenderCacheManifest>;
    // No document has zero pages; accepting 0 would make an empty directory a cache hit.
    if (!Number.isInteger(parsed.expectedPageCount) || (parsed.expectedPageCount as number) < 1) return null;
    // A manifest with no hash is refused rather than trusted.
    if (typeof parsed.sourceSha256 !== 'string' || !parsed.sourceSha256) return null;
    const dpi = Number.isInteger(parsed.dpi) && (parsed.dpi as number) > 0 ? (parsed.dpi as number) : LEGACY_RENDER_DPI;
    return { expectedPageCount: parsed.expectedPageCount as number, sourceSha256: parsed.sourceSha256, dpi };
  } catch {
    return null; // absent, unreadable or written by an older version: re-render rather than guess
  }
}

async function writeRenderCacheManifest(renderDirectory: string, manifest: RenderCacheManifest): Promise<void> {
  await Bun.write(join(renderDirectory, RENDER_CACHE_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** PDFs are used as they are: re-converting one would re-lay it out. */
async function ensurePdf(
  relativeDocumentPath: string,
  sourcePath: string,
  renderDirectory: string,
  cacheDescribesThisSource: boolean,
): Promise<{ pdfPath: string; converter: string }> {
  const extension = extname(relativeDocumentPath).toLowerCase();
  if (extension === '.pdf') return { pdfPath: sourcePath, converter: CONVERTER_PDF_PASSTHROUGH };
  // `renderDocument` has already refused every non-office extension through `isRenderableDocumentPath`.

  const convertedPdf = convertedPdfPathIn(renderDirectory);
  const cachedPdf = await stat(convertedPdf).catch(() => null);
  // Reusable exactly when the cache manifest vouches for this document's bytes, never by mtime.
  if (cachedPdf && cacheDescribesThisSource) {
    // A conversion interrupted mid-write leaves a truncated PDF that would otherwise be reused forever.
    try {
      await assertUsablePdf(convertedPdf, 'the cached conversion');
      return { pdfPath: convertedPdf, converter: CONVERTER_CACHED };
    } catch {
      console.log('  · the cached PDF of this document cannot be read (an interrupted conversion) — converting it again.');
      await rm(convertedPdf, { force: true });
    }
  }

  const selectedConverters = selectConverters(extension);
  const availableConverters = selectedConverters.filter((converter) => converter.isInstalled());
  const request: ConversionRequest = {
    sourcePath, outputPdfPath: convertedPdf, relativeDocumentPath, renderDirectory 
  };

  let lastError: unknown = null;
  for (const [position, converter] of availableConverters.entries()) {
    // A half-written PDF from the previous attempt must not pass as this one's; Keynote also refuses an existing target.
    await rm(convertedPdf, { force: true });
    try {
      await converter.convert(request);
      await assertUsablePdf(convertedPdf, converter.label);
      return { pdfPath: convertedPdf, converter: converter.label };
    } catch (error) {
      lastError = error;
      const reason = error instanceof Error ? error.message : String(error);
      if (isAutomationConsentDenied(reason))
        console.log(`  · macOS is blocking automation of ${converter.label} — allow this terminal to control it in System Settings → Privacy & Security → Automation.`);
      const nextConverter = availableConverters[position + 1];
      if (nextConverter) console.log(`  · ${converter.label} could not convert it: ${shortReason(error)} — trying ${nextConverter.label}.`);
    }
  }
  await rm(convertedPdf, { force: true });

  // LibreOffice is the preferred converter, so its absence is worth naming — but only when the selected chain included it.
  const libreOfficeSelectedButMissing = selectedConverters.some(
    (converter) => converter.name === 'soffice' && !converter.isInstalled(),
  );
  const installLine = libreOfficeSelectedButMissing
    ? `\n  Install LibreOffice — vkb's preferred converter, and the only one that needs no office application:  ${installHint('soffice')}`
    : '';
  const failureLine = lastError ? `\n  ${lastError instanceof Error ? lastError.message : String(lastError)}` : '\n  None of the converters for this file type is installed.';
  // No converter attempted the document: the machine cannot render, so a batch caller should stop.
  const ConversionFailure = lastError === null ? MissingRenderToolError : RenderError;
  throw new ConversionFailure(`could not convert ${relativeDocumentPath} to PDF.${failureLine}${installLine}`);
}

/** Render a document's pages to PNG through the cache; with `page`, only that page is rendered and checked. */
export async function renderDocument(requestedDocumentPath: string, options: { page?: number } = {}): Promise<RenderResult> {
  if (options.page !== undefined && (!Number.isInteger(options.page) || options.page < 1)) throw new RenderError(`page numbers start at 1, got ${options.page}.`);
  const lookup = await lookUpWorkingCopyDocument(requestedDocumentPath);
  const relativePathHint = '\n  Paths are relative to the copy, e.g. "Category/Document.pptx".';
  if (lookup.outcome === 'outside') throw new RenderError(`refusing to render "${requestedDocumentPath}": it points outside the working copy.${relativePathHint}`);
  if (lookup.outcome === 'missing') throw new RenderError(`not in the working copy: ${requestedDocumentPath}${relativePathHint} Run \`vkb sync\` if it is new.`);
  if (lookup.outcome === 'spelled-differently') {
    throw new RenderError(`not in the working copy: ${requestedDocumentPath}\n  The working copy spells it "${lookup.documentPath}" — a path is matched exactly, case included.`);
  }
  if (lookup.outcome === 'folder') throw new RenderError(`not a document: ${requestedDocumentPath} is a directory.`);
  const { documentPath: relativeDocumentPath, sourcePath, extractionFolder } = lookup;
  const renderDirectory = join(extractionFolder, PAGES_DIRECTORY_BASENAME);
  // Before the cache is read, `pdftoppm` is looked for, or `pages/` is created.
  if (!isRenderableDocumentPath(relativeDocumentPath)) throw new RenderError(unrenderableFormatMessage(relativeDocumentPath));

  const cachedPages = await existingPages(renderDirectory);
  const cacheManifest = await readRenderCacheManifest(renderDirectory);
  // The hash is read only when there is a manifest to compare it with.
  const sourceSha256 = cacheManifest === null ? null : await sourceFingerprint(sourcePath);
  const cacheDescribesThisSource = cacheManifest !== null && cacheManifest.sourceSha256 === sourceSha256;
  // Two questions: is the PDF this document's (the hash, reused by `ensurePdf`), and are the pages
  // at the resolution the corpus now asks for.
  const renderDpi = configuredRenderDpi();
  const cachedPagesAreCurrent = cacheDescribesThisSource && cacheManifest!.dpi === renderDpi;
  const cachedResult = (pages: { page: number; file: string }[]): RenderResult => ({
    documentPath: relativeDocumentPath,
    pdfPath:      renderedPdfPathFor(relativeDocumentPath, sourcePath, renderDirectory),
    pages,
    fromCache:    true,
    converter:    CONVERTER_CACHED,
  });
  if (options.page !== undefined) {
    const cachedPage = cachedPages.find((page) => page.page === options.page);
    if (cachedPagesAreCurrent && cachedPage) return cachedResult([{ page: cachedPage.page, file: cachedPage.file }]);
  } else if (cachedPagesAreCurrent && cachedPages.length >= 1 && cachedPages.length === cacheManifest!.expectedPageCount) {
    return cachedResult(cachedPages.map((page) => ({ page: page.page, file: page.file })));
  }

  const pdftoppm = requireTool('pdftoppm');
  mkdirSync(renderDirectory, { recursive: true });
  const { pdfPath, converter } = await ensurePdf(relativeDocumentPath, sourcePath, renderDirectory, cacheDescribesThisSource);
  const renderedSha256 = sourceSha256 ?? (await sourceFingerprint(sourcePath));

  // Pages not vouched for by a current manifest must go even on a single-page render: the manifest it
  // writes would otherwise make them read as current on the next full render.
  if (!cachedPagesAreCurrent) {
    for (const cachedPage of cachedPages) await rm(cachedPage.file, { force: true });
  }

  if (options.page !== undefined) {
    const pageNumber = options.page;
    // -singlefile makes pdftoppm write exactly the name given.
    const outputPrefix = join(renderDirectory, `page-${pageNumber}`);
    await runTool([pdftoppm, '-png', '-r', String(renderDpi), '-f', String(pageNumber), '-l', String(pageNumber), '-singlefile', pdfPath, outputPrefix], 'pdftoppm');
    const pageFile = `${outputPrefix}.png`;
    if (!(await Bun.file(pageFile).exists())) throw new RenderError(`page ${pageNumber} does not exist in ${relativeDocumentPath}.`);
    // The manifest records the document's true length, so a later full render sees the directory is incomplete.
    const inspection = await inspectPdf(pdfPath);
    if (inspection.status === 'ok') await writeRenderCacheManifest(renderDirectory, { expectedPageCount: inspection.pageCount, sourceSha256: renderedSha256, dpi: renderDpi });
    else if (!cacheDescribesThisSource) await rm(join(renderDirectory, RENDER_CACHE_MANIFEST_FILE), { force: true });
    return {
      documentPath: relativeDocumentPath, pdfPath, pages: [{ page: pageNumber, file: pageFile }], fromCache: false, converter 
    };
  }

  // A shorter new version would otherwise leave pages it no longer has.
  for (const cachedPage of cachedPages) await rm(cachedPage.file, { force: true });
  await runTool([pdftoppm, '-png', '-r', String(renderDpi), pdfPath, join(renderDirectory, 'page')], 'pdftoppm');
  // pdftoppm zero-pads to the page count's width; one predictable name per page.
  for (const entry of await readdir(renderDirectory)) {
    const match = entry.match(/^page-0*(\d+)\.png$/);
    if (match && entry !== `page-${match[1]}.png`) await rename(join(renderDirectory, entry), join(renderDirectory, `page-${match[1]}.png`));
  }
  const pages = await existingPages(renderDirectory);
  if (!pages.length) throw new RenderError(`pdftoppm produced no pages for ${relativeDocumentPath}.`);
  await writeRenderCacheManifest(renderDirectory, { expectedPageCount: pages.length, sourceSha256: renderedSha256, dpi: renderDpi });
  return {
    documentPath: relativeDocumentPath, pdfPath, pages: pages.map((page) => ({ page: page.page, file: page.file })), fromCache: false, converter 
  };
}

export function displayPath(absolutePath: string): string {
  return toPosixPath(relative(WORK_ROOT, absolutePath));
}
