import { t } from '../locales/subagent';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { x as extract } from 'tar';
import { agvExecutor } from '../../shared/work/executor';
import { runInstallCommand } from '../kits/install';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { antigravityProcessEnvironment, probeWorkCLI, workCLIPath } from './cli';
import { AgentError } from './protocol';

const agyManifestOrigin = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
const agyReleasePrefix = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/';

export function workAgentInstallers(
  root: string,
  node: string,
  pnpm: string,
  fetcher: typeof fetch = fetch,
) {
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
  const withStage = (id: string, install: (directory: string) => Promise<void>) => async () => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(path.join(root, id + '-'));
    try {
      await install(directory);
      await rename(directory, path.join(root, id));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
  return {
    codex: withStage('codex', async (directory) => {
      await writeFile(path.join(directory, 'package.json'), JSON.stringify({ private: true }));
      const args = [
        pnpm,
        'add',
        '--config.node-linker=hoisted',
        '--registry=https://registry.npmjs.org',
        '--ignore-scripts',
        '@openai/codex',
      ];
      await runInstallCommand(t('installCodexCli'), node, args, directory, env);
      const launcher = path.join(directory, 'node_modules/@openai/codex/bin/codex.js');
      await probeWorkCLI(node, [launcher], env, 15000);
    }),
    agv: withStage('agv', async (directory) => {
      const platform = windows ? 'windows' : process.platform;
      const architecture = process.arch === 'x64' ? 'amd64' : 'arm64';
      const options = {
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(120000),
      } as const;
      const manifest = await fetcher(
        `${agyManifestOrigin}/manifests/${platform}_${architecture}.json`,
        options,
      );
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
      await probeWorkCLI(binary, [], antigravityProcessEnvironment(env), 15000);
    }),
  };
}
