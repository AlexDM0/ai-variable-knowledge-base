import { CORPUS_CONFIG }                                             from '../../platform/Paths';
import { stopwordSetForLanguage, tokenize as tokenizeWithStopwords } from '../language/Tokenize';

export const CORPUS_STOPWORDS = stopwordSetForLanguage(CORPUS_CONFIG.content_language);

/** Tokenize with this corpus's stopwords. */
export function tokenize(text: string): string[] {
  return tokenizeWithStopwords(text, CORPUS_STOPWORDS);
}

export interface Chunk {
  doc:    string; // corpus-relative path, or kb:-path for KB files
  anchor: string; // "slide 12" | "page 3" | "sheet Example" | "part 2" | "card" | ""
  weight: number;
  text:   string;
}

export const MAX_CHUNK_CHARS = 1500;

/**
 * Groups text into blocks of ±MAX_CHUNK_CHARS, breaking only on paragraph boundaries. The dense
 * store splits uncapped chunks with this too, so both agree on where a block ends.
 */
export function groupParagraphs(text: string): string[] {
  const groups: string[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer.trim()) groups.push(buffer.trim());
    buffer = '';
  };
  for (const paragraph of text.split(/\n\s*\n/)) {
    if (buffer.length + paragraph.length > MAX_CHUNK_CHARS) flush();
    buffer += (buffer ? '\n\n' : '') + paragraph;
  }
  flush();
  return groups;
}

// Splits one extraction into anchored chunks: per slide, per sheet, per page, or by paragraph groups.
export function chunkExtraction(relativeDocumentPath: string, text: string): Chunk[] {
  const chunks: Chunk[] = [];
  const slideParts = text.split(/^=== Slide (\d+) ===$/m);
  if (slideParts.length > 2) {
    // slideParts = [preamble, slideNumber, slideText, slideNumber, slideText, ...]
    for (let partIndex = 1; partIndex < slideParts.length; partIndex += 2) {
      const body = (slideParts[partIndex + 1] ?? '').trim();
      if (body) chunks.push({
        doc: relativeDocumentPath, anchor: `slide ${slideParts[partIndex]}`, weight: 1, text: body 
      });
    }
    return chunks;
  }
  // A sheet can be large, so it is grouped further; every group keeps the sheet anchor.
  const sheetParts = text.split(/^=== Sheet: (.+) ===$/m);
  if (sheetParts.length > 2) {
    // sheetParts = [preamble, sheetName, sheetText, sheetName, sheetText, ...]
    for (let partIndex = 1; partIndex < sheetParts.length; partIndex += 2) {
      const sheetName = sheetParts[partIndex]!.trim();
      for (const group of groupParagraphs(sheetParts[partIndex + 1] ?? ''))
        chunks.push({
          doc: relativeDocumentPath, anchor: `sheet ${sheetName}`, weight: 1, text: group 
        });
    }
    return chunks;
  }
  if (text.includes('\f')) {
    text.split('\f').forEach((page, pageIndex) => {
      const body = page.trim();
      if (body) chunks.push({
        doc: relativeDocumentPath, anchor: `page ${pageIndex + 1}`, weight: 1, text: body 
      });
    });
    return chunks;
  }
  groupParagraphs(text).forEach((group, groupIndex) => {
    chunks.push({
      doc: relativeDocumentPath, anchor: `part ${groupIndex + 1}`, weight: 1, text: group 
    });
  });
  if (chunks.length === 1) chunks[0]!.anchor = '';
  return chunks;
}
