/**
 * Image documents: the one extraction vkb stores rather than produces. A vision read comes from
 * outside; vkb validates, stores and serves it, marked `provenance: "authored-reading"` so it is never
 * mistaken for a measurement, and with `extractorVersion: null` since no extractor can regenerate it.
 */
import { extname } from 'path';

import { resolveSourceLabel, type LabelResolutionRoute, type SourceLabels } from '../../corpus/SourceLabels';
import { DOCS }                                                             from '../../platform/Paths';
import { resolveInsideRoot, toPosixPath }                                   from '../../platform/Platform';
import { containedExtractionAbsolutePathFor }                               from './ExtractionFiles';
import {
  SIDECAR_SCHEMA_VERSION,
  detectLanguageOfExtraction,
  readExtractionSidecar,
  sidecarPathFor,
  type AuthoredReading,
  type ExtractionSidecar,
} from './ExtractionMeta';
import type { PixelSize } from './util/ImageHeaderUtil';

/** The formats a reading may be written for; not a hatch for everything vkb cannot parse. */
export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg']);

export function isImageDocument(documentPath: string): boolean {
  return IMAGE_EXTENSIONS.has(extname(documentPath).toLowerCase());
}

/**
 * How the text is organised: a label, never a schema. Stays `chart` because it is written into
 * stored readings.
 */
export const READING_SHAPES = ['nodes-and-edges', 'chart', 'prose', 'table'] as const;
export type ReadingShape = (typeof READING_SHAPES)[number];

/**
 * How much of the image the reading covers. Illegible areas should also be named inline in the text,
 * since an omission is invisible.
 */
export const READING_LEGIBILITIES = ['full', 'partial', 'none'] as const;
export type ReadingLegibility = (typeof READING_LEGIBILITIES)[number];

/**
 * Whether this image may be read. Only an exact `data` label on the image's own path is consent;
 * an inherited or default `data` is not, and `ignored` never is.
 */
export interface ImageReadPermission {
  permitted:   boolean;
  route:       LabelResolutionRoute;
  /** The ancestor folder whose label decided it, for the inherited route; null otherwise. */
  via:         string | null;
  /** e.g. "`data`, inherited from `Programma`". */
  description: string;
  /** Written for a person, not for a log. */
  refusal:     string | null;
}

export function imageReadPermissionOf(sourceLabels: SourceLabels, documentPath: string): ImageReadPermission {
  const resolved = resolveSourceLabel(sourceLabels, documentPath);
  const describeRoute =
    resolved.route === 'exact'
      ? `\`${resolved.label}\`, set on this file`
      : resolved.route === 'inherited'
        ? `\`${resolved.label}\`, inherited from \`${resolved.viaPath}\``
        : `\`${resolved.label}\` by default (${sourceLabels.mode} mode, nothing labelled)`;
  if (resolved.label === 'ignored') {
    return {
      permitted:   false,
      route:       resolved.route,
      via:         resolved.viaPath,
      description: describeRoute,
      refusal:     'this document is labelled `ignored`, so nothing in the pipeline may read, summarize or quote it',
    };
  }
  if (resolved.route !== 'exact') {
    return {
      permitted:   false,
      route:       resolved.route,
      via:         resolved.viaPath,
      description: describeRoute,
      refusal:
        `nobody has chosen this file: it resolves to ${describeRoute}, and only an entry written for the image's own ` +
        'path counts as permission to read it. A folder marked `data` says its documents are corpus evidence — it does ' +
        'not say this picture is worth a model read, nor that the authored reading may be quoted as evidence.',
    };
  }
  return {
    permitted: true, route: 'exact', via: null, description: describeRoute, refusal: null 
  };
}

export interface ReadingPatchProblem {
  location: string;
  message:  string;
}

export interface AuthoredReadingPatch {
  text:       string;
  shape:      ReadingShape;
  legibility: ReadingLegibility;
  method:     string;
}

/**
 * Keys the author does not write. Reported rather than rejected, but never accepted: `provenance` or
 * `extractorVersion` would dress a reading up as a measurement.
 */
const DERIVED_READING_KEYS = new Set([
  'provenance',
  'sourceSha256',
  'extractorVersion',
  'schemaVersion',
  'extension',
  'anchor',
  'anchors',
  'units',
  'tables',
  'language',
  'render',
  'readAt',
  'pixels',
  'reading',
]);

