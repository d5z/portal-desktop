// Invoked by Forge with Electron's ASAR-aware Node runtime, on every platform.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parse } = require('parse5');
const { cssResourceUrls } = require('./css-resource-urls.cjs');
const [resources, renderer, ...external] = process.argv.slice(2);
const keyring = path.resolve(resources, 'town-keyring', 'keyring.node');
if (typeof require(keyring).AsyncEntry !== 'function') throw new Error('Missing Town keyring binding');
const archive = path.join(resources, 'app.asar');
const { main } = JSON.parse(fs.readFileSync(path.join(archive, 'package.json'), 'utf8'));
const mainCode = fs.readFileSync(path.join(archive, main), 'utf8');
if (/desktop[\\/]+(?:generated|renderer)[\\/"']/.test(mainCode)) {
  throw new Error('Packaged main process still refers to a source-tree renderer path');
}
const expected = new Map();
function compareTree(source, target) {
  if (fs.statSync(source).isDirectory()) {
    for (const name of fs.readdirSync(source)) compareTree(path.join(source, name), path.join(target, name));
  } else expected.set(target, source);
}
const vite = path.join(archive, '.vite');
compareTree('.vite/build', path.join(vite, 'build'));
compareTree('.vite/renderer', path.join(vite, 'renderer'));
const publicRoot = path.join(vite, 'renderer', renderer);
compareTree('desktop/generated', publicRoot);
for (const retired of ['chat.html', 'chat.js', 'loom.html']) {
  if (fs.existsSync(path.join(publicRoot, retired))) throw new Error('Retired entry in app.asar: ' + retired);
}

// The file comparison below alone would miss an entire omitted license bundle.
for (const [file, notice] of [
  [path.join(vite, 'build', 'MAIN-LICENSES.txt'), 'node_modules/ws/LICENSE'],
  [path.join(publicRoot, 'RENDERER-LICENSES.txt'), 'node_modules/@deepseek-ai/dsh-client-ui-renderer/LICENSE'],
  [path.join(publicRoot, 'RENDERER-LICENSES.txt'), 'scripts/licenses/qrcode-generator/LICENSE'],
  [path.join(publicRoot, 'THIRD-PARTY-LICENSES.txt'), 'node_modules/echarts/NOTICE'],
  [path.join(publicRoot, 'RENDERER-LICENSES.txt'), 'scripts/licenses/ahooks/LICENSE'],
]) {
  if (!fs.readFileSync(file).includes(fs.readFileSync(notice))) throw new Error(`${file} is missing ${notice}`);
}
for (const source of external) compareTree(source, path.join(resources, path.basename(source)));
for (const [target, source] of expected) {
  const original = fs.readFileSync(source), packaged = fs.readFileSync(target);
  if (packaged.equals(original)) continue;
  // osx-sign re-signs bundled interpreters and native modules after copying.
  // Their signature bytes change; scripts/data must still match exactly.
  if (process.platform === 'darwin' && (target === path.join(resources, 'macos-window.node') || target === keyring ||
      target.startsWith(path.join(resources, 'portal-runtime') + path.sep)) &&
      ['feedface','cefaedfe','feedfacf','cffaedfe','cafebabe','bebafeca','cafebabf','bfbafeca'].includes(original.subarray(0,4).toString('hex'))) {
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', target], {stdio:'pipe'});
    continue;
  }
  throw new Error('Packaged file differs from build output: ' + target);
}
// Verify local links after Vite rewrites them, including hashed assets and fonts.
let links = 0;
for (const file of expected.keys()) {
  if (!file.startsWith(publicRoot + path.sep) || !/\.(css|html)$/.test(file)) continue;
  const code = fs.readFileSync(file, 'utf8'), refs = [];
  if (file.endsWith('.html')) {
    const nodes = [parse(code)];
    for (const node of nodes) {
      nodes.push(...(node.childNodes || []));
      for (const attr of node.attrs || []) {
        if (attr.name === 'src' || (node.tagName === 'link' && attr.name === 'href')) refs.push(attr.value);
      }
    }
  } else {
    refs.push(...cssResourceUrls(code));
  }
  const base = 'beings://desktop/' + path.relative(publicRoot, file).split(path.sep).join('/');
  for (const ref of refs) {
    const url = new URL(ref, base);
    if (url.protocol !== 'beings:' || !['desktop', 'chat'].includes(url.hostname)) continue;
    const target = url.hostname === 'desktop' && url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (!fs.statSync(path.join(publicRoot, target), { throwIfNoEntry: false })?.isFile()) throw new Error('Broken packaged link: ' + file + ' -> ' + ref);
    links++;
  }
}
console.log(`Verified ${expected.size} packaged files and ${links} local resource links.`);
