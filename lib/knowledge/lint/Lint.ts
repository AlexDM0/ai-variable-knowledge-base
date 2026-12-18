/**
 * Card linting: every anchor a card cites must be one `vkb search` could return for one of its
 * sources, plus rules comparing a card with the manifest.
 *
 * Severity follows who created the state: a stub or an adopted stamp is written only by vkb, so it is
 * always an error; a card trailing its document is an error only inside the pending batch.
 */
import { relative }                                                         from 'path';
import { createAnchorUniverseCache, namesAKnownSheet, type AnchorUniverse } from '../../content/extraction/Anchors';
import { readExtractionSidecar }                                            from '../../content/extraction/ExtractionMeta';
import { authoredReadingOf, isImageDocument }                               from '../../content/extraction/ImageReading';
import { deletedDocumentsOf, loadManifest, versionByDocument }              from '../../corpus/Manifest';
import { loadSourceLabels, type SourceLabels }                              from '../../corpus/SourceLabels';
import { cardRestsOnlyOnIgnoredDocuments }                                  from '../../corpus/label/LabelEnforcement';
import { walkExtractionFolders }                                            from '../../platform/ExtractionLayout';
import { SUMMARIES }                                                        from '../../platform/Paths';
import { toPosixPath }                                                      from '../../platform/Platform';
import { ADOPTED_SOURCE_VERSION }                                           from '../card/Card';
import { numberedAnchorCitationsIn }                                        from '../card/CardAnchorCitations';
import { walkCards }                                                        from '../card/CardFiles';
import { loadCard }                                                         from '../card/CardIo';
import { renderCardMarkdown }                                               from '../card/CardRender';
import { isStubCard, withoutImageReferences, type CardDocument }            from '../card/CardSchema';
import { sortFindings, type Finding }                                       from './FindingUtil';

/**
 * Deliberately conservative: "sheet" and "tabblad" are ordinary nouns in card prose, so only a
 * delimited name or a single capitalized/numeric token (which covers "Sheet1") counts as a citation.
 */
