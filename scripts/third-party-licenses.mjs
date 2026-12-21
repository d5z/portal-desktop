import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// These assets are checked into the renderer, outside the dependency graph.
const rendererLicenses = {
  'React-Bits-LICENSE.md': 'components/react-bits-stack/LICENSE.md',
  'Animate-UI-LICENSE.md': 'components/animate-ui.LICENSE.md',
  'Lucide-LICENSE.txt': 'icons/lucide.LICENSE',
  'Lobe-Icons-LICENSE.txt': 'icons/lobe-icons.LICENSE',
};

// These npm tarballs omit LICENSE. Keep exact release copies for offline builds.
const upstreamLicenses = new Map([
  // v3.11.0 (the npm gitHead points to an older release)
  // https://github.com/alibaba/hooks/blob/a0c33c21caefda40753fe4b3cbb3b1efbabd1a79/LICENSE
  ['ahooks@3.11.0', 'scripts/licenses/ahooks/LICENSE'],
  // https://github.com/kazuhikoarase/qrcode-generator/blob/9bd2163ddc1628d1ec8ff22ea288a747275ef442/LICENSE
  ['qrcode-generator@1.4.4', 'scripts/licenses/qrcode-generator/LICENSE'],
]);

export async function copyRendererLicenses(output) {
  for (const [name, source] of Object.entries(rendererLicenses)) {
    await copyFile(path.join('desktop/renderer/shared', source), path.join(output, name));
  }
}

export async function writeWebLicenses(output, result, serverModules = []) {
  const project = ['LICENSE', 'NOTICE'];
  const thirdParty = 'THIRD-PARTY-LICENSES.txt';
  for (const file of project) await copyFile(file, path.join(output, file));
  await copyRendererLicenses(output);
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output);
  await writeThirdPartyLicenses(path.join(output, thirdParty), [...viteModules(outputs), ...serverModules]);
  return [...project, ...Object.keys(rendererLicenses), thirdParty];
}

export async function writeThirdPartyLicenses(destination, modules) {
  await writeFile(destination, await thirdPartyLicenses(modules));
}

// Forge builds main and preload concurrently into the same output directory.
export function viteLicenses(fileName) {
  return {
    name: 'portal-third-party-licenses',
    apply: 'build',
    async generateBundle(_options, bundle) {
      const source = await thirdPartyLicenses(viteModules(Object.values(bundle)));
      if (source) this.emitFile({ type: 'asset', fileName, source });
    },
  };
}

function viteModules(output) {
  return output.flatMap(file => file.type === 'chunk' ? Object.keys(file.modules) : []);
}

// Derive notices from bundled modules so new dependencies cannot be omitted.
async function thirdPartyLicenses(modules) {
  const roots = new Set(modules.flatMap(input => {
    const normalized = input.replaceAll('\\', '/').replace(/^\0/, '');
    const match = [...normalized.matchAll(/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+/g)].at(-1);
    return match ? [normalized.slice(0, match.index + match[0].length)] : [];
  }));
  const notices = [];
  for (const root of [...roots].sort()) {
    const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    const files = await readdir(root);
    const license = files.find(file => /^licen[sc]e(?:\.|$)/i.test(file));
    const notice = files.find(file => /^notice(?:\.(?:md|txt))?$/i.test(file));
    const licensePath = license ? path.join(root, license) : upstreamLicenses.get(`${metadata.name}@${metadata.version}`);
    const text = licensePath ? await readFile(licensePath, 'utf8') : metadata.license || 'License not specified';
    notices.push(`${metadata.name} ${metadata.version}\n${text}`);
    if (notice) notices.push(await readFile(path.join(root, notice), 'utf8'));
  }
  return notices.join('\n\n---\n\n');
}
