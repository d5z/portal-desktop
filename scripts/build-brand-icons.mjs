// pnpm run build:icons <unpacked Figma export> — Being / Icon Library · 04, node 169:44.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const desktop = 'resources/branding';
const web = 'web/public';
const sourceDir = process.argv[2];
if (!sourceDir) throw new Error('Usage: pnpm run build:icons <unpacked Figma export>');
const sizes = {
  Windows: [16, 20, 24, 32, 40, 48, 64, 96, 128, 256],
  macOS: [16, 32, 64, 128, 256, 512, 1024],
  iOS: [40, 58, 60, 76, 80, 87, 120, 152, 167, 180, 1024],
  Android: [48, 72, 96, 144, 192, 512],
};

// Figma keeps spaces around layer separators, e.g. "Being /Windows / 32px.png".
// Check the entire export before writing anything. Never synthesize missing sizes.
const originals = new Map();
for (const file of readdirSync(sourceDir, { recursive: true, withFileTypes: true })) {
  const platform = basename(file.parentPath).trim();
  if (!file.isFile() || !Object.hasOwn(sizes, platform)) continue;
  const key = `${platform}/${file.name.trim()}`;
  if (originals.has(key)) throw new Error(`Duplicate Figma export: ${key}`);
  originals.set(key, join(file.parentPath, file.name));
}
const icons = {};
for (const [platform, dimensions] of Object.entries(sizes)) {
  icons[platform] = {};
  for (const size of dimensions) {
    const key = `${platform}/${size}px.png`;
    const file = originals.get(key);
    if (!file) throw new Error(`Missing Figma export: ${key}`);
    const data = readFileSync(file);
    const image = await loadImage(data);
    if (data.readUInt32BE(0) !== 0x89504e47 || image.width !== size || image.height !== size) {
      throw new Error(`Expected a ${size}×${size} PNG for ${key}`);
    }
    icons[platform][size] = data;
  }
}

// Only monochrome and maskable variants lack dedicated Figma exports.
const master = readFileSync(`${desktop}/app.svg`, 'utf8');
const mark = master
  .match(/<g id="mark"[^>]*>([\s\S]*?)<\/g>/)?.[1]
  .trimEnd()
  .replaceAll('      <path', '  <path');
if (!mark) throw new Error('Missing mark group in app.svg');

// Maskable launchers apply their own silhouette.
const square = master.replace(
  /<path id="Background"[^>]*\/>/,
  '<rect width="336" height="336" fill="url(#plate)"/>',
);
const maskable = square.replace(
  '<g id="mark"',
  '<g transform="translate(33.6 33.6) scale(.8)" id="mark"',
);
const symbol = (fill) =>
  `<svg width="254" height="222" viewBox="41 60 254 222" fill="${fill}" xmlns="http://www.w3.org/2000/svg">${mark}\n</svg>\n`;

async function png(svg, width, height = width, content = width) {
  const inset = (width - content) / 2;
  const source = svg.replace(
    /width="\d+" height="\d+"/,
    `width="${content}" height="${height - 2 * inset}"`,
  );
  const image = await loadImage(Buffer.from(source));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, inset, inset);
  return canvas.toBuffer('image/png');
}

function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((data, i) => {
    const entry = 6 + i * 16;
    const size = sizes.Windows[i];
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images]);
}

const largeIcon = icons.macOS[1024];
writeFileSync(`${desktop}/app-mac.png`, largeIcon);
writeFileSync(`${desktop}/app.png`, largeIcon);
// Let macOS encode the legacy 16/32 px ARGB entries as well as the Retina PNGs.
if (process.platform === 'darwin') {
  const dir = mkdtempSync(join(tmpdir(), 'being-'));
  const iconset = join(dir, 'app.iconset');
  try {
    mkdirSync(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      const file = join(iconset, `icon_${size}x${size}`);
      writeFileSync(file + '.png', icons.macOS[size]);
      writeFileSync(file + '@2x.png', icons.macOS[size * 2]);
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', '-o', desktop + '/app.icns', iconset]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  console.warn('Run build:icons on macOS to refresh app.icns.');
}

const windows = ico(sizes.Windows.map((size) => icons.Windows[size]));
writeFileSync(`${desktop}/app.ico`, windows);
writeFileSync(`${web}/favicon.ico`, windows);

for (const color of ['black', 'white']) {
  const glyph = symbol(color === 'black' ? '#121318' : '#FFFBF4');
  const name = color === 'black' ? 'logo' : 'logo-white';
  writeFileSync(`${desktop}/${name}.png`, await png(glyph, 987, 870));
  const frames = await Promise.all(sizes.Windows.map((size) => png(glyph, size)));
  writeFileSync(`${desktop}/logo-${color}.ico`, ico(frames));
  for (const factor of [1, 2]) {
    const suffix = factor === 1 ? '.png' : '@2x.png';
    writeFileSync(`${desktop}/tray-${color}${suffix}`, await png(glyph, 18 * factor, 16 * factor));
    // Keep the mark within the central 62.5% of a Windows notification.
    writeFileSync(
      `${desktop}/notification-${color}${suffix}`,
      await png(glyph, 64 * factor, 64 * factor, 40 * factor),
    );
  }
}
for (const factor of [1, 2]) {
  const suffix = factor === 1 ? '.png' : '@2x.png';
  writeFileSync(
    `${desktop}/trayTemplate${suffix}`,
    await png(symbol('#000'), 20 * factor, 18 * factor),
  );
}
writeFileSync('desktop/renderer/shared/components/letter/butterfly.svg', symbol('#121318'));

for (const size of sizes.Android) {
  writeFileSync(`${web}/icons/app-${size}.png`, icons.Android[size]);
}
// The 64 CSS px install preview also needs 1×, 2× and 4× frames.
for (const size of [64, 128, 256]) {
  writeFileSync(`${web}/icons/app-${size}.png`, icons.Windows[size]);
}
for (const size of [192, 512]) {
  writeFileSync(`${web}/icons/app-maskable-${size}.png`, await png(maskable, size));
}
for (const size of sizes.iOS) {
  const suffix = size === 180 ? '' : `-${size}`;
  writeFileSync(`${web}/icons/apple-touch-icon${suffix}.png`, icons.iOS[size]);
}