const SHEET_CITATION = /\b(?:sheet|tabblad)s?\s*:?\s*(?:[*`"'“]+([^*`"'”\n]{1,40})[*`"'”]+|([A-Z][\w&/-]*|\d+)\b((?:\s+[\w&/.-]+){0,4}))/g;

/** Every extracted document by full path and by basename, so a card may cite a document it names in passing. */
async function buildDocumentIndex(): Promise<Map<string, string>> {
  const documentByName = new Map<string, string>();

  for (const { relativeDocumentPath } of walkExtractionFolders()) {
    documentByName.set(relativeDocumentPath.toLowerCase(), relativeDocumentPath);
    const baseName = relativeDocumentPath.split('/').pop();
    // Basenames are not unique across the corpus; first one wins, and a full path always does.
    if (baseName && !documentByName.has(baseName.toLowerCase())) documentByName.set(baseName.toLowerCase(), relativeDocumentPath);
  }
  return documentByName;
}

/**
 * Tracks `DOCUMENT_TYPE_BY_EXTENSION` minus `.txt`/`.md` (which would match prose), not what extracts:
 * an unrecognised mention gets its citations checked against the card's own source instead.
 * Longest alternative first, so `.docx` is never read as `.doc` plus a stray `x`.
 */
const DOCUMENT_EXTENSIONS = 'pptx|pptm|docx|docm|doc|pdf|xlsx|xlsm|csv|msg|eml|loop|png|jpe?g';
const DOCUMENT_EXTENSION = new RegExp(`\\.(?:${DOCUMENT_EXTENSIONS})\\b`, 'gi');
/**
 * A version-archive suffix right after a document mention (`/previous.v<N>`, or the older `.v<N>`):
 * such a mention must not resolve to the live document and certify an anchor against the wrong version.
 */
const VERSION_ARCHIVE_SUFFIX = /^(?:\/previous)?\.v\d+\b/i;
const VERSION_ARCHIVE_MENTION = new RegExp(`[^\\s\`"'*(<]+\\.(?:${DOCUMENT_EXTENSIONS})(?:/previous)?\\.v\\d+\\b`, 'gi');
/** Corpus paths and filenames are full of spaces, so a mention cannot be matched by one token. */
const LONGEST_MENTION_CHARS = 160;

/**
 * Documents named on one line, resolved against the corpus by longest matching path or filename.
 * `external` counts filenames that are clearly documents but are not in this corpus (a deck linked
 * from an e-mail, say): their anchors cannot be checked, so they must not be asserted as broken.
 */
function documentsMentionedOn(line: string, documentIndex: Map<string, string>): { inCorpus: string[]; external: number } {
  const inCorpus: string[] = [];
  let external = 0;
  for (const extensionMatch of line.matchAll(DOCUMENT_EXTENSION)) {
    const mentionEnd = extensionMatch.index + extensionMatch[0].length;
    // A version archive names no document in this corpus, so its anchors go unchecked.
    if (VERSION_ARCHIVE_SUFFIX.test(line.slice(mentionEnd))) {
      external++;
      continue;
    }
    let resolved: string | undefined;
    for (let mentionStart = Math.max(0, mentionEnd - LONGEST_MENTION_CHARS); mentionStart < mentionEnd && !resolved; mentionStart++) {
      resolved = documentIndex.get(line.slice(mentionStart, mentionEnd).toLowerCase());
    }
    if (resolved) inCorpus.push(resolved);
    else external++;
  }
  return { inCorpus, external };
}

/**
 * Phrases whose subject is the machinery rather than the document. Phrase-level on purpose: stems and
 * looser phrases also match legitimate document content, and every hit is a warning a human must judge.
 */
const PROCESS_TRACE_PHRASES: readonly RegExp[] = [
  // Retired commands stay: an older card can still quote one.
  /\bvkb (?:sync|new|card|search|acronym|glossary|doc|extract|render|context|diff|lint|status|config|source|index|update|open|dashboard|label|copilot)\b/,
  /ge[ëe]xtraheerde tekst/i,
  /tekstextractie/i,
  /\bdeze kaart\b/i,
  /\bde werkkopie\b/i,
  /gerenderde pagina/i,
];

/** A fixed list, so a retired field is never read; `quality.basis` is stored and deliberately unused. */
function proseFieldsOf(card: CardDocument): [string, string][] {
  const proseByLocation: [string, string][] = [];
  const collect = (location: string, value: unknown) => {
    if (typeof value === 'string' && value) proseByLocation.push([location, value]);
  };
  collect('purpose', card.purpose);
  collect('keyPoints', card.keyPoints);
  collect('status.text', card.status?.text);
  collect('confidential.text', card.confidential?.text);
  collect('date.text', card.date?.text);
  return proseByLocation;
}

/** One warning per field rather than per match: the reader repairs a field as a whole. */
function lintProcessTraces(card: CardDocument, cardSubject: string): Finding[] {
  const findings: Finding[] = [];
  for (const [location, text] of proseFieldsOf(card)) {
    // Safe to quote: every phrase is fixed with no wildcard, so the match is never free prose.
    const quoted = PROCESS_TRACE_PHRASES.map((phrase) => phrase.exec(text)?.[0]).filter((matched): matched is string => matched !== undefined);
    if (quoted.length === 0) continue;
    findings.push({
      subject:  cardSubject,
      severity: 'warning',
      rule:     'process-trace',
      message:
        `${location} reads ${quoted.map((matched) => `"${matched}"`).join(', ')} — card prose states facts about the document, ` +
        'never how the card was produced or checked. Rewrite it document-side ("valt aan het document niet af te lezen", ' +
        'not "is uit de extractie niet vast te stellen"), or leave it when the words are the document\'s own.',
    });
  }
  return findings;
}

/** Checked on the prose directly, because the anchor loops only see a mention once a cited number overflows the card's own sources. */
function lintVersionArchiveCitations(card: CardDocument, cardSubject: string): Finding[] {
  const findings: Finding[] = [];
  for (const [location, text] of proseFieldsOf(card)) {
    const cited = [...new Set([...text.matchAll(VERSION_ARCHIVE_MENTION)].map((match) => match[0]))];
    if (cited.length === 0) continue;
    // Counted, never quoted: findings reach every agent running `vkb lint`, card prose only its writer.
    const citedArchives = cited.length === 1 ? 'a version archive' : `${cited.length} version archives`;
    findings.push({
      subject:  cardSubject,
      severity: 'warning',
      rule:     'cites-version-archive',
      message:
        `${location} cites ${citedArchives} (a path ending in \`.v<N>\` or \`/previous.v<N>\`) — a version archive is an earlier extraction, ` +
        'not a document: no such path exists in the corpus, so nothing can be cited from it. Cite the document itself, ' +
        'as it reads now (`vkb diff` reports what changed per slide/page).',
    });
  }
  return findings;
}

/**
 * An authored image reading that is `partial` or `none` silently becomes "what the image says".
 * A warning only: a partial read is often the honest, final answer.
 */
async function lintIncompleteReadings(cardSubject: string, sources: string[]): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const source of sources) {
    if (!isImageDocument(source)) continue;
    const reading = authoredReadingOf(await readExtractionSidecar(source));
    if (!reading || reading.legibility === 'full') continue;
    findings.push({
      subject:  cardSubject,
      severity: 'warning',
      rule:     'reading-incomplete',
      message:
        `rests on an authored reading of ${source} whose legibility is \`${reading.legibility}\` — the extraction does not ` +
        'cover the whole image, so anything the card says about the uncovered part rests on nothing. Check what the reading ' +
        `marks as illegible against the image itself${reading.legibility === 'none' ? ', which nothing has read yet' : ''}.`,
    });
  }
  return findings;
}

