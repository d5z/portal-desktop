import { existsSync, lstatSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') process.exit(0);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binDir = path.join(root, 'node_modules/.bin');

const links = {
  vitest: path.join(root, 'scripts/vitest-bin.mjs'),
  vite: path.join(root, 'scripts/vite-bin.mjs'),
};

for (const [name, target] of Object.entries(links)) {
  const real = name === 'vitest'
    ? path.join(root, 'node_modules/vitest/vitest.mjs')
    : path.join(root, 'node_modules/vite/bin/vite.js');
  if (!existsSync(real) || !existsSync(binDir)) continue;

  const link = path.join(binDir, name);
  const relative = path.relative(binDir, target);
  if (existsSync(link) && lstatSync(link).isSymbolicLink() && readlinkSync(link) === relative) continue;

  rmSync(link, { force: true });
  symlinkSync(relative, link);
}
