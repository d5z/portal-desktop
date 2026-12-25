import { t } from '../locales/subagent';
import { createHash } from 'node:crypto';
import { chmod, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { x as extract } from 'tar';
import { agvExecutor } from '../../shared/work/executor';
import { runInstallCommand } from '../kits/install';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { npmAgents } from './catalog';
import { workCLIPath } from './cli';
import { AgentError } from './protocol';

const agyManifestOrigin = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
const agyReleasePrefix = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/';

const agyManifest = () => {
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const architecture = process.arch === 'x64' ? 'amd64' : 'arm64';
  return agyManifestOrigin + '/manifests/' + platform + '_' + architecture + '.json';
};

export async function latestAgentVersion(id: string, fetcher: typeof fetch) {
  const spec = npmAgents.find((agent) => agent.id === id);
  const url = spec
    ? 'https://registry.npmjs.org/' + spec.packageName.replace('/', '%2f') + '/latest'
    : id === 'agv'
      ? agyManifest()
      : undefined;
  if (!url) return;
  const response = await fetcher(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) return;
  const manifest = await response.json();
  return typeof manifest?.version === 'string' ? manifest.version : undefined;
}

export function workAgentInstallers(node: string, pnpm: string, fetcher: typeof fetch = fetch) {
  if (
    !['darwin', 'linux', 'win32'].includes(process.platform) ||
    !['arm64', 'x64'].includes(process.arch)
  )
    return {};
  const windows = process.platform === 'win32';
  const env = managedRuntimeEnvironment({
    ...process.env,
    PATH: workCLIPath(path.dirname(node)).join(path.delimiter),
  });
  const installers = npmAgents.map(
    ({ id, name, packageName }) =>
      [
        id,
        async (directory: string) => {
          await writeFile(path.join(directory, 'package.json'), JSON.stringify({ private: true }));
          const args = [
            pnpm,
            'add',
            '--config.node-linker=hoisted',
            '--registry=https://registry.npmjs.org',
            '--ignore-scripts',
            packageName,
          ];
          await runInstallCommand(t('installAgentCli', { name }), node, args, directory, env);
        },
      ] as const,
  );
  return {
    ...Object.fromEntries(installers),
    agv: async (directory: string) => {
      const options = {
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(120000),
      } as const;
      const manifest = await fetcher(agyManifest(), options);
      if (!manifest.ok)
        throw new AgentError(
          t('manifestFailed', { name: agvExecutor.name, status: manifest.status }),
          manifest.status,
          await manifest.text(),
          manifest.headers.get('Content-Type') || 'text/plain',
        );
      const { url, sha512 } = await manifest.json();
      if (
        typeof url !== 'string' ||
        !url.startsWith(agyReleasePrefix) ||
        typeof sha512 !== 'string' ||
        !/^[a-f0-9]{128}$/i.test(sha512)
      )
        throw new AgentError(t('invalidManifest', { name: agvExecutor.name }));
      const release = await fetcher(url, options);
      if (!release.ok)
        throw new AgentError(
          t('downloadFailed', { name: agvExecutor.name, status: release.status }),
          release.status,
          await release.text(),
          release.headers.get('Content-Type') || 'text/plain',
        );
      const bytes = Buffer.from(await release.arrayBuffer());
      if (createHash('sha512').update(bytes).digest('hex') !== sha512.toLowerCase())
        throw new AgentError(t('verificationFailed', { name: agvExecutor.name }));
      const binary = path.join(directory, windows ? 'agy.exe' : 'agy');
      if (windows) await writeFile(binary, bytes);
      else {
        const archive = path.join(directory, 'release.tar.gz');
        await writeFile(archive, bytes);
        await extract({
          cwd: directory,
          file: archive,
          filter: (name, entry) =>
            name === 'antigravity' && 'type' in entry && entry.type === 'File',
        });
        await rename(path.join(directory, 'antigravity'), binary);
        await chmod(binary, 0o755);
        await rm(archive);
      }
    },
  };
}
