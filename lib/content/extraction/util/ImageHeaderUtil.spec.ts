import { describe, expect, test } from 'bun:test';
import { jpegHeaders, tinyPng }   from '../../../tooling/dev/TinyImage';
import { ImageHeaderUtil }        from './ImageHeaderUtil';

const { pixelSizeOfImage } = ImageHeaderUtil;

describe('the pixel size an image declares in its own header', () => {
  test('reads a PNG\'s IHDR', () => {
    expect(pixelSizeOfImage(tinyPng(640, 480))).toEqual({ width: 640, height: 480 });
  });

  test('walks a JPEG\'s segments to the first frame header', () => {
    expect(pixelSizeOfImage(jpegHeaders(1024, 768))).toEqual({ width: 1024, height: 768 });
  });

  test('answers null for anything it is not certain about, rather than a plausible number', () => {
    expect(pixelSizeOfImage(new Uint8Array(0))).toBeNull();
    expect(pixelSizeOfImage(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBeNull();
    const notReallyPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x44, 0x41, 0x54, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(pixelSizeOfImage(notReallyPng)).toBeNull();
  });

  test('terminates on a JPEG whose segment length would never advance the cursor', () => {
    // A zero-length segment would turn the marker walk into a hang.
    const zeroLengthSegment = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11]);
    expect(pixelSizeOfImage(zeroLengthSegment)).toBeNull();
  });

  /** Every uncertain path is null: a wrong dimension sends a reader to tile a grid that does not exist. */
  test('a PNG truncated before its IHDR fields is null, not a partial read', () => {
    expect(pixelSizeOfImage(tinyPng(640, 480).slice(0, 23))).toBeNull();
  });

  test('a declared dimension of zero is null, in either format', () => {
    const pngWithZeroWidth = tinyPng(640, 480);
    pngWithZeroWidth.set([0, 0, 0, 0], 16);
    expect(pixelSizeOfImage(pngWithZeroWidth)).toBeNull();
    const jpegWithZeroHeight = jpegHeaders(1024, 768);
    const frameHeaderOffset = jpegWithZeroHeight.indexOf(0xc0, 2) + 3;
    jpegWithZeroHeight.set([0, 0], frameHeaderOffset);
    expect(pixelSizeOfImage(jpegWithZeroHeight)).toBeNull();
  });

  test('a JPEG that goes out of step with its segment chain stops rather than guessing', () => {
    // A corrupted APP0 length walks the cursor off the marker boundary.
    const outOfStep = jpegHeaders(1024, 768);
    outOfStep[5] = 0x40;
    expect(pixelSizeOfImage(outOfStep)).toBeNull();
  });

  test('a JPEG whose scan begins before any frame header is null', () => {
    expect(pixelSizeOfImage(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });

  test('a standalone marker carries no length and does not stall the walk', () => {
    // RST0 has no length field.
    const withRestartMarker = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xd0,
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x01,
      0x2c,
      0x01,
      0x90,
      0x03,
      0x01,
      0x22,
      0x00,
      0x02,
      0x11,
      0x01,
      0x03,
      0x11,
      0x01,
    ]);
    expect(pixelSizeOfImage(withRestartMarker)).toEqual({ width: 400, height: 300 });
  });

  test('fill bytes before a marker are skipped rather than read as one', () => {
    const withFillBytes = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xff,
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x01,
      0x2c,
      0x01,
      0x90,
      0x03,
      0x01,
      0x22,
      0x00,
      0x02,
      0x11,
      0x01,
      0x03,
      0x11,
      0x01,
    ]);
    expect(pixelSizeOfImage(withFillBytes)).toEqual({ width: 400, height: 300 });
  });

  test('a format this does not read answers the same way as a broken one', () => {
    expect(pixelSizeOfImage(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x90, 0x01, 0x2c, 0x01]))).toBeNull();
  });
});