function lintCardVersion(
  card: CardDocument,
  cardSubject: string,
  sources: string[],
  versionOfDocument: Map<string, number>,
  deletedDocuments: Set<string>,
  pendingDocuments: Set<string> | undefined,
): Finding[] {
  const findings: Finding[] = [];
  const isPending = sources.some((source) => pendingDocuments?.has(source.normalize('NFC')));

  // Checked first and alone: every other rule asks for work against the document, which cannot be
  // done for a deleted one (`vkb card fill --restamp` refuses), so they would block the checkpoint forever.
  const deletedSourceCount = sources.filter((source) => deletedDocuments.has(source.normalize('NFC'))).length;
  const activeSourceCount = sources.filter((source) => versionOfDocument.has(source.normalize('NFC')) && !deletedDocuments.has(source.normalize('NFC'))).length;
  if (deletedSourceCount > 0 && activeSourceCount === 0) {
    findings.push({
      subject:  cardSubject,
      severity: 'warning',
      rule:     'source-deleted',
      message:
        `its source document${sources.length > 1 ? 's are' : ' is'} no longer in the corpus, so nothing can ever re-check this card, ` +
        'and search no longer serves it. `vkb sync` keeps a card that holds prose until the review checkpoint when the ' +
        'deletion happened since the last one, for `vkb card move` to adopt, and removes it on the first run after `vkb new --done` — ' +
        'unless that document\'s content is still in the working copy under a name no card of this corpus reads, which `vkb sync` ' +
        'keeps and names on every run until a person settles the pair, so this warning can stand indefinitely',
    });
    return findings;
  }

  // Corpus-wide, not scoped to the pending batch: only `vkb sync` writes a stub, so none is ever legitimate.
  if (isStubCard(card)) {
    findings.push({
      subject:  cardSubject,
      severity: 'error',
      rule:     'card-is-stub',
      message:  'unfilled scaffold — write the prose fields (read the extraction; the tool only filled the metadata)',
    });
  }

  const stampedVersion = card.sourceVersion === 'adopted' ? ADOPTED_SOURCE_VERSION : card.sourceVersion;

  if (card.sourceVersion === 'adopted') {
    findings.push({
      subject:  cardSubject,
      severity: 'error',
      rule:     'card-adopted',
      message:
        'adopted by `vkb card move` for a document it was not written against — re-read it against the current extraction, ' +
        'correct purpose and keyPoints, then `vkb card fill --restamp`',
    });
  }

  const sourceVersions = sources.map((source) => versionOfDocument.get(source.normalize('NFC')) ?? 0);
  const highestSourceVersion = Math.max(0, ...sourceVersions);
  if (highestSourceVersion === 0) return findings;

  // An adopted card states no usable version; `card-adopted` above is what blocks the checkpoint.
  const numericStampedVersion = typeof stampedVersion === 'number' && stampedVersion !== ADOPTED_SOURCE_VERSION ? stampedVersion : null;
  if (numericStampedVersion !== null && numericStampedVersion < highestSourceVersion) {
    findings.push({
      subject:  cardSubject,
      severity: isPending ? 'error' : 'warning',
      rule:     'card-stale',
      message:  `written against source version v${numericStampedVersion}, but the document is at v${highestSourceVersion} — ` +
        `re-check it against the current extraction${isPending ? ' and update the stamp' : ''}`,
    });
  }
  return findings;
}

