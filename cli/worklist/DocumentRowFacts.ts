// Per-document facts of the published `vkb new --json` row, shared with `vkb doc`.
import { relative }                                                    from 'path';
import { layoutRiskAnchorsOf, readExtractionSidecar, sidecarPathFor }  from '../../lib/content/extraction/ExtractionMeta';
import { imageReadPermissionOf, imageReadingFactsOf, isImageDocument } from '../../lib/content/extraction/ImageReading';
import type { SourceLabels }                                           from '../../lib/corpus/SourceLabels';
import { KB }                                                          from '../../lib/platform/Paths';
import { toPosixPath }                                                 from '../../lib/platform/Platform';
import type { ExtractionFacts, ImageReadFacts }                        from '../../lib/ui/Contracts';

export type { ExtractionFacts, ImageReadFacts } from '../../lib/ui/Contracts';

/** The row fields for a document with no sidecar to read: knowable-nothing, stated as such. */
export const NO_EXTRACTION_FACTS: ExtractionFacts = {
  metaPath:              null,
  detectedLanguage:      null,
  languageConfident:     false,
  anchorUnit:            null,
  anchorCount:           0,
  renderStatus:          'unknown',
  renderDirectory:       null,
  renderedPageCount:     0,
  layoutRiskAnchors:     [],
  layoutRiskHighAnchors: 0,
  tableCount:            0,
};

/** One image's read decision, or null for anything that is not an image. Hashes the image only when a reading exists. */
export async function imageReadFactsFor(documentPath: string, sourceLabels: SourceLabels): Promise<ImageReadFacts | null> {
  if (!isImageDocument(documentPath)) return null;
  const permission = imageReadPermissionOf(sourceLabels, documentPath);
  const facts = await imageReadingFactsOf(documentPath);
  return {
    labelRoute:       permission.route,
    labelVia:         permission.via,
    labelDescription: permission.description,
    readPermitted:    permission.permitted,
    readingState:     facts.state,
    shape:            facts.reading?.shape ?? null,
    legibility:       facts.reading?.legibility ?? null,
  };
}

/** One document's sidecar, flattened for a worklist row. */
export async function extractionFactsFor(documentPath: string): Promise<ExtractionFacts> {
  const sidecar = await readExtractionSidecar(documentPath);
  const sidecarPath = sidecarPathFor(documentPath);
  if (!sidecar || sidecarPath === null) return NO_EXTRACTION_FACTS;
  const layoutRiskAnchors = layoutRiskAnchorsOf(sidecar);
  return {
    metaPath:              toPosixPath(relative(KB, sidecarPath)),
    detectedLanguage:      sidecar.language?.code ?? null,
    languageConfident:     sidecar.language?.confident ?? false,
    anchorUnit:            sidecar.anchors?.unit ?? null,
    anchorCount:           sidecar.anchors?.count ?? 0,
    renderStatus:          sidecar.render?.status ?? 'unknown',
    renderDirectory:       sidecar.render?.directory ?? null,
    renderedPageCount:     sidecar.render?.pageCount ?? 0,
    layoutRiskAnchors,
    layoutRiskHighAnchors: layoutRiskAnchors.filter((anchor) => anchor.priority === 'high').length,
    tableCount:            sidecar.tables?.length ?? 0,
  };
}
