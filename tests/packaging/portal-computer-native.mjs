import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { requirePortalSource } from '../../scripts/portal-source.mjs';
import { requireComputerPortal, withComputerFixture } from './portal-computer-fixture.mjs';

if (process.platform !== 'darwin') {
  console.log('SKIPPED: Portal Computer native fixture requires macOS.');
  process.exit(0);
}
await requireComputerPortal();
const sources = path.join(await requirePortalSource(), 'portal/src/computer/macos');
const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-computer-focus-'));
try {
  const executable = path.join(directory, 'focus');
  const swift = (await readdir(sources)).filter(name => name.endsWith('.swift'));
  execFileSync('/usr/bin/xcrun', [
    'swiftc', '-parse-as-library', ...swift.map(name => path.join(sources, name)),
    'tests/packaging/portal-computer-focus.swift', '-o', executable,
  ], { stdio: 'inherit', timeout: 90_000 });
  execFileSync(executable, { stdio: 'inherit', timeout: 10_000 });
} finally {
  await rm(directory, { recursive: true, force: true });
}
await withComputerFixture(async (target, fixture) => {
  const env = { ...process.env, PORTAL_COMPUTER_FIXTURE: JSON.stringify(target) };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = spawn(
    path.resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    ['tests/packaging/portal-computer-native-electron.cjs'],
    { env, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  fixture.stdout.pipe(electron.stdin);
  createInterface({ input: electron.stdout }).on('line', (line) => {
    if (line.startsWith('fixture:')) fixture.stdin.write(line.slice('fixture:'.length) + '\n');
    else console.log(line);
  });
  const deadline = setTimeout(() => electron.kill('SIGKILL'), 45_000);
  const [code] = await once(electron, 'exit');
  clearTimeout(deadline);
  if (code !== 0) throw new Error(`Portal Computer native smoke failed (${code}).`);
});