async function lintOneCard(
  cardPath: string,
  cardSubject: string,
  documentIndex: Map<string, string>,
  resolveUniverse: (relativeDocumentPath: string) => Promise<AnchorUniverse | null>,
  versionOfDocument: Map<string, number>,
  deletedDocuments: Set<string>,
  pendingDocuments: Set<string> | undefined,
  sourceLabels: SourceLabels,
  cardsClaimingSource: Map<string, string[]>,
): Promise<Finding[] | null> {
  let card: CardDocument;
  try {
    card = await loadCard(cardPath);
  } catch (error) {
    return [{
      subject: cardSubject, severity: 'error', rule: 'card-unreadable', message: (error as Error).message 
    }];
  }
  // Scanned as rendered prose, without legacy `[image: …]` ids and without the quality basis, whose
  // numbers are complaints about the document rather than citations and would raise false errors.
  const markdown = withoutImageReferences(renderCardMarkdown(card, { includeQuality: false }));
  // Null rather than no findings: the caller does not count a card this run declined to read.
  if (cardRestsOnlyOnIgnoredDocuments(card, sourceLabels)) return null;
  const cardOnlyFindings = [
    ...lintProcessTraces(card, cardSubject),
    ...lintVersionArchiveCitations(card, cardSubject),
  ];
  const { sources } = card;
  // Recorded only for cards actually linted, so an ignored card never counts as a duplicate.
  for (const source of sources) {
    const claimants = cardsClaimingSource.get(source.normalize('NFC'));
    if (claimants) claimants.push(cardSubject);
    else cardsClaimingSource.set(source.normalize('NFC'), [cardSubject]);
  }
  if (sources.length === 0) return cardOnlyFindings;
  const versionFindings = lintCardVersion(card, cardSubject, sources, versionOfDocument, deletedDocuments, pendingDocuments);

  const lineOf = (offset: number) => markdown.slice(markdown.lastIndexOf('\n', offset) + 1, (markdown.indexOf('\n', offset) + 1 || markdown.length + 1) - 1);
  const supportedByNamedDocument = async (offset: number, supports: (universe: AnchorUniverse) => boolean): Promise<'supported' | 'external' | 'none'> => {
    const { inCorpus, external } = documentsMentionedOn(lineOf(offset), documentIndex);
    for (const relativeDocumentPath of inCorpus) {
      const universe = await resolveUniverse(relativeDocumentPath);
      if (universe && supports(universe)) return 'supported';
    }
    return external > 0 ? 'external' : 'none';
  };

  const findings: Finding[] = [...versionFindings, ...cardOnlyFindings, ...(await lintIncompleteReadings(cardSubject, sources))];
  const universes: AnchorUniverse[] = [];
  for (const source of sources) {
    const universe = await resolveUniverse(source);
    if (universe) universes.push(universe);
    else findings.push({
      subject: cardSubject, severity: 'warning', rule: 'missing-extraction', message: `source has no extraction: ${source}` 
    });
  }
  if (universes.length === 0) return findings;

  // Satisfied when ANY source supports a citation. The ceiling is per unit, or a 120-page report
  // would vouch for "slide 60" of a 24-slide deck bundled with it.
  const highestByUnit = new Map<string, number>();
  for (const universe of universes) {
    if (!universe.numberedUnit) continue;
    highestByUnit.set(universe.numberedUnit, Math.max(highestByUnit.get(universe.numberedUnit) ?? 0, universe.highestNumber));
  }
  const highestNumber = Math.max(0, ...highestByUnit.values());
  const numberedUnits = [...highestByUnit.keys()];
  const sheetNames = [...new Set(universes.flatMap((universe) => universe.sheetNames))];

  const alreadyReported = new Set<string>();
  for (const citedAnchor of numberedAnchorCitationsIn(markdown)) {
    const citedUnit = citedAnchor.unit;
    // A range ("slides 3-7") is checked on its highest number.
    const citedNumber = citedAnchor.highestNumber;
    const citation = citedAnchor.citedText;
    if (alreadyReported.has(`${citedUnit}:${citedNumber}`)) continue;
    alreadyReported.add(`${citedUnit}:${citedNumber}`);

    const carriesCitedNumber = (universe: AnchorUniverse) => universe.numberedUnit === citedUnit && universe.highestNumber >= citedNumber;
    // Falls back to the overall ceiling so a slide deck distributed as PDF stays a wording note.
    const highestOfCitedUnit = highestByUnit.get(citedUnit) ?? 0;
    const applicableCeiling = highestOfCitedUnit > 0 ? highestOfCitedUnit : highestNumber;
    if (applicableCeiling === 0 || citedNumber > applicableCeiling) {
      const elsewhere = await supportedByNamedDocument(citedAnchor.startOffset, carriesCitedNumber);
      if (elsewhere === 'supported') continue;
      if (elsewhere === 'external') {
        findings.push({
          subject:  cardSubject,
          severity: 'warning',
          rule:     'anchor-external-document',
          message:  `cites "${citation}" of a document that is not in the corpus — cannot be checked`,
        });
        continue;
      }
      const nothingIsKnown = applicableCeiling === 0 && sheetNames.length === 0;
      const available =
        applicableCeiling > 0
          ? `the highest ${highestOfCitedUnit > 0 ? citedUnit : numberedUnits.join('/')} is ${applicableCeiling}`
          : sheetNames.length
            ? `this document has worksheets (${sheetNames.join(', ')})`
            : // Word files and e-mails extract without page markers, yet the opened document may be paginated.
            'vkb has no slide or page information for this document, so the reference cannot be checked here';
      findings.push({
        subject:  cardSubject,
        // Out of a known range is an error; with nothing known, unverifiability is all vkb may claim.
        severity: nothingIsKnown ? 'warning' : 'error',
        rule:     applicableCeiling > 0 ? 'anchor-out-of-range' : 'anchor-unavailable',
        message:  `cites "${citation}" but ${available}`,
      });
      continue;
    }
    // In range but named with the other unit, as for a slide deck distributed as PDF: a wording note.
    if (!numberedUnits.includes(citedUnit))
      findings.push({
        subject:  cardSubject,
        severity: 'warning',
        rule:     'anchor-unit-mismatch',
        message:  `cites "${citation}" but this document is anchored by ${numberedUnits.join('/')} (1–${highestNumber})`,
      });
  }

  for (const match of markdown.matchAll(SHEET_CITATION)) {
    const citedName = (match[1] ?? `${match[2] ?? ''}${match[3] ?? ''}`).trim();
    if (!citedName) continue; // a generic mention of "sheets", not a citation
    // Never quoted back: the delimited name is free card prose, and findings reach every agent.
    if (alreadyReported.has(`sheet:${citedName.toLowerCase()}`)) continue;
    alreadyReported.add(`sheet:${citedName.toLowerCase()}`);
    if ((await supportedByNamedDocument(match.index, (universe) => namesAKnownSheet(citedName, universe.sheetNames))) !== 'none') continue;
    // A warning: a worksheet may have been renamed since, and there is no range to exceed.
    if (sheetNames.length === 0) {
      findings.push({
        subject: cardSubject, severity: 'warning', rule: 'anchor-unavailable', message: 'cites a worksheet by name, but this document has no worksheets'
      });
    } else if (!namesAKnownSheet(citedName, sheetNames)) {
      findings.push({
        subject:  cardSubject,
        severity: 'warning',
        rule:     'anchor-unknown-sheet',
        message:  `cites a worksheet this document does not have — its worksheets are: ${sheetNames.join(', ')}`,
      });
    }
  }

  return findings;
}

