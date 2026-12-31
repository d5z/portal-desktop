import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const asset = (name: string) => readFileSync('resources/branding/' + name);

// Compare the visible artwork, not the nominal icon size or faint glow.
async function visibleWidth(data: Buffer) {
  const image = await loadImage(data);
  const { width, height } = image;
  const ctx = createCanvas(width, height).getContext('2d');
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  let left = width;
  let right = -1;
  for (let i = 0; i < width * height; i++) {
    if (pixels[i * 4 + 3] < 60) continue;
    left = Math.min(left, i % width);
    right = Math.max(right, i % width);
  }
  return (right - left + 1) / width;
}

it('keeps macOS launcher margins while filling the menu bar template', async () => {
  expect(await visibleWidth(asset('app-mac.png'))).toBeCloseTo(824 / 1024, 2);
  for (const suffix of ['', '@2x']) {
    expect(await visibleWidth(asset('trayTemplate' + suffix + '.png'))).toBeGreaterThanOrEqual(0.9);
  }
});

it('fills every Windows taskbar and tray size in both themes', async () => {
  for (const color of ['black', 'white']) {
    const ico = asset('logo-' + color + '.ico');
    const count = ico.readUInt16LE(4);
    expect(count).toBe(10);
    for (let i = 0; i < count; i++) {
      const entry = 6 + 16 * i;
      const start = ico.readUInt32LE(entry + 12);
      const frame = ico.subarray(start, start + ico.readUInt32LE(entry + 8));
      expect(await visibleWidth(frame)).toBeGreaterThanOrEqual(0.9);
    }
    for (const suffix of ['', '@2x']) {
      expect(await visibleWidth(asset('tray-' + color + suffix + '.png'))).toBeGreaterThanOrEqual(
        0.9,
      );
    }
  }
});
