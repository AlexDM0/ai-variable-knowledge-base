/** Which file inside a document's extraction folder, in absolute and knowledge-base-relative form. */
import { join }                               from 'path';
import {
  EXTRACTION_SIDECAR_BASENAME,
  EXTRACTION_TEXT_BASENAME,
  FULL_TEXT_BASENAME,
  PICTURES_DIRECTORY_BASENAME,
  containedExtractionFolderFor,
  extractionFolderFor,
  knowledgeBaseRelativeExtractionFolderFor,
}                                                  from '../../platform/ExtractionLayout';

export function extractionAbsolutePathFor(documentPath: string): string {
  return join(extractionFolderFor(documentPath), EXTRACTION_TEXT_BASENAME);
}

/** Null when the document path would escape the extraction tree; use before a delete or hash. */
export function containedExtractionAbsolutePathFor(documentPath: string): string | null {
  const folder = containedExtractionFolderFor(documentPath);
  return folder === null ? null : join(folder, EXTRACTION_TEXT_BASENAME);
}

export function fullTextAbsolutePathFor(documentPath: string): string {
  return join(extractionFolderFor(documentPath), FULL_TEXT_BASENAME);
}

export function pictureDirectoryFor(documentPath: string): string {
  return join(extractionFolderFor(documentPath), PICTURES_DIRECTORY_BASENAME);
}

export function knowledgeBaseRelativeExtractionPathFor(documentPath: string): string {
  return `${knowledgeBaseRelativeExtractionFolderFor(documentPath)}/${EXTRACTION_TEXT_BASENAME}`;
}

/** Not promised to exist: a reader finding `full.txt` absent or stale computes the join in memory. */
export function knowledgeBaseRelativeFullTextPathFor(documentPath: string): string {
  return `${knowledgeBaseRelativeExtractionFolderFor(documentPath)}/${FULL_TEXT_BASENAME}`;
}

/** The sidecar is a sibling of `text.txt`, not the text path with its suffix swapped. */
export function knowledgeBaseRelativeSidecarPathFor(documentPath: string): string {
  return `${knowledgeBaseRelativeExtractionFolderFor(documentPath)}/${EXTRACTION_SIDECAR_BASENAME}`;
}

export async function extractionExists(documentPath: string): Promise<boolean> {
  return Bun.file(extractionAbsolutePathFor(documentPath)).exists();
}
