// Build the upstream desktop client once per platform. No downloads at application launch.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import signing from '../desktop/macos-signing.json' with { type: 'json' };
import { download, extractPortalPython, portalPython } from './prepare-portal-runtime.mjs';
import { useLocalMacSigning } from './release-tag.mjs';

const commit = 'f37b8ad2f18cb4701b1306a9bf8204d920d48935';
const checksum = '3f83e84e570ef50c411c02e439ca346e2e78e3d44d6679f7216310b1c3c57d03';

export async function prepareSkydive(development) {
  const mac = process.platform === 'darwin';
  const identity = mac && !development && !useLocalMacSigning() ? signing.identity : '';
  const cache = path.resolve('output/skydive');
  const name = mac ? 'beingdive.app' : 'beingdive';
  const executable = mac ? 'Contents/MacOS/beingdive' : 'beingdive.exe';
  const destination = path.resolve('resources', name);
  const recipe = path.resolve('scripts/skydive');
  const key = createHash('sha256')
    .update(JSON.stringify([process.platform, process.arch, portalPython, identity, signing.skydiveIdentifier]))
    .update(await readFile(fileURLToPath(import.meta.url)))
    .update(await readFile(path.join(recipe, 'requirements.txt')))
    .update(await readFile(path.join(recipe, 'Silero-VAD-LICENSE.txt')))
    .update(await readFile(path.join(recipe, 'build.py')))
    .update(await readFile(path.join(recipe, 'beingdive.spec')))
    .update(await readFile(path.join(recipe, 'parent.py')))
    .update(await readFile(path.join(recipe, 'mac_desktop.py')))
    .update(await readFile(path.join(recipe, 'surface.py')))
    // A development build must never satisfy the verified packaging cache.
    .update(development ? 'development' : await readFile('tests/app/skydive-native.py'))
    .digest('hex');
  const stamp = path.join(cache, 'built');
  if (existsSync(path.join(destination, executable)) && existsSync(stamp) &&
      (await readFile(stamp, 'utf8')) === key) return;

  await mkdir(cache, { recursive: true });
  const archive = await download(cache,
    'https://codeload.github.com/wpyNJU/being-computer-use/tar.gz/' + commit,
    checksum, commit + '.tar.gz');
  const stage = await mkdtemp(path.join(cache, 'build-'));
  const options = { cwd: stage, stdio: 'inherit' };
  try {
    // Keep venv's bytecode caches and build paths out of the shipped Portal runtime.
    await extractPortalPython(stage);
    execFileSync(path.join(stage, portalPython.path), ['-I', '-m', 'venv', 'env'], options);
    const interpreter = path.join(stage, mac ? 'env/bin/python' : 'env/Scripts/python.exe');
    execFileSync(interpreter, ['-I', '-m', 'pip', '--disable-pip-version-check', 'install',
      '--only-binary=:all:', '--require-hashes', '-r', path.join(recipe, 'requirements.txt')], options);
    const build = ['-I', path.join(recipe, 'build.py'), archive, signing.skydiveIdentifier, identity];
    if (development) build.push('--development');
    execFileSync(interpreter, build, options);
    const bundle = path.join(stage, 'dist', name);
    if (!development) {
      if (mac) {
        execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], options);
        // Check the signature before exercising libffi in the packaged smoke test.
        const input = execFileSync('/usr/bin/codesign', ['--display', '--entitlements', '-', '--xml', bundle]);
        const signed = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'],
          { input, encoding: 'utf8' }));
        if (signed['com.apple.security.device.audio-input'] !== true ||
            signed['com.apple.security.cs.allow-unsigned-executable-memory'] !== (process.arch === 'x64' ? true : undefined))
          throw new Error(`Unexpected beingdive.app entitlements for ${process.arch}.`);
      }
      execFileSync(path.join(bundle, executable), ['--smoke-test'], {
        ...options, timeout: 60000, killSignal: 'SIGKILL', env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
      });
    }
    await rm(destination, { force: true, recursive: true });
    // Windows can briefly hold a file in the bundle after the smoke test exits.
    // Retry only the move, keeping the verified build and the cache stamp separate.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(bundle, destination);
        break;
      } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || attempt === 20)
          throw error;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    await writeFile(stamp, key);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
