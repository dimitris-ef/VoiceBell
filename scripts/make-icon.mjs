// Draws the VoiceBell logo and every image made from it:
//   docs/logo.svg            the source (a bell sending out sound waves)
//   build/icon.png           1024x1024 app icon for the installers
//   src/logo.png             256x256 for the app's own windows
//   src/tray.png, @2x        tray icon
//   docs/social-preview.png  1280x640 GitHub social preview
//   node scripts/make-icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = (p) => path.join(root, p);

// Bell centred at (bx, by); waves come out of its right side.
function mark({ bx = 438, by = 512, waves = 2, stroke = 46, color = '#fff' } = {}) {
  const top = by - 215;
  const bell = `
    <path d="M ${bx - 150} ${by + 130}
             C ${bx - 118} ${by + 92}, ${bx - 112} ${by + 52}, ${bx - 112} ${by - 20}
             C ${bx - 112} ${by - 130}, ${bx - 62} ${top + 18}, ${bx} ${top + 18}
             C ${bx + 62} ${top + 18}, ${bx + 112} ${by - 130}, ${bx + 112} ${by - 20}
             C ${bx + 112} ${by + 52}, ${bx + 118} ${by + 92}, ${bx + 150} ${by + 130} Z" fill="${color}"/>
    <rect x="${bx - 172}" y="${by + 118}" width="344" height="52" rx="26" fill="${color}"/>
    <circle cx="${bx}" cy="${by + 205}" r="44" fill="${color}"/>
    <circle cx="${bx}" cy="${top + 6}" r="30" fill="${color}"/>`;
  const arc = (r, opacity) => {
    const a = (34 * Math.PI) / 180;
    const x1 = bx + r * Math.cos(-a), y1 = by - 20 + r * Math.sin(-a);
    const x2 = bx + r * Math.cos(a), y2 = by - 20 + r * Math.sin(a);
    return `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" opacity="${opacity}"/>`;
  };
  const arcs = [arc(222, 0.95), arc(306, 0.6)].slice(0, waves).join('');
  return bell + arcs;
}

const defs = `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#9b8cff"/>
      <stop offset="1" stop-color="#5b45e6"/>
    </linearGradient>
    <radialGradient id="shine" cx="0.3" cy="0.2" r="0.8">
      <stop offset="0" stop-color="#fff" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
  </defs>`;

const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">${defs}
  <rect x="32" y="32" width="960" height="960" rx="220" fill="url(#bg)"/>
  <rect x="32" y="32" width="960" height="960" rx="220" fill="url(#shine)"/>
  ${mark()}
</svg>
`;

// Tray: no background tile (it sits on the taskbar), one thick wave so it reads at 16px.
const tray = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">${defs}
  <circle cx="512" cy="512" r="490" fill="url(#bg)"/>
  ${mark({ bx: 452, by: 520, waves: 1, stroke: 70 })}
</svg>
`;

const social = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640" width="1280" height="640">${defs}
  <rect width="1280" height="640" fill="#17171c"/>
  <g transform="translate(110 150) scale(0.33)">
    <rect x="32" y="32" width="960" height="960" rx="220" fill="url(#bg)"/>
    <rect x="32" y="32" width="960" height="960" rx="220" fill="url(#shine)"/>
    ${mark()}
  </g>
  <text x="510" y="290" font-family="Segoe UI, Inter, Helvetica, Arial, sans-serif" font-size="96" font-weight="700" fill="#ececf1">VoiceBell</text>
  <text x="514" y="360" font-family="Segoe UI, Inter, Helvetica, Arial, sans-serif" font-size="34" fill="#a99ffb">Your AI agents tell you out loud</text>
  <text x="514" y="408" font-family="Segoe UI, Inter, Helvetica, Arial, sans-serif" font-size="34" fill="#a99ffb">when they finish or need you.</text>
  <text x="514" y="480" font-family="Segoe UI, Inter, Helvetica, Arial, sans-serif" font-size="26" fill="#9a9aa8">Local voice · voice answers · MCP · Windows and Linux</text>
</svg>
`;

fs.mkdirSync(out('docs'), { recursive: true });
fs.mkdirSync(out('build'), { recursive: true });
fs.writeFileSync(out('docs/logo.svg'), logo);
const png = (svg, size, file) => sharp(Buffer.from(svg), { density: 300 }).resize(size, size).png().toFile(out(file));
await png(logo, 1024, 'build/icon.png');
await png(logo, 256, 'src/logo.png');
await png(tray, 16, 'src/tray.png');
await png(tray, 32, 'src/tray@2x.png');
await sharp(Buffer.from(social)).png().toFile(out('docs/social-preview.png'));
console.log('wrote docs/logo.svg, build/icon.png, src/logo.png, src/tray.png, src/tray@2x.png, docs/social-preview.png');
