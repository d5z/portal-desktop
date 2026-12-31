import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';

const require = createRequire(import.meta.url);
const manifest = require.resolve('@electron-forge/cli/package.json');
const cli = path.join(path.dirname(manifest), require(manifest).bin['electron-forge']);

// Electron's single-instance check comes after preparation replaces the live
// renderer assets. Reserve this Windows checkout for the lifetime of Forge.
if (process.platform === 'win32') {
  const checkout = createHash('sha256').update(process.cwd().toLowerCase()).digest('hex');
  const lock = createServer(socket => socket.destroy());
  try {
    lock.listen('\\\\.\\pipe\\being-dev-' + checkout);
    await once(lock, 'listening');
    lock.unref();
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    console.log('Being is already running in this checkout. Stop the existing start task to restart.');
    process.exit(0);
  }
}

const prepare = spawnSync(process.execPath, ['scripts/prepare-desktop.mjs', '--development'], {
  stdio: 'inherit',
  windowsHide: true,
});
if (prepare.error) throw prepare.error;
if (prepare.status !== 0) process.exit(prepare.status ?? 1);

const args = process.argv.slice(2);
if (process.platform === 'win32') {
  // A shell launched behind the editor can remain unpainted after it is restored.
  if (!args.includes('--')) args.push('--');
  args.push('--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows');
}

// Use Forge's plain-text renderer. Its interactive progress renderer can exit
// before printing the startup tasks in a pnpm terminal.
const forge = spawn(process.execPath, [cli, 'start', ...args], {
  stdio: 'inherit',
  env: { ...process.env, CI: '1' },
  windowsHide: true,
});
forge.once('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
forge.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
});
