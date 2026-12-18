/**
 * Permission: an image may be read only when that file is labelled `data` exactly — an inherited
 * folder label resolves to the same word and must not grant it. Every uncertain header read is null.
 */
import { describe, expect, test } from 'bun:test';

import type { SourceLabels } from '../../corpus/SourceLabels';
import { EXTRACTOR_VERSION } from './ExtractionMeta';
import {
  IMAGE_EXTENSIONS,
  imageReadPermissionOf,
  imageReadingSidecar,
  isImageDocument,
  validateReadingPatch,
} from './ImageReading';

const labels = (mode: SourceLabels['mode'], entries: Record<string, 'data' | 'ignored'>): SourceLabels => ({
  mode, labels: entries, reliabilityMode: 'opt-out', reliability: {}
});

describe('permission to read an image', () => {
  test('an exact `data` entry on the image\'s own path is the one thing that grants it', () => {
    const permission = imageReadPermissionOf(labels('blacklist', { 'Programma/organogram.png': 'data' }), 'Programma/organogram.png');
    expect(permission.permitted).toBe(true);
    expect(permission.route).toBe('exact');
    expect(permission.refusal).toBeNull();
  });

  test('`data` inherited from an ancestor folder is not consent, and says which folder', () => {
    const permission = imageReadPermissionOf(labels('blacklist', { Programma: 'data' }), 'Programma/organogram.png');
    expect(permission.permitted).toBe(false);
    expect(permission.route).toBe('inherited');
    expect(permission.via).toBe('Programma');
    expect(permission.description).toContain('Programma');
    expect(permission.refusal).toContain('only an entry written for the image\'s own path');
  });

  test('a label on the immediate parent folder is still inheritance — the strict rule, deliberately', () => {
    expect(imageReadPermissionOf(labels('blacklist', { 'Programma/charts': 'data' }), 'Programma/charts/q3.png').permitted).toBe(false);
  });

  test('the blacklist default allows the document and still refuses the read', () => {
    const permission = imageReadPermissionOf(labels('blacklist', {}), 'Programma/organogram.png');
    expect(permission.permitted).toBe(false);
    expect(permission.route).toBe('default');
    expect(permission.description).toContain('blacklist');
  });

  test('`ignored` is refused however it was resolved, and refused for a different reason', () => {
    const exact = imageReadPermissionOf(labels('blacklist', { 'Programma/organogram.png': 'ignored' }), 'Programma/organogram.png');
    expect(exact.permitted).toBe(false);
    expect(exact.refusal).toContain('labelled `ignored`');
    const inherited = imageReadPermissionOf(labels('blacklist', { Programma: 'ignored' }), 'Programma/organogram.png');
    expect(inherited.refusal).toContain('labelled `ignored`');
    expect(exact.route).toBe('exact');
  });

  test('a whitelist corpus refuses an unlabelled image as ignored rather than as undecided', () => {
    const permission = imageReadPermissionOf(labels('whitelist', {}), 'Programma/organogram.png');
    expect(permission.permitted).toBe(false);
    expect(permission.refusal).toContain('labelled `ignored`');
  });

  test('the deepest label wins, so rescuing one file out of an ignored folder grants the read', () => {
    const permission = imageReadPermissionOf(labels('blacklist', { Programma: 'ignored', 'Programma/organogram.png': 'data' }), 'Programma/organogram.png');
    expect(permission.permitted).toBe(true);
  });
});

describe('which documents can carry a reading at all', () => {
  test('the three image formats, case-insensitively', () => {
    expect(isImageDocument('A/b.png')).toBe(true);
    expect(isImageDocument('A/b.JPG')).toBe(true);
    expect(isImageDocument('A/b.jpeg')).toBe(true);
  });

  test('a reading is not a hatch for everything vkb cannot parse', () => {
    for (const path of ['A/b.loop', 'A/b.url', 'A/b.pptx', 'A/b']) expect(isImageDocument(path)).toBe(false);
    expect([...IMAGE_EXTENSIONS].sort()).toEqual(['.jpeg', '.jpg', '.png']);
  });
});

