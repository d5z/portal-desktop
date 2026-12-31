import { app } from 'electron';
import { createHash } from 'node:crypto';
import {
  access,
  chmod,
  constants,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { ENVIRONMENT } from '../../shared/environment';
import type { PersonalView } from '../../shared/home/feishu-cli';

// Pin both the archive name and the digest from larksuite/cli's checksums.txt.
const version = '1.0.102';
const checksums: Record<string, string> = {
  'darwin-amd64': '440860ca07e4fecbe0e236b5b02dd3348156dd8294bf87c8b0b85fbc31fe1382',
  'darwin-arm64': '617b9463383cf9b66ec45f5c9b14c4b5a159481083b7e081cc9e38ce2e5e61e9',
  'linux-amd64': '4cc1d7b6b9c24421ee6a4e16341928640e3d007251b55437c0070e4d53b3d28a',
  'linux-arm64': '09a7b2a0d0bb22ba578203ced14b98eadbbb0a92b7940818f39f585319d64e8b',
  'linux-riscv64': '6431b86aacf3e4edea80a76177967a88b58ada2b5899b0825d6384fda4e54b70',
  'windows-amd64': 'd8a1fcc6ab2e6b082c98d63ffaf9fb109575d8bcbf445475af8965de6efe570e',
  'windows-arm64': '55d55a02e0e4797b4c824a67111a54156b962b02923e48f242d214df20e2c5b7',
};
const windows = process.platform === 'win32';
const target =
  (windows ? 'windows' : process.platform) +
  '-' +
  (process.arch === 'x64' ? 'amd64' : process.arch);
const executable = windows ? 'lark-cli.exe' : 'lark-cli';
const installRoot = (directory: string) => join(directory, 'cli', version, target);

export type CliLocation =
  { bin: string; issue?: never } | { bin?: never; issue: NonNullable<PersonalView['local_cli']> };

export async function findFeishuCli(directory: string): Promise<CliLocation> {
  const paths = process.env.FEISHU_CLI_BIN
    ? [process.env.FEISHU_CLI_BIN]
    : windows
      ? [
          join(
            app.getPath('appData'),
            'npm',
            'node_modules',
            '@larksuite',
            'cli',
            'bin',
            'lark-cli.exe',
          ),
        ]
      : [
          '/usr/local/bin/lark-cli',
          '/opt/homebrew/bin/lark-cli',
          '/usr/bin/lark-cli',
          join(homedir(), '.local', 'bin', 'lark-cli'),
        ];
  if (!process.env.FEISHU_CLI_BIN) paths.push(join(installRoot(directory), executable));
  for (const path of paths) {
    if (!isAbsolute(path) || !(await stat(path).catch(() => null))?.isFile()) continue;
    if (
      windows ||
      (await access(path, constants.X_OK).then(
        () => true,
        () => false,
      ))
    )
      return { bin: path };
  }
  if (process.env.FEISHU_CLI_BIN) return { issue: 'path' };
  return { issue: checksums[target] ? 'missing' : 'unsupported' };
}

export async function installFeishuCli(directory: string, signal: AbortSignal, check: () => void) {
  const sha = checksums[target];
  if (!sha) throw new Error('Unsupported Feishu CLI platform');
  const name = 'lark-cli-' + version + '-' + target + (windows ? '.zip' : '.tar.gz');
  const dev = ENVIRONMENT === 'dev';
  const useMirror = dev || ENVIRONMENT === 'pre';
  const gateway = dev ? 'https://dev.beings.town' : 'https://beings.town';
  const mirror = dev
    ? 'https://d5-town-tokyo.oss-ap-northeast-1.aliyuncs.com/dev'
    : 'https://d5-being-system-cn.oss-cn-hangzhou.aliyuncs.com/prod';
  const url = useMirror
    ? `${gateway}/api/v1/desktop/releases/lark-cli-${version}/assets/${name}/download`
    : `https://github.com/larksuite/cli/releases/download/v${version}/${name}`;
  const allowMirror = (source: URL, hop: number) =>
    hop === 0
      ? source.href === url
      : hop === 1 &&
        source.origin + source.pathname === `${mirror}/desktop/tools/lark-cli/${version}/${name}`;
  const { downloadBundle } = await import('../kits/install');
  const { downloadFetch } = await import('../kits/download-fetch');
  check();
  const bytes = await downloadBundle(
    url,
    (input, options) =>
      downloadFetch(input, {
        ...options,
        signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
      }),
    useMirror ? allowMirror : undefined,
  );
  check();
  if (createHash('sha256').update(bytes).digest('hex') !== sha)
    throw new Error('Feishu CLI checksum mismatch');

  const root = installRoot(directory);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(root, '.install-'));
  try {
    const file = join(staging, executable);
    if (windows) {
      const { unzipSync } = await import('fflate');
      const files = unzipSync(bytes, { filter: (item) => item.name === executable });
      await writeFile(file, files[executable], { flag: 'wx', mode: 0o700 });
    } else {
      const { x: extract } = await import('tar');
      const archive = join(staging, name);
      await writeFile(archive, bytes, { flag: 'wx', mode: 0o600 });
      await extract({
        cwd: staging,
        file: archive,
        filter: (path, item) => path === executable && 'type' in item && item.type === 'File',
      });
      await chmod(file, 0o700);
    }
    check();
    const destination = join(root, executable);
    await rename(file, destination);
    return destination;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
