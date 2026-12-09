// Makes every image VoiceBell needs from the master logo, docs/logo.png
// (a 1024x1024 PNG with a transparent background):
//   build/icon.png           1024x1024 app icon for the installers
//   src/logo.png             256x256 for the app's own windows
//   src/tray.png, @2x        tray icon (16 and 32 px)
//   docs/social-preview.png  1280x640 GitHub social preview
//   node scripts/make-icon.mjs [new-logo-image]
// Pass an image to replace the master logo first (any size, square, transparent corners).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = (p) => path.join(root, p);
const master = out('docs/logo.png');

if (process.argv[2]) {
  await sharp(process.argv[2]).resize(1024, 1024, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toFile(master + '.tmp');
  fs.renameSync(master + '.tmp', master);
}

const logo = fs.readFileSync(master);
const png = (size, file) => sharp(logo).resize(size, size, { kernel: 'lanczos3' }).png().toFile(out(file));

fs.mkdirSync(out('build'), { recursive: true });
await png(1024, 'build/icon.png');
await png(256, 'src/logo.png');
await png(16, 'src/tray.png');
await png(32, 'src/tray@2x.png');

// Social preview: the logo on the left, name and tagline on the right.
const font = 'Segoe UI, Inter, Helvetica, Arial, sans-serif';
const text = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640">
  <rect width="1280" height="640" fill="#17171c"/>
  <text x="510" y="290" font-family="${font}" font-size="96" font-weight="700" fill="#ececf1">VoiceBell</text>
  <text x="514" y="360" font-family="${font}" font-size="34" fill="#a99ffb">Your AI agents tell you out loud</text>
  <text x="514" y="408" font-family="${font}" font-size="34" fill="#a99ffb">when they finish or need you.</text>
  <text x="514" y="480" font-family="${font}" font-size="26" fill="#9a9aa8">Local voice · voice answers · MCP · Windows and Linux</text>
</svg>`);
const badge = await sharp(logo).resize(340, 340).png().toBuffer();
await sharp(text).composite([{ input: badge, left: 110, top: 150 }]).png().toFile(out('docs/social-preview.png'));

console.log('wrote build/icon.png, src/logo.png, src/tray.png, src/tray@2x.png, docs/social-preview.png');
