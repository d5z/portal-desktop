// Exercise the archives a plugin author or Web operator actually receives.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { parse } from 'parse5';
import { list } from 'tar';
import pkg from '../package.json' with { type: 'json' };

const project = ['LICENSE', 'NOTICE'];
const assets = {
  'React-Bits-LICENSE.md': 'desktop/renderer/shared/components/react-bits-stack/LICENSE.md',
  'Animate-UI-LICENSE.md': 'desktop/renderer/shared/components/animate-ui.LICENSE.md',
  'Lucide-LICENSE.txt': 'desktop/renderer/shared/icons/lucide.LICENSE',
  'Lobe-Icons-LICENSE.txt': 'desktop/renderer/shared/icons/lobe-icons.LICENSE',
};
const webNotices = [...project, ...Object.keys(assets), 'THIRD-PARTY-LICENSES.txt'];

async function tarFiles(file, prefix) {
  const files = {};
  await list({
    file,
    async onEntry(entry) {
      assert.ok(entry.path.startsWith(prefix), entry.path);
      if (entry.type === 'File') files[entry.path.slice(prefix.length)] = Buffer.from(await entry.bytes());
    },
  });
  return files;
}

assert.equal(pkg.license, 'Apache-2.0');
assert.equal(pkg.author, 'Dimension 5 Pte. Ltd.');
assert.match(readFileSync('LICENSE', 'utf8'), /Apache License\s+Version 2\.0, January 2004/);
assert.ok(readFileSync('NOTICE', 'utf8').includes(pkg.author));
for (const directory of ['.', 'scripts/portal-runtime/pi']) {
  assert.equal(JSON.parse(readFileSync(directory + '/package.json')).license, pkg.license);
  assert.ok(readFileSync(directory + '/pnpm-lock.yaml', 'utf8').includes('lockfileVersion:'));
}

const { filename } = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, '--dir', 'plugins/sdk', 'pack', '--json', '--pack-destination', '../../out',
]));
const sdk = await tarFiles(filename, 'package/');
const server = await tarFiles('out/town-web.tar.gz', 'web/');
const site = unzipSync(readFileSync('out/town-web-oss.zip'));

const declarations = readdirSync('plugins/sdk').filter(name => name.endsWith('.d.ts'));
assert.ok(declarations.includes(JSON.parse(sdk['package.json']).types), 'SDK types entry must resolve to a declaration');
for (const name of declarations) {
  assert.ok(sdk[name] && readFileSync('plugins/sdk/' + name).equals(sdk[name]), `SDK needs the current ${name}`);
}
const serverFiles = ['README.md', 'being-home-login.md', 'server.mjs', 'proxy.mjs'];
assert.deepEqual(Object.keys(server).filter(name => !name.startsWith('public/')).sort(), [
  ...webNotices, 'package.json', ...serverFiles, 'attachment-api.mjs',
].sort());
for (const name of serverFiles) {
  assert.ok(readFileSync('web/' + name).equals(server[name]), `Web server needs the current ${name}`);
}
assert.ok(readFileSync('out/web/attachment-api.mjs').equals(server['attachment-api.mjs']), 'Web server needs the bundled attachment API');
assert.ok(readFileSync('web/being-home-login.md').equals(site['being-home-login.md']), 'Static site needs the login guide');

// Resolve each Vite entry from the delivered archive, including deployments under a subdirectory.
const base = new URL('https://example.org/town/');
for (const [label, files, prefix] of [['server', server, 'public/'], ['site', site, '']]) {
  const runtime = files[prefix + 'iui-runtime.html'];
  assert.ok(runtime && readFileSync('web/public/iui-runtime.html').equals(runtime), `${label} needs the current iui-runtime.html`);
  assert.equal(files[prefix + 'chat.html'], undefined, label + ' contains the retired document');
  for (const page of ['index.html', 'conversation.html']) {
    const html = files[prefix + page];
    assert.ok(html?.length, `${label} needs ${page}`);
    const nodes = [parse(Buffer.from(html).toString())];
    let hasScript = false;
    for (const node of nodes) {
      nodes.push(...(node.childNodes || []));
      if (node.tagName !== 'script' && node.tagName !== 'link') continue;
      const ref = node.attrs.find(attr => attr.name === (node.tagName === 'script' ? 'src' : 'href'))?.value;
      if (!ref) continue;
      const url = new URL(ref, base);
      assert.ok(url.href.startsWith(base.href) && files[prefix + url.pathname.slice(base.pathname.length)]?.length,
        `${label} ${page} cannot load ${ref}`);
      if (node.tagName === 'script') hasScript = true;
    }
    assert.ok(hasScript, `${label} ${page} needs an entry script`);
  }
}

// Both clients read ./web-config.json before connecting. Only static builds use the gateway override.
assert.deepEqual(JSON.parse(server['public/web-config.json']), { mode: 'server', apiBase: '' });
const gateway = process.env.WEB_STATIC_API_BASE;
assert.deepEqual(JSON.parse(Buffer.from(site['web-config.json'])), {
  mode: 'static',
  apiBase: gateway ? new URL(gateway).href.replace(/\/+$/, '') : '',
});

for (const [label, files] of Object.entries({ sdk, server, site })) {
  for (const name of project) {
    assert.ok(files[name] && readFileSync(name).equals(files[name]), `${label} needs the project ${name}`);
  }
}
for (const files of [sdk, server]) {
  const manifest = JSON.parse(files['package.json']);
  assert.equal(manifest.license, pkg.license);
  assert.equal(manifest.author, pkg.author);
}
for (const [label, files] of Object.entries({ server, site })) {
  for (const [name, source] of Object.entries(assets)) {
    assert.ok(files[name] && readFileSync(source).equals(files[name]), `${label} needs the upstream ${name}`);
  }
  const notices = Buffer.from(files['THIRD-PARTY-LICENSES.txt']);
  for (const source of [
    'node_modules/@deepseek-ai/dsh-client-ui-renderer/LICENSE',
    'node_modules/eventsource-parser/LICENSE',
    'node_modules/lucide-react/LICENSE',
    'scripts/licenses/ahooks/LICENSE',
  ]) {
    assert.ok(notices.includes(readFileSync(source)), `${label} needs ${source}`);
  }
}
console.log('Verified Web entry pages and deployment settings, SDK declarations and third-party attribution in all archives.');
