/**
 * The render cache decides by content hash, never by a clock: a preserved mtime over changed bytes
 * must re-render, and a touched file must not. Needs poppler's `pdftoppm` and skips without it; a PDF
 * fixture needs no converter.
 */
import { existsSync, mkdirSync } from 'fs';
import {
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile
} from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { findExecutable }    from '../platform/Platform';
import { VKB_ENTRY_POINT }   from '../tooling/dev/CliProcess';
import { libraryModulePath } from '../tooling/dev/LibraryModule';

const PDFTOPPM_IS_AVAILABLE = findExecutable('pdftoppm', []) !== null;
if (!PDFTOPPM_IS_AVAILABLE) {
  console.warn('[Render.cache.spec.ts] skipped: pdftoppm not found — install poppler to run these.');
}

function pdfWithPages(label: string, pageCount: number): string {
  const parts = ['%PDF-1.4\n'];
  const addObject = (id: number, body: string) => parts.push(`${id} 0 obj\n${body}\nendobj\n`);
  const pageObjectIds = Array.from({ length: pageCount }, (_, index) => 4 + index * 2);
  addObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
  addObject(2, `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`);
  addObject(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pageObjectIds.forEach((pageObjectId, index) => {
    const stream = `BT /F1 24 Tf 72 700 Td (${label} ${index + 1}) Tj ET`;
    addObject(pageObjectId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageObjectId + 1} 0 R >>`);
    addObject(pageObjectId + 1, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  parts.push(`trailer\n<< /Size ${4 + pageCount * 2} /Root 1 0 R >>\n%%EOF\n`);
  return parts.join('');
}


/** Spawned: `lib/platform/Paths.ts` reads the working directory at module scope, and each case needs a fresh corpus. */
async function corpusWithRenderer(renderDpi?: number): Promise<{
  root:          string;
  documentPath:  string;
  writeSource:   (label: string, pageCount?: number) => Promise<void>;
  setRenderDpi:  (dpi: number) => Promise<void>;
  render:        (page?: number) => Promise<{ fromCache: boolean; pageFile: string }>;
  cacheManifest: () => Promise<Record<string, unknown>>;
  pdfPath:       string;
}> {
  const root = await mkdtemp(join(tmpdir(), 'vkb-render-cache-'));
  mkdirSync(join(root, '.vkb'), { recursive: true });
  const writeConfig = async (dpi?: number) => writeFile(
    join(root, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Render cache',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           '02 - Knowledgebase',
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-render-cache-test',
      ...(dpi === undefined ? {} : { render_dpi: dpi }),
    }),
  );
  await writeConfig(renderDpi);
  const documentPath = 'Reports/Statement.pdf';
  const absoluteDocument = join(root, '01 - Sources', documentPath);
  mkdirSync(join(root, '01 - Sources', 'Reports'), { recursive: true });
  const renderDirectory = join(root, '02 - Knowledgebase', '_extracted', 'Reports', 'Statement.pdf', 'pages');

  return {
    root,
    documentPath,
    writeSource: async (label: string, pageCount = 1) => {
      await writeFile(absoluteDocument, pdfWithPages(label, pageCount));
      // Every version gets the same mtime on purpose: an mtime-keyed cache cannot tell them apart.
      const fixedTime = new Date('2026-03-01T09:00:00Z');
      await utimes(absoluteDocument, fixedTime, fixedTime);
    },
    render: async (page?: number) => {
      const command = Bun.spawnSync(['bun', VKB_ENTRY_POINT, 'render', documentPath, ...(page === undefined ? [] : ['--page', String(page)])], {
        env:    { ...process.env, VKB_WORK_ROOT: root },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const output = command.stdout.toString();
      if (command.exitCode !== 0) throw new Error(`vkb render failed: ${output}${command.stderr.toString()}`);
      return { fromCache: output.startsWith('Cached'), pageFile: join(renderDirectory, 'page-1.png') };
    },
    setRenderDpi:  (dpi: number) => writeConfig(dpi),
    cacheManifest: async () => JSON.parse(await readFile(join(renderDirectory, 'pages.json'), 'utf8')),
    pdfPath:       absoluteDocument,
  };
}

/** The width a PNG declares in its IHDR chunk — bytes 16–19, big-endian. */
function pngWidth(png: Buffer): number {
  return png.readUInt32BE(16);
}

describe.skipIf(!PDFTOPPM_IS_AVAILABLE)('the rendering cache', () => {
  test('re-renders a document whose bytes changed while its mtime did not', async () => {
    const corpus = await corpusWithRenderer();
    try {
      await corpus.writeSource('The first statement');
      const first = await corpus.render();
      expect(first.fromCache).toBe(false);
      const firstImage = await readFile(first.pageFile);

      await corpus.writeSource('A completely different statement');
      const second = await corpus.render();

      expect(second.fromCache, 'the cache vouched for pages made from the previous document\'s bytes').toBe(false);
      const secondImage = await readFile(second.pageFile);
      expect(Buffer.compare(firstImage, secondImage), 'the page image still shows the old document').not.toBe(0);
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });

  test('serves the cache for a document that has not changed', async () => {
    const corpus = await corpusWithRenderer();
    try {
      await corpus.writeSource('An unchanged statement');
      expect((await corpus.render()).fromCache).toBe(false);
      const later = new Date('2027-01-01T00:00:00Z');
      await utimes(join(corpus.root, '01 - Sources', corpus.documentPath), later, later);
      expect((await corpus.render()).fromCache).toBe(true);
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });

  test('records the source hash rather than a timestamp', async () => {
    const corpus = await corpusWithRenderer();
    try {
      await corpus.writeSource('A statement to fingerprint');
      await corpus.render();
      const manifest = await corpus.cacheManifest();
      expect(manifest['sourceSha256']).toMatch(/^[0-9a-f]{64}$/);
      expect(manifest, 'a timestamp in here is the thing that decided freshness before').not.toHaveProperty('sourceModifiedMilliseconds');
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });

  test('rasterises at render_dpi, records it, and re-rasterises when the corpus changes it', async () => {
    // US Letter is 8.5 in wide, so the pixel width is exactly DPI × 8.5.
    const corpus = await corpusWithRenderer(72);
    try {
      await corpus.writeSource('A statement at two resolutions');
      const first = await corpus.render();
      expect(first.fromCache).toBe(false);
      expect(pngWidth(await readFile(first.pageFile))).toBe(612);
      expect((await corpus.cacheManifest())['dpi']).toBe(72);

      await corpus.setRenderDpi(144);
      const second = await corpus.render();
      expect(second.fromCache, 'pages at the old resolution were served as current').toBe(false);
      expect(pngWidth(await readFile(second.pageFile))).toBe(1224);
      expect((await corpus.cacheManifest())['dpi']).toBe(144);
      expect((await corpus.render()).fromCache).toBe(true);
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });

  test('a single-page render after a dpi change does not leave the other pages vouching for the old resolution', async () => {
    // `--page 1` writes a manifest naming the new dpi; a page 2 left at the old one would then be served from cache.
    const corpus = await corpusWithRenderer(72);
    try {
      await corpus.writeSource('Two pages', 2);
      expect((await corpus.render()).fromCache).toBe(false);
      const renderDirectory = join(corpus.root, '02 - Knowledgebase', '_extracted', 'Reports', 'Statement.pdf', 'pages');
      expect(existsSync(join(renderDirectory, 'page-2.png'))).toBe(true);

      await corpus.setRenderDpi(144);
      expect((await corpus.render(1)).fromCache).toBe(false);
      expect(existsSync(join(renderDirectory, 'page-2.png')), 'the page at the old resolution survived beside a manifest claiming the new one').toBe(false);

      const full = await corpus.render();
      expect(full.fromCache, 'a directory holding only page 1 was served as the whole document').toBe(false);
      expect(pngWidth(await readFile(join(renderDirectory, 'page-2.png')))).toBe(1224);
      expect((await corpus.render()).fromCache).toBe(true);
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });

  test('a single-page render over a directory with no readable manifest clears the unvouched pages too', async () => {
    // A damaged `pages.json` reads as "no manifest"; a `--page 2` must not then bless stale pages 1 and 3.
    const corpus = await corpusWithRenderer(72);
    try {
      await corpus.writeSource('Three pages', 3);
      expect((await corpus.render()).fromCache).toBe(false);
      const renderDirectory = join(corpus.root, '02 - Knowledgebase', '_extracted', 'Reports', 'Statement.pdf', 'pages');
      await writeFile(join(renderDirectory, 'pages.json'), JSON.stringify({ expectedPageCount: 3, sourceModifiedMilliseconds: 1 }));

      await corpus.setRenderDpi(144);
      expect((await corpus.render(2)).fromCache).toBe(false);
      expect(existsSync(join(renderDirectory, 'page-1.png')), 'page 1 at the old resolution survived under a manifest vouching for the new one').toBe(false);
      expect(existsSync(join(renderDirectory, 'page-3.png'))).toBe(false);

      expect((await corpus.render()).fromCache, 'one fresh page and two stale ones were served as the document').toBe(false);
      for (const page of [1, 2, 3]) expect(pngWidth(await readFile(join(renderDirectory, `page-${page}.png`)))).toBe(1224);
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });

  test('reads a manifest that names no dpi as the old constant, so an unchanged corpus is not re-rendered', async () => {
    const corpus = await corpusWithRenderer(150);
    try {
      await corpus.writeSource('A statement rendered before render_dpi existed');
      await corpus.render();
      const manifest = await corpus.cacheManifest();
      delete manifest['dpi'];
      const renderDirectory = join(corpus.root, '02 - Knowledgebase', '_extracted', 'Reports', 'Statement.pdf', 'pages');
      await writeFile(join(renderDirectory, 'pages.json'), JSON.stringify(manifest));
      expect((await corpus.render()).fromCache, 'a pre-dpi manifest at the legacy resolution is current').toBe(true);

      await corpus.setRenderDpi(110);
      expect((await corpus.render()).fromCache, 'a pre-dpi manifest is a 150 dpi rendering, not a 110 dpi one').toBe(false);
      expect((await corpus.cacheManifest())['dpi']).toBe(110);
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });

  test('refuses a cache manifest written before the hash, instead of trusting its timestamp', async () => {
    const corpus = await corpusWithRenderer();
    try {
      await corpus.writeSource('A statement rendered by an older vkb');
      await corpus.render();
      const renderDirectory = join(corpus.root, '02 - Knowledgebase', '_extracted', 'Reports', 'Statement.pdf', 'pages');
      await writeFile(join(renderDirectory, 'pages.json'), JSON.stringify({ expectedPageCount: 1, sourceModifiedMilliseconds: Date.now() }));
      expect((await corpus.render()).fromCache, 'an old manifest must be re-rendered, not believed').toBe(false);
      expect(await corpus.cacheManifest()).toHaveProperty('sourceSha256');
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!PDFTOPPM_IS_AVAILABLE)('render_dpi validation', () => {
  test('refuses a dpi outside the range with one message naming the key, instead of rendering at it', async () => {
    const corpus = await corpusWithRenderer(1200);
    try {
      await corpus.writeSource('A statement nobody could read at 1200 dpi');
      await expect(corpus.render()).rejects.toThrow(/render_dpi is 1200 in \.vkb\/config\.json — it takes a whole number between 50 and 300/);
    } finally {
      await rm(corpus.root, { recursive: true, force: true });
    }
  });
});

test('lib/content/Render.ts keys the cache on nothing that is a clock', async () => {
  const source = await readFile(libraryModulePath('content/Render.ts'), 'utf8');
  const cacheManifestBlock = source.slice(source.indexOf('interface RenderCacheManifest'), source.indexOf('const RENDER_CACHE_MANIFEST_FILE'));
  expect(cacheManifestBlock).toContain('sourceSha256');
  expect(cacheManifestBlock).not.toContain('sourceModifiedMilliseconds:');
  expect(existsSync(libraryModulePath('content/Render.ts'))).toBe(true);
});