describe('validating the authored patch', () => {
  const goodPatch = {
    text: 'Alpha reports_to Beta', shape: 'nodes-and-edges', legibility: 'full', method: 'docpix tile --grid 3x3' 
  };

  test('accepts a complete reading and trims the method', () => {
    const { authored, problems } = validateReadingPatch({ ...goodPatch, method: '  docpix tile  ' });
    expect(problems).toEqual([]);
    expect(authored).toEqual({
      text: 'Alpha reports_to Beta', shape: 'nodes-and-edges', legibility: 'full', method: 'docpix tile' 
    });
  });

  test('reports every defect at once, each at its own field path', () => {
    const { authored, problems } = validateReadingPatch({ text: '  ', shape: 'graph', legibility: 'mostly' });
    expect(authored).toBeNull();
    expect(problems.map((problem) => problem.location).sort()).toEqual(['legibility', 'method', 'shape', 'text']);
  });

  test('refuses "graph" as a shape — it is the word this corpus already uses for the knowledge graph', () => {
    const { problems } = validateReadingPatch({ ...goodPatch, shape: 'graph' });
    expect(problems[0]?.location).toBe('shape');
    expect(problems[0]?.message).toContain('nodes-and-edges');
  });

  test('requires a method, because a reading nobody can judge cannot be repeated or improved', () => {
    const { problems } = validateReadingPatch({ ...goodPatch, method: '' });
    expect(problems.map((problem) => problem.location)).toEqual(['method']);
  });

  test('ignores the derived fields rather than letting a patch dress a reading up as a measurement', () => {
    const { authored, ignored, problems } = validateReadingPatch({
      ...goodPatch,
      provenance:       'measured',
      extractorVersion: 6,
      sourceSha256:     '0'.repeat(64),
      units:            [],
    });
    expect(problems).toEqual([]);
    expect(authored?.shape).toBe('nodes-and-edges');
    expect(ignored.sort()).toEqual(['extractorVersion', 'provenance', 'sourceSha256', 'units']);
  });

  test('a field that is neither authored nor derived is a defect, not a silent drop', () => {
    const { problems } = validateReadingPatch({ ...goodPatch, legibilty: 'full' });
    expect(problems.map((problem) => problem.location)).toEqual(['legibilty']);
  });
});

describe('the sidecar a reading gets', () => {
  const sidecar = imageReadingSidecar({
    extension: '.png',
    text:      'Alpha reports_to Beta\n',
    reading:   {
      shape: 'nodes-and-edges', legibility: 'full', method: 'docpix', sourceSha256: 'a'.repeat(64), readAt: '2026-08-25T00:00:00Z', pixels: null 
    },
  });

  test('claims no extractor version, so nothing believes it can regenerate the reading', () => {
    expect(sidecar.extractorVersion).toBeNull();
    expect(sidecar.extractorVersion).not.toBe(EXTRACTOR_VERSION);
  });

  test('marks itself an authored reading, which is what every consumer surfaces', () => {
    expect(sidecar.provenance).toBe('authored-reading');
    expect(sidecar.reading?.sourceSha256).toBe('a'.repeat(64));
  });

  test('is unpaginated: one unit, no anchor, no anchor universe to cite from', () => {
    expect(sidecar.anchors).toEqual({ unit: null, count: 0, sheetNames: [] });
    expect(sidecar.units).toHaveLength(1);
    expect(sidecar.units[0]?.anchor).toBeNull();
  });

  test('ranks its one unit `high`, because verifying it means going back to the pixels', () => {
    expect(sidecar.units[0]?.layoutRiskPriority).toBe('high');
    expect(sidecar.units[0]?.flags).toEqual(['picture']);
  });

  test('records that there are no pages to render — the image is already its own page', () => {
    expect(sidecar.render?.status).toBe('not-renderable');
    expect(sidecar.render?.directory).toBeNull();
  });
});