/**
 * `collectCards` keys by source path, so a second card on one document silently hides the first.
 * A warning: two cards may be deliberate (one marked `duplicate`).
 */
function duplicateSourceFindings(cardsClaimingSource: Map<string, string[]>): Finding[] {
  const findings: Finding[] = [];
  for (const [source, claimants] of cardsClaimingSource) {
    if (claimants.length < 2) continue;
    for (const subject of claimants) {
      findings.push({
        subject,
        severity: 'warning',
        rule:     'duplicate-source',
        message:
          `${claimants.length} cards describe ${source} — ${claimants.filter((other) => other !== subject).join(', ')} names it too. ` +
          '`vkb status` and `vkb new` see only one of them, and which one is not defined: give the extra card its own document, or remove it.',
      });
    }
  }
  return findings;
}

/** `pendingDocuments` (corpus-relative, NFC) is the batch a checkpoint is about to declare finished. */
export async function lintCards(
  cardsDirectory: string = SUMMARIES,
  options: { pendingDocuments?: Set<string> } = {},
): Promise<{ cardCount: number; findings: Finding[] }> {
  const findings: Finding[] = [];
  const documentIndex = await buildDocumentIndex();
  const resolveUniverse = createAnchorUniverseCache();

  const manifest = await loadManifest();
  const versionOfDocument = versionByDocument(manifest);
  const deletedDocuments = deletedDocumentsOf(manifest);
  const sourceLabels = await loadSourceLabels();
  const cardsClaimingSource = new Map<string, string[]>();
  let cardCount = 0;
  for await (const cardPath of walkCards(cardsDirectory)) {
    const cardFindings = await lintOneCard(
      cardPath,
      toPosixPath(relative(cardsDirectory, cardPath)),
      documentIndex,
      resolveUniverse,
      versionOfDocument,
      deletedDocuments,
      options.pendingDocuments,
      sourceLabels,
      cardsClaimingSource,
    );
    if (cardFindings === null) continue; // the card rests only on documents the labels ignore
    cardCount++;
    findings.push(...cardFindings);
  }
  findings.push(...duplicateSourceFindings(cardsClaimingSource));
  return { cardCount, findings: sortFindings(findings) };
}
