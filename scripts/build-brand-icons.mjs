// Figma 302:227 provides the SVG masters and 312:227 the platform and Mark exports.
import { loadImage } from '@napi-rs/canvas';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';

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
const markSizes = [...sizes.Windows, 18, 36, 1024];
const required = { ...sizes, black: markSizes, white: markSizes };

// Figma keeps spaces around layer separators, e.g. "Being /Windows / 32px.png".
// Dev Mode may nest same-named Mark files. Identify those by their PNG dimensions.
const icons = Object.fromEntries(Object.keys(required).map((platform) => [platform, {}]));
const appSvg = readFileSync(join(sourceDir, 'app.svg'));
const markSvg = readFileSync(join(sourceDir, 'mark.svg'));
for (const file of readdirSync(sourceDir, { recursive: true, withFileTypes: true })) {
  if (!file.isFile() || file.name.startsWith('.') || !file.name.endsWith('.png')) continue;
  const path = join(file.parentPath, file.name);
  const folder = relative(sourceDir, path).split(sep)[0];
  const mark = folder === 'black' || folder === 'white';
  const platform = mark ? folder : basename(file.parentPath).trim();
  if (!Object.hasOwn(icons, platform)) continue;
  const data = readFileSync(path);
  const { width, height } = await loadImage(data);
  if (
    data.readUInt32BE(0) !== 0x89504e47 ||
    width !== height ||
    (!mark && file.name.trim() !== `${width}px.png`)
  ) {
    throw new Error(`Invalid Figma PNG or size: ${path}`);
  }
  if (icons[platform][width]) throw new Error(`Duplicate Figma export: ${platform}/${width}px`);
  icons[platform][width] = data;
}

// Check the entire export before writing anything. Never synthesize missing sizes.
for (const [platform, dimensions] of Object.entries(required)) {
  for (const size of dimensions) {
    if (!icons[platform][size]) throw new Error(`Missing Figma export: ${platform}/${size}px`);
  }
}

function ico(frames) {
  const images = sizes.Windows.map((size) => frames[size]);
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
writeFileSync(`${desktop}/app.svg`, appSvg);
writeFileSync('desktop/renderer/shared/components/letter/butterfly.svg', markSvg);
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

const windows = ico(icons.Windows);
writeFileSync(`${desktop}/app.ico`, windows);
writeFileSync(`${web}/favicon.ico`, windows);

for (const color of ['black', 'white']) {
  const frames = icons[color];
  const name = color === 'black' ? 'logo' : 'logo-white';
  writeFileSync(`${desktop}/${name}.png`, frames[1024]);
  writeFileSync(`${desktop}/logo-${color}.ico`, ico(frames));
  for (const factor of [1, 2]) {
    const suffix = factor === 1 ? '.png' : '@2x.png';
    writeFileSync(`${desktop}/tray-${color}${suffix}`, frames[18 * factor]);
    writeFileSync(`${desktop}/notification-${color}${suffix}`, frames[64 * factor]);
    if (color === 'black') writeFileSync(`${desktop}/trayTemplate${suffix}`, frames[18 * factor]);
  }
}

for (const size of sizes.Android) {
  writeFileSync(`${web}/icons/app-${size}.png`, icons.Android[size]);
}
// The 64 CSS px install preview also needs 1×, 2× and 4× frames.
for (const size of [64, 128, 256]) {
  writeFileSync(`${web}/icons/app-${size}.png`, icons.Windows[size]);
}
for (const size of sizes.iOS) {
  const suffix = size === 180 ? '' : `-${size}`;
  writeFileSync(`${web}/icons/apple-touch-icon${suffix}.png`, icons.iOS[size]);
}
