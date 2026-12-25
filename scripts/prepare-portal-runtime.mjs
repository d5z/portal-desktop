// Build-time only: locked portable interpreters, no installs or downloads during a task.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  access,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import lock from './portal-runtime/lock.json' with { type: 'json' };

import pkg from '../package.json' with { type: 'json' };
import piManifest from './portal-runtime/pi/package.json' with { type: 'json' };

export async function download(cache, url, sha, name) {
  const archive = path.join(cache, name);
  let bytes = await readFile(archive).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const cached = bytes !== null;
  for (let attempt = 1; !bytes; attempt++) {
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(300000) });
      if (!response.ok) throw new Error(`Runtime download failed: ${response.status} ${url}`);
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      const transient =
        error instanceof TypeError || error.name === 'TimeoutError' || response?.status >= 500;
      if (!transient || attempt === 3) throw error;
      console.warn(`Retrying ${name} after ${error.cause?.code ?? error.message}`);
      await delay(attempt * 1000);
    }
  }
  if (createHash('sha256').update(bytes).digest('hex') !== sha)
    throw new Error(`Runtime checksum mismatch: ${name}`);
  if (!cached) await writeFile(archive, bytes);
  return archive;
}

const cache = path.resolve('output/portal-runtime-downloads');
export const portalPython = {
  version: lock.pythonVersion,
  path: process.platform === 'win32' ? 'python/python.exe' : 'python/bin/python3',
};

function runtimeTarget() {
  const target =
    lock.targets[
      `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]}-${process.arch}`
    ];
  if (!target) throw new Error(`No Portal runtime for ${process.platform}/${process.arch}`);
  return target;
}

async function extractArchive(stage, name, url, sha) {
  const archive = await download(cache, url, sha, name);
  execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xf', archive, '-C', stage], {
    stdio: 'inherit',
  });
}

export async function extractPortalPython(stage) {
  const target = runtimeTarget();
  const name = `cpython-${lock.pythonVersion}+${lock.pythonRelease}-${target.pythonTarget}-install_only_stripped.tar.gz`;
  await mkdir(cache, { recursive: true });
  await extractArchive(
    stage,
    name,
    `https://github.com/astral-sh/python-build-standalone/releases/download/${lock.pythonRelease}/${encodeURIComponent(name)}`,
    target.pythonSha256,
  );
}