/** Reports every defect at once rather than the first. */
export function validateReadingPatch(patch: Record<string, unknown>): {
  authored: AuthoredReadingPatch | null;
  problems: ReadingPatchProblem[];
  ignored:  string[];
} {
  const problems: ReadingPatchProblem[] = [];
  const ignored: string[] = [];
  for (const key of Object.keys(patch)) {
    if (DERIVED_READING_KEYS.has(key)) ignored.push(key);
    else if (!['text', 'shape', 'legibility', 'method'].includes(key)) {
      problems.push({ location: key, message: 'not a field of an image reading — the authored fields are text, shape, legibility and method' });
    }
  }

  const { text } = patch;
  if (typeof text !== 'string' || !text.trim()) {
    problems.push({
      location: 'text',
      message:
        text === undefined
          ? 'required — the image rendered as readable text; this becomes the document as far as every later reader is concerned'
          : 'must be a non-empty string',
    });
  }

  const { shape } = patch;
  if (typeof shape !== 'string' || !(READING_SHAPES as readonly string[]).includes(shape)) {
    problems.push({
      location: 'shape',
      message:  `must be one of ${READING_SHAPES.join(' | ')} — it records how the text is organised, and nothing validates the text itself`,
    });
  }

  const { legibility } = patch;
  if (typeof legibility !== 'string' || !(READING_LEGIBILITIES as readonly string[]).includes(legibility)) {
    problems.push({
      location: 'legibility',
      message:  `must be one of ${READING_LEGIBILITIES.join(' | ')} — name illegible areas inline in the text as well ("[illegible: dense cluster, lower left]")`,
    });
  }

  const { method } = patch;
  if (typeof method !== 'string' || !method.trim()) {
    problems.push({
      location: 'method',
      message:
        'required — how the read was done, in a sentence or a command line ("docpix tile --grid 3x3 --overlap 0.08"). ' +
        'A reading with no stated method cannot be judged, repeated or improved.',
    });
  }

  if (problems.length) return { authored: null, problems, ignored };
  return {
    authored: {
      text:       text as string,
      shape:      shape as ReadingShape,
      legibility: legibility as ReadingLegibility,
      method:     (method as string).trim(),
    },
    problems,
    ignored,
  };
}

export async function imageFingerprint(absoluteImagePath: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(await Bun.file(absoluteImagePath).arrayBuffer());
  return hasher.digest('hex');
}

/** Null when the path would leave `_extracted/`. */
export function extractionTextPathFor(relativeDocumentPath: string): string | null {
  return containedExtractionAbsolutePathFor(relativeDocumentPath);
}

/** Null when the path would leave the working copy. */
export function workingCopyPathFor(relativeDocumentPath: string): string | null {
  return resolveInsideRoot(DOCS, toPosixPath(relativeDocumentPath));
}

/**
 * The sidecar of an image reading. Its one unit is flagged `picture` at `high` priority, which sends
 * a verifier back to the pixels: the text layer and the reading are the same file.
 */
export function imageReadingSidecar(options: {
  extension: string;
  text:      string;
  reading:   AuthoredReading;
}): ExtractionSidecar {
  return {
    schemaVersion:    SIDECAR_SCHEMA_VERSION,
    extractorVersion: null,
    extension:        options.extension,
    provenance:       'authored-reading',
    reading:          options.reading,
    anchors:          { unit: null, count: 0, sheetNames: [] },
    units:            [
      {
        anchor:             null,
        textCharacters:     options.text.length,
        charts:             0,
        pictures:           1,
        diagrams:           0,
        tables:             0,
        flags:              ['picture'],
        pictureCoverage:    1,
        templatePictures:   0,
        layoutRiskPriority: 'high',
      },
    ],
    tables:   [],
    language: detectLanguageOfExtraction(options.text),
    render:   {
      status:    'not-renderable',
      directory: null,
      pageCount: 0,
      reason:    'an image is already its own page — open the file in the working copy',
    },
  };
}

/**
 * Write one image's reading and its sidecar. No archiving: sync archives when the image changes, and
 * re-filling an unchanged image is a correction that replaces.
 */
export async function writeImageReading(
  relativeDocumentPath: string,
  authored: AuthoredReadingPatch,
  stamps: { sourceSha256: string; pixels: PixelSize | null; readAt: string },
): Promise<{ textPath: string; sidecarPath: string }> {
  const textPath = extractionTextPathFor(relativeDocumentPath);
  const sidecarPath = sidecarPathFor(relativeDocumentPath);
  if (textPath === null || sidecarPath === null) throw new Error(`that path resolves outside the extraction directory: ${relativeDocumentPath}`);
  // A trailing newline, like every extraction py/extract.py writes.
  const text = authored.text.endsWith('\n') ? authored.text : `${authored.text}\n`;
  const reading: AuthoredReading = {
    shape:        authored.shape,
    legibility:   authored.legibility,
    method:       authored.method,
    sourceSha256: stamps.sourceSha256,
    readAt:       stamps.readAt,
    pixels:       stamps.pixels,
  };
  await Bun.write(textPath, text);
  await Bun.write(sidecarPath, JSON.stringify(imageReadingSidecar({ extension: extname(relativeDocumentPath).toLowerCase(), text, reading }), null, 1));
  return { textPath, sidecarPath };
}

/**
 * Whether the stored reading still describes the image, keyed on its SHA-256 (never a timestamp).
 * `stale` catches an image edited in the working copy between syncs.
 */
export type ImageReadingState = 'none' | 'current' | 'stale';

export interface ImageReadingFacts {
  state:   ImageReadingState;
  reading: AuthoredReading | null;
}

export async function imageReadingFactsOf(relativeDocumentPath: string): Promise<ImageReadingFacts> {
  const sidecar = await readExtractionSidecar(relativeDocumentPath);
  const reading = authoredReadingOf(sidecar);
  if (!reading) return { state: 'none', reading: null };
  const imagePath = workingCopyPathFor(relativeDocumentPath);
  if (imagePath === null || !(await Bun.file(imagePath).exists())) {
    // The image is gone; the reading is the only record left, so it stands as it is.
    return { state: 'current', reading };
  }
  const currentFingerprint = await imageFingerprint(imagePath);
  return { state: currentFingerprint === reading.sourceSha256 ? 'current' : 'stale', reading };
}

export function authoredReadingOf(sidecar: ExtractionSidecar | null): AuthoredReading | null {
  if (!sidecar || sidecar.provenance !== 'authored-reading') return null;
  return sidecar.reading ?? null;
}
