import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const manifest = require.resolve('@electron-forge/cli/package.json');
const cli = path.join(path.dirname(manifest), require(manifest).bin['electron-forge']);

// Use Forge's plain-text renderer. Its interactive progress renderer can exit
// before printing the startup tasks in a pnpm terminal.
const forge = spawn(process.execPath, [cli, 'start', ...process.argv.slice(2)], {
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
