/**
 * Deterministic facts about one document for an external assistant's prompt. The anchor range is
 * the point: it gives the assistant a range to cite inside and a reader a range to check against.
 */
import { anchorUniverseOf, type AnchorUniverse } from '../../content/extraction/Anchors';
import type { CatalogDocument }                  from '../catalog/ListSources';

export interface DocumentFacts {
  document:          CatalogDocument;
  /** Null when the document has no extraction, so no anchor range is known locally. */
  anchors:           AnchorUniverse | null;
  highestNumber:     number;
  anchorInstruction: string;
}

function anchorInstructionFor(anchors: AnchorUniverse | null, highestNumber: number): string {
  if (!anchors) {
    return 'no anchor range is known locally for this document — cite whatever numbering the document itself carries, and say so if it has none';
  }
  const parts: string[] = [];
  const unit = anchors.numberedUnit;
  if (unit && highestNumber > 0) {
    parts.push(`${highestNumber} ${unit}${highestNumber === 1 ? '' : 's'} — cite "${unit} N" with N between 1 and ${highestNumber}, never above it`);
  }
  if (anchors.sheetNames.length) {
    parts.push(`worksheets: ${anchors.sheetNames.join(', ')} — cite "sheet <name>" using one of those names exactly`);
  }
  if (!parts.length) {
    // Scoped to the extraction, not the document: a Word file extracts without page markers it may still show.
    return 'this document\'s local extraction carries no slide or page markers — cite whatever numbering the document itself shows (page, section heading), and say which you used';
  }
  return parts.join('; ');
}

export async function collectDocumentFacts(documents: CatalogDocument[]): Promise<DocumentFacts[]> {
  const facts: DocumentFacts[] = [];
  for (const document of documents) {
    const anchors = await anchorUniverseOf(document.path);
    const highestNumber = anchors?.highestNumber ?? 0;
    facts.push({
      document, anchors, highestNumber, anchorInstruction: anchorInstructionFor(anchors, highestNumber) 
    });
  }
  return facts;
}

/**
 * Bullets rather than a table, because a pasted table's header is easily separated from its rows.
 * `packPath` is the pack's own copy of the document, the path the reader actually acts on.
 */
export function documentFactsBlock(facts: DocumentFacts, position: number, packPath?: string): string {
  const { document } = facts;
  const lines = [
    `### ${position}. ${document.path}`,
    `- File name: \`${document.fileName}\`${document.folder ? ` — in folder \`${document.folder}\`` : ' — in the root folder'}`,
    `- ${document.documentType} · modified ${document.modified.slice(0, 10)} · version ${document.version}`,
    `- Citing: ${facts.anchorInstruction}`,
  ];
  if (packPath) lines.push(`- Attach: \`${packPath}\` — the copy of this document included with this pack`);
  if (document.tags.length) lines.push(`- Tags: ${document.tags.join(', ')}`);
  if (document.confidential) {
    lines.push(`- **Confidential** (filename marker: ${(document.confidentialMarkers ?? []).join(', ')}) — say when a claim comes from this document`);
  }
  return lines.join('\n');
}

/** Every document of one batch, as the prompt's "Documents" section. */
export function documentFactsSection(batch: DocumentFacts[], firstPosition: number, packPathByDocument?: Map<string, string>): string {
  return batch
    .map((facts, indexInBatch) => documentFactsBlock(facts, firstPosition + indexInBatch, packPathByDocument?.get(facts.document.path.normalize('NFC'))))
    .join('\n\n');
}
