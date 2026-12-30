import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJSON = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const manifest = readJSON('package.json');
const lock = parse(readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')).importers['.'];
for (const group of ['dependencies', 'devDependencies']) {
  const declared = manifest[group] ?? {};
  const locked = lock[group] ?? {};
  for (const name of new Set([...Object.keys(declared), ...Object.keys(locked)])) {
    if (declared[name] !== locked[name]?.specifier) throw new Error(`${name}: package.json 与锁文件不一致，请更新 pnpm-lock.yaml。`);
    const pkg = readJSON(`node_modules/${name}/package.json`);
    // pnpm records an npm alias as the target package name and version.
    const installed = declared[name].startsWith('npm:') ? `${pkg.name}@${pkg.version}` : pkg.version;
    const expected = locked[name].version.split('(')[0];
    if (installed !== expected) throw new Error(`${name}: 已安装 ${installed}，锁文件要求 ${expected}；请运行 pnpm install --frozen-lockfile 后重试。`);
  }
}
console.log('Desktop direct dependencies match pnpm-lock.yaml.');