export async function preparePortalRuntime(destination = path.resolve('resources/portal-runtime')) {
  const target = runtimeTarget();
  const windowsSite =
    process.platform === 'win32'
      ? await readFile(
          new URL('./portal-runtime/windows-sitecustomize.py', import.meta.url),
          'utf8',
        )
      : '';
  const windowsPipePatch =
    process.platform === 'win32'
      ? await readFile(
          new URL('./portal-runtime/libuv-appcontainer.patch', import.meta.url),
          'utf8',
        )
      : '';
  const windowsNodeRecipe =
    process.platform === 'win32'
      ? await readFile(new URL('./portal-runtime/build-windows-node.mjs', import.meta.url), 'utf8')
      : '';
  const pnpm = {
    version: pkg.dependencies.pnpm,
    path: 'pnpm/bin/pnpm.mjs',
    preload: process.platform === 'win32' ? 'node/bin/pnpm-paths.cjs' : undefined,
  };
  const preload = pnpm.preload
    ? await readFile(new URL('./portal-runtime/pnpm-paths.cjs', import.meta.url))
    : '';
  // pnpm's Windows shim writer probes every ancestor up to the drive root.
  // Use the workspace-bounded realpath from pnpm-paths.cjs under AppContainer.
  const shimEntry = 'async function getPhysicalShimDir(dir, fs_ = fs5.promises) {';
  const shimPatch = pnpm.preload
    ? shimEntry + '\n  if (process.env.HEART_PORTAL_SANDBOX === "1") return fs_.realpath(dir);'
    : '';
  const launcher = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const launcherBytes = await readFile(new URL('./portal-runtime/' + launcher, import.meta.url));
  const wheelInstaller = fileURLToPath(
    new URL('./portal-runtime/install-wheels.py', import.meta.url),
  );
  const interpreterId = createHash('sha256')
    .update(
      JSON.stringify({
        layout: 6,
        pnpm,
        wheels: lock.wheels,
        pythonPackages: lock.pythonPackages,
        node: lock.nodeVersion,
        python: lock.pythonVersion,
        target,
        windowsSite,
        windowsPipePatch,
        windowsNodeRecipe,
        windowsNodeBuild: process.platform === 'win32' ? lock.windowsNodeBuild : undefined,
      }),
    )
    .update(launcherBytes)
    .update(preload)
    .update(shimPatch)
    .update(await readFile(wheelInstaller))
    .digest('hex');
  const piRecipe = new URL('./portal-runtime/pi/', import.meta.url);
  const piLock = await readFile(new URL('pnpm-lock.yaml', piRecipe));
  const piConfig = await readFile(new URL('pnpm-workspace.yaml', piRecipe));
  const piPackage = '@mariozechner/pi-coding-agent';
  const pi = {
    version: piManifest.dependencies[piPackage],
    path: `pi/node_modules/${piPackage}/dist/cli.js`,
  };
  const id = createHash('sha256')
    .update(interpreterId)
    .update(piLock)
    .update(piConfig)
    .update(JSON.stringify(piManifest))
    .digest('hex');
  const current = await readFile(path.join(destination, 'runtime.json'), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const manifest = current && JSON.parse(current);
  if (manifest && manifest.id === id) {
    await access(path.join(destination, manifest.python.path));
    await access(path.join(destination, manifest.node.path));
    await access(path.join(destination, pi.path));
    await access(path.join(destination, pnpm.path));
    if (pnpm.preload) await access(path.join(destination, pnpm.preload));
    await access(path.join(destination, 'node/bin', launcher));
    return;
  }
  await mkdir(cache, { recursive: true });
  const stage = await mkdtemp(path.join(cache, 'stage-'));
  const payload = path.join(stage, 'portal-runtime');
  await mkdir(payload);
  try {
    const python = portalPython.path;
    const node = `node/bin/${process.platform === 'win32' ? 'node.exe' : 'node'}`;
    if ((manifest?.interpreterId ?? manifest?.id) === interpreterId) {
      for (const dir of ['python', 'node', 'pnpm']) {
        await cp(path.join(destination, dir), path.join(payload, dir), {
          recursive: true,
          verbatimSymlinks: true,
        });
      }
    } else {
      const nodeName = `node-v${lock.nodeVersion}-${target.nodeArchive}`;
      await extractArchive(
        stage,
        nodeName,
        `https://nodejs.org/dist/v${lock.nodeVersion}/${nodeName}`,
        target.nodeSha256,
      );
      await extractPortalPython(stage);
      const nodeRoot = path.join(stage, nodeName.replace(/\.(zip|tar\.gz)$/, ''));
      await mkdir(path.join(payload, 'node/bin'), { recursive: true });
      const nodeBinary =
        process.platform === 'win32'
          ? await (
              await import('./portal-runtime/build-windows-node.mjs')
            ).buildWindowsNode(cache, path.join(stage, 'python'))
          : path.join(nodeRoot, 'bin/node');
      await cp(
        nodeBinary,
        path.join(payload, 'node/bin', process.platform === 'win32' ? 'node.exe' : 'node'),
      );
      await cp(path.join(nodeRoot, 'LICENSE'), path.join(payload, 'node/LICENSE'));
      const pnpmRoot = path.join(payload, 'pnpm');
      await cp(path.resolve('node_modules/pnpm'), pnpmRoot, {
        recursive: true,
        dereference: true,
        filter: (source) => source !== path.resolve('node_modules/pnpm/node_modules'),
      });
      // pnpm includes optional native binaries for other operating systems.
      const modules = path.join(pnpmRoot, 'dist/node_modules');
      for (const scope of (await readdir(modules)).filter((name) => name.startsWith('@'))) {
        for (const name of await readdir(path.join(modules, scope))) {
          const root = path.join(modules, scope, name);
          const { os, cpu } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
          if ((os && !os.includes(process.platform)) || (cpu && !cpu.includes(process.arch)))
            await rm(root, { recursive: true });
        }
      }
      const shim = path.join(payload, 'node/bin', launcher);
      await writeFile(shim, launcherBytes);
      if (pnpm.preload) {
        await writeFile(path.join(payload, pnpm.preload), preload);
        const bundle = path.join(pnpmRoot, 'dist/pnpm.mjs');
        const source = await readFile(bundle, 'utf8');
        if (source.split(shimEntry).length !== 2)
          throw new Error('Review the Windows shim directory patch for pnpm ' + pnpm.version);
        await writeFile(bundle, source.replace(shimEntry, shimPatch));
      }
      if (process.platform !== 'win32') await chmod(shim, 0o755);
      // Preserve relative Python aliases instead of storing the interpreter three times.
      await cp(path.join(stage, 'python'), path.join(payload, 'python'), {
        recursive: true,
        verbatimSymlinks: true,
      });
      if (process.platform === 'win32') {
        await cp(path.join(payload, python), path.join(payload, 'python/python3.exe'));
        await writeFile(path.join(payload, 'python/Lib/sitecustomize.py'), windowsSite);
      }
      const wheels = await Promise.all(
        [...target.wheels, ...lock.wheels].map(({ url, sha256 }) =>
          download(cache, url, sha256, path.basename(url)),
        ),
      );
      execFileSync(path.join(payload, python), ['-I', '-B', wheelInstaller, ...wheels], {
        stdio: 'inherit',
      });
    }
    await cp(
      'scripts/licenses/deepseek-harness/LICENSE',
      path.join(payload, 'DEEPSEEK-HARNESS-LICENSE'),
    );
    execFileSync(
      path.join(payload, python),
      [
        '-I',
        '-B',
        '-c',
        `import sys, importlib.metadata as m
assert sys.version.split()[0] == '${lock.pythonVersion}'
for name, version in ${JSON.stringify(lock.pythonPackages)}.items():
    assert m.version(name) == version, name
import numpy, pandas, PIL.Image, docx, pptx, openpyxl, xlsxwriter, pypdf`,
      ],
      { stdio: 'inherit' },
    );
    execFileSync(
      path.join(payload, node),
      ['-e', `if(process.versions.node!=='${lock.nodeVersion}')process.exit(1)`],
      { stdio: 'inherit' },
    );
    const cli = path.join(payload, pnpm.path);
    const piDir = path.join(payload, 'pi');
    await mkdir(piDir);
    await cp(new URL('package.json', piRecipe), path.join(piDir, 'package.json'));
    await writeFile(path.join(piDir, 'pnpm-lock.yaml'), piLock);
    await writeFile(path.join(piDir, 'pnpm-workspace.yaml'), piConfig);
    if (
      execFileSync(path.join(payload, node), [cli, '--version'], {
        cwd: piDir,
        encoding: 'utf8',
      }).trim() !== pnpm.version
    )
      throw new Error('Bundled pnpm version mismatch');
    execFileSync(
      path.join(payload, node),
      [cli, 'install', '--prod', '--frozen-lockfile', '--ignore-scripts'],
      { cwd: piDir, stdio: 'inherit' },
    );
    for (const name of ['.bin', '.modules.yaml', '.pnpm', '.pnpm-workspace-state-v1.json'])
      await rm(path.join(piDir, 'node_modules', name), { recursive: true, force: true });
    await access(path.join(payload, pi.path));
    execFileSync(
      path.join(payload, node),
      [
        '--input-type=module',
        '-e',
        `import { createAgentSession } from '${piPackage}'; if (typeof createAgentSession !== 'function') process.exit(1)`,
      ],
      { cwd: piDir, stdio: 'inherit' },
    );
    await writeFile(
      path.join(payload, 'runtime.json'),
      JSON.stringify(
        {
          schema: 1,
          id,
          interpreterId,
          pi,
          pnpm,
          pythonPackages: lock.pythonPackages,
          platform: process.platform,
          arch: process.arch,
          python: portalPython,
          node: { version: lock.nodeVersion, path: node },
        },
        null,
        2,
      ) + '\n',
    );
    await mkdir(path.dirname(destination), { recursive: true });
    const candidate = `${destination}.${randomUUID()}.tmp`;
    await cp(payload, candidate, { recursive: true, verbatimSymlinks: true });
    await rm(destination, { recursive: true, force: true });
    await rename(candidate, destination);
    console.log(
      `Prepared Portal Python ${lock.pythonVersion} + Node ${lock.nodeVersion} + pnpm ${pnpm.version} + Pi ${pi.version} (${process.platform}/${process.arch}).`,
    );
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await preparePortalRuntime(process.argv[2] && path.resolve(process.argv[2]));
