/**
 * Content-language detection over the extracted texts, as a suggestion only: `content_language` is a
 * corpus-wide editorial decision, so vkb prints the command and never changes it itself.
 */
import { join }                                                    from 'path';
import { EXTRACTION_TEXT_BASENAME, walkExtractionFolders }         from '../../platform/ExtractionLayout';
import { CORPUS_CONFIG }                                           from '../../platform/Paths';
import { countSampleWords, scoreLanguagePacks, type LanguageCode } from './Language';

const SAMPLED_FILES = 25;
const BYTES_PER_FILE = 4000;
// Below this the stopword ratio is noise; staying quiet costs nothing, the next sync re-checks.
const SMALLEST_CONCLUSIVE_SAMPLE_WORDS = 500;
const LOWEST_CONVINCING_RATIO = 0.08;
const REQUIRED_MARGIN = 1.5;

export interface LanguageSuggestion {
  detected:        LanguageCode;
  detectedRatio:   number;
  configured:      string;
  configuredRatio: number;
}

/**
 * The language the extracted text looks like, when that differs convincingly from the configured
 * one. Returns null when the corpus is too small to judge, or when the config already agrees.
 */
export async function suggestContentLanguage(): Promise<LanguageSuggestion | null> {
  const extractionFiles = walkExtractionFolders().map(({ folder }) => join(folder, EXTRACTION_TEXT_BASENAME));
  if (!extractionFiles.length) return null;

  // Spread the sample over the whole corpus: the first files alphabetically are often one folder.
  // Fractions of the list, not a floored stride, which would collapse to the first N files.
  const sampledIndices = new Set<number>();
  for (let sampleNumber = 0; sampleNumber < SAMPLED_FILES; sampleNumber++) {
    sampledIndices.add(Math.min(extractionFiles.length - 1, Math.round((sampleNumber * extractionFiles.length) / SAMPLED_FILES)));
  }
  const sampleParts: string[] = [];
  for (const fileIndex of [...sampledIndices].sort((left, right) => left - right)) {
    // A folder can hold a sidecar and no text (a failed extraction).
    sampleParts.push(await Bun.file(extractionFiles[fileIndex]!).slice(0, BYTES_PER_FILE).text().catch(() => ''));
  }

  const sampleText = sampleParts.join('\n');
  if (countSampleWords(sampleText) < SMALLEST_CONCLUSIVE_SAMPLE_WORDS) return null;
  const scores = scoreLanguagePacks(sampleText);
  const best = scores[0];
  if (!best) return null;
  const configured = CORPUS_CONFIG.content_language ?? 'en';
  const configuredScore = scores.find((score) => score.code === configured);
  const configuredRatio = configuredScore?.stopwordRatio ?? 0;
  if (best.code === configured) return null;
  if (best.stopwordRatio < LOWEST_CONVINCING_RATIO || best.stopwordRatio < configuredRatio * REQUIRED_MARGIN) return null;
  return {
    detected: best.code, detectedRatio: best.stopwordRatio, configured, configuredRatio 
  };
}
