export interface PixelSize {
  width:  number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readBigEndian32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) >>> 0) + (bytes[offset + 1]! << 16) + (bytes[offset + 2]! << 8) + bytes[offset + 3]!;
}

function readBigEndian16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) + bytes[offset + 1]!;
}

/** PNG puts IHDR first by specification, so width and height sit at fixed offsets 16 and 20. */
function pngPixelSize(bytes: Uint8Array): PixelSize | null {
  if (bytes.length < 24) return null;
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return null;
  if (String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!) !== 'IHDR') return null;
  const width = readBigEndian32(bytes, 16);
  const height = readBigEndian32(bytes, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * Walks the segment chain to the first SOFn frame header. Standalone markers carry no length, and a
 * length below 2 would never advance the cursor (a hang on a malformed file).
 */
function jpegPixelSize(bytes: Uint8Array): PixelSize | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let cursor = 2;
  while (cursor + 3 < bytes.length) {
    if (bytes[cursor] !== 0xff) return null; // out of step with the segment chain: stop rather than guess
    // Any number of 0xFF fill bytes may precede a marker.
    let markerOffset = cursor + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) markerOffset++;
    const marker = bytes[markerOffset];
    if (marker === undefined) return null;
    // TEM (0x01) and RST0–RST7 (0xD0–0xD7) stand alone; SOI/EOI cannot appear here meaningfully.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      cursor = markerOffset + 1;
      continue;
    }
    if (markerOffset + 2 >= bytes.length) return null;
    const segmentLength = readBigEndian16(bytes, markerOffset + 1);
    if (segmentLength < 2) return null;
    // SOF0–SOF15, minus the three codes in that range that are not frame headers: DHT (0xC4),
    // JPG (0xC8) and DAC (0xCC).
    const isFrameHeader = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrameHeader) {
      // precision(1) height(2) width(2), immediately after the length.
      if (markerOffset + 8 >= bytes.length) return null;
      const height = readBigEndian16(bytes, markerOffset + 4);
      const width = readBigEndian16(bytes, markerOffset + 6);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    // Start of scan: no frame header follows.
    if (marker === 0xda) return null;
    cursor = markerOffset + 1 + segmentLength;
  }
  return null;
}

/**
 * The pixel size a PNG or JPEG declares in its header, without decoding it. Every uncertain branch
 * answers null: a wrong dimension is worse than an absent one.
 */
function pixelSizeOfImage(bytes: Uint8Array): PixelSize | null {
  return pngPixelSize(bytes) ?? jpegPixelSize(bytes);
}

export const ImageHeaderUtil = { pixelSizeOfImage } as const;
