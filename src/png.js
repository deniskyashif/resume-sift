// Minimal PNG encoder for page images sent to OCR: 8-bit grayscale or RGB, no dependencies.
import { deflateSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

/** @param {Buffer} buf */
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} type @param {Buffer} data */
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * Encodes raw pixels as PNG.
 * @param {{ width: number, height: number, channels: 1 | 3, pixels: Uint8Array }} image
 */
export function encodePng({ width, height, channels, pixels }) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // Each row starts with filter type 0 (none).
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 1 ? 0 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// pdf.js image kinds.
const GRAYSCALE_1BPP = 1;
const RGB_24BPP = 2;
const RGBA_32BPP = 3;

/**
 * Converts a decoded pdf.js image to 8-bit pixels, shrinking it so the longer side is at most `maxSide`.
 * @param {{ width: number, height: number, kind: number, data: Uint8Array | Uint8ClampedArray }} img
 * @param {number} maxSide
 * @returns {{ width: number, height: number, channels: 1 | 3, pixels: Uint8Array } | null}
 */
export function toPixels(img, maxSide) {
  const { width, height, kind, data } = img;
  if (![GRAYSCALE_1BPP, RGB_24BPP, RGBA_32BPP].includes(kind)) {
    return null;
  }
  const step = Math.max(1, Math.ceil(Math.max(width, height) / maxSide));
  const w = Math.floor(width / step);
  const h = Math.floor(height / step);
  /** @type {1 | 3} */
  const channels = kind === GRAYSCALE_1BPP ? 1 : 3;
  const pixels = new Uint8Array(w * h * channels);
  const rowBytes = (width + 7) >> 3;
  const src = kind === RGBA_32BPP ? 4 : 3;
  for (let y = 0; y < h; y++) {
    const sy = y * step;
    for (let x = 0; x < w; x++) {
      const sx = x * step;
      const o = (y * w + x) * channels;
      if (kind === GRAYSCALE_1BPP) {
        // pdf.js stores set bits as white.
        pixels[o] = data[sy * rowBytes + (sx >> 3)] & (0x80 >> (sx & 7)) ? 255 : 0;
      } else {
        const i = (sy * width + sx) * src;
        pixels[o] = data[i];
        pixels[o + 1] = data[i + 1];
        pixels[o + 2] = data[i + 2];
      }
    }
  }
  return { width: w, height: h, channels, pixels };
}
