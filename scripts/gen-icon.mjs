// Generates a simple 1024x1024 source PNG for Tauri icon generation.
// No external dependencies — hand-builds a PNG with zlib deflate.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const SIZE = 1024;

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

// Build RGBA raster: dark rounded square with a blue accent diagonal.
const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));
for (let y = 0; y < SIZE; y++) {
  const rowStart = y * (1 + SIZE * 4);
  raw[rowStart] = 0; // filter type 0
  for (let x = 0; x < SIZE; x++) {
    const p = rowStart + 1 + x * 4;
    // rounded corners mask
    const margin = 80;
    const inside =
      x > margin && x < SIZE - margin && y > margin && y < SIZE - margin;
    if (!inside) {
      raw[p] = 0; raw[p+1] = 0; raw[p+2] = 0; raw[p+3] = 0;
      continue;
    }
    // gradient background
    const accent = (x + y) / (SIZE * 2);
    raw[p] = Math.round(30 + accent * 20);
    raw[p+1] = Math.round(30 + accent * 90);
    raw[p+2] = Math.round(46 + accent * 180);
    raw[p+3] = 255;
  }
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;   // bit depth
ihdr[9] = 6;   // color type RGBA
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);

mkdirSync('src-tauri/icons', { recursive: true });
writeFileSync('src-tauri/icons/source.png', png);
console.log('Wrote src-tauri/icons/source.png');
