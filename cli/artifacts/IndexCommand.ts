// `vkb index`: rebuild the derived artifacts without syncing. The sequence is `lib/pipeline/Rebuild.ts`; this is the reporting.
import { rebuildDerivedArtifacts, type DerivedArtifactsRebuildResult } from '../../lib/pipeline/Rebuild';
import { requireConfig }                                               from '../../lib/platform/Paths';

/** The lines a finished rebuild is reported in, in print order; `vkb open` reports in these same words. */
export function rebuildReportLines(result: DerivedArtifactsRebuildResult): string[] {
  const { index, knowledgeBaseIndex, denseIndexLine } = result;
  const lines = [
    `Search index built: ${index.chunkCount} chunks over ${index.documentCount} document(s), average length ${index.averageDocumentLength.toFixed(0)}.`,
  ];
  // Null when no model is configured or the store was already current; also carries a failed refresh.
  if (denseIndexLine) lines.push(denseIndexLine);
  lines.push(
    `INDEX.md regenerated: ${knowledgeBaseIndex.documentCount} document(s)` +
      (knowledgeBaseIndex.withoutCard ? `, ${knowledgeBaseIndex.withoutCard} without a card` : '') +
      '.',
  );
  return lines;
}

export async function indexCommand(): Promise<void> {
  requireConfig();
  for (const line of rebuildReportLines(await rebuildDerivedArtifacts())) console.log(line);
}
