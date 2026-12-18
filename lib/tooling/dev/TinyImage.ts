/**
 * Real image bytes for tests, built without an image library. `tinyPng` is a genuine PNG (real CRCs
 * and zlib data); `jpegHeaders` stops at the headers, since nothing in vkb decodes a scanline.
 */
import { deflateSync } from 'zlib';

/** CRC-32 as the PNG specification defines it. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, body: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([...type].map((character) => character.charCodeAt(0)));
  const chunk = new Uint8Array(12 + body.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, body.length);
  chunk.set(typeBytes, 4);
  chunk.set(body, 8);
  view.setUint32(8 + body.length, crc32(new Uint8Array([...typeBytes, ...body])));
  return chunk;
}

/** A greyscale PNG; `fillByte` changes the bytes but not the dimensions ("same picture, different bytes"). */
export function tinyPng(width: number, height: number, fillByte = 0): Uint8Array {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit, greyscale, no interlace
  // One filter byte plus one sample per pixel, per scanline.
  const raw = new Uint8Array(height * (1 + width));
  for (let row = 0; row < height; row++) raw.fill(fillByte, row * (1 + width) + 1, (row + 1) * (1 + width));
  const pixels = deflateSync(Buffer.from(raw));
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...pngChunk('IHDR', header),
    ...pngChunk('IDAT', new Uint8Array(pixels)),
    ...pngChunk('IEND', new Uint8Array(0)),
  ]);
}

/** A JPEG's headers: SOI, an APP0 the marker walk has to step over, SOF0 with the size, then SOS. */
export function jpegHeaders(width: number, height: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const startOfFrame = [
    0xff,
    0xc0,
    0x00,
    0x11,
    8,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    3,
    1,
    0x11,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ];
  return new Uint8Array([0xff, 0xd8, ...app0, ...startOfFrame, 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]);
}
