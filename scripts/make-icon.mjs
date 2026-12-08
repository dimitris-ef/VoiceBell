// Draws build/icon.png (512x512) - the app icon used by the installers.
//   node scripts/make-icon.mjs
// Same look as the tray icon: a blue-violet disc with a white bell.
import fs from 'node:fs';
import zlib from 'node:zlib';

const S = 512;
const px = Buffer.alloc(S * S * 4);
const c = S / 2;

// Signed distance helpers (in pixels), used with a 1px soft edge for anti-aliasing.
const clamp = (v) => Math.max(0, Math.min(1, v));
const disc = (x, y, cx, cy, r) => clamp(r - Math.hypot(x - cx, y - cy) + 0.5);

function bell(x, y) {
  const dx = Math.abs(x - c);
  let a = disc(x, y, c, 220, 88); // dome
  if (y >= 220 && y <= 350) {
    const t = (y - 220) / 130;
    a = Math.max(a, clamp(88 + 62 * t * t - dx + 0.5)); // flaring sides
  }
  if (y >= 340 && y <= 368) a = Math.max(a, clamp(162 - dx + 0.5) * clamp(Math.min(y - 340, 368 - y) + 0.5)); // rim
  a = Math.max(a, disc(x, y, c, 392, 30)); // clapper
  a = Math.max(a, disc(x, y, c, 128, 20)); // knob
  return a;
}

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const bg = disc(x, y, c, c, 240);
    const fg = bell(x, y) * bg;
    // blue-violet #5b8bf7 -> white
    px[i] = Math.round(0x5b + (255 - 0x5b) * fg);
    px[i + 1] = Math.round(0x8b + (255 - 0x8b) * fg);
    px[i + 2] = Math.round(0xf7 + (255 - 0xf7) * fg);
    px[i + 3] = Math.round(255 * bg);
  }
}

// Minimal PNG writer (RGBA, 8-bit).
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let k = n;
  for (let j = 0; j < 8; j++) k = k & 1 ? 0xedb88320 ^ (k >>> 1) : k >>> 1;
  return k >>> 0;
});
const crc = (buf) => { let k = 0xffffffff; for (const b of buf) k = crcTable[(k ^ b) & 0xff] ^ (k >>> 8); return (k ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, sum]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]);
fs.mkdirSync(new URL('../build/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../build/icon.png', import.meta.url), png);
console.log('wrote build/icon.png');
