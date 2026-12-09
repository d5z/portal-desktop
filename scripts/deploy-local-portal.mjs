// Replace the engine of an already packaged local client without repackaging the UI.
// The client verifies heart-portal against runtime-bundle.json at startup, so both move together.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const name = process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal';
const packaged = path.resolve('out', `${pkg.productName}-${process.platform}-${process.arch}`, 'resources');
const running = process.platform === 'win32'
  ? /^"(?:portal-desktop|portal desktop|heart-portal)\.exe",/im.test(execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' }))
  : execFileSync('ps', ['-A', '-o', 'comm='], { encoding: 'utf8' }).split('\n')
    .some(line => ['portal-desktop', 'portal desktop', 'heart-portal'].includes(path.basename(line.trim()).toLowerCase()));
if (running) {
  throw new Error('Portal Desktop or heart-portal is running. Quit the client from the tray, then deploy again.');
}

await import('./build-portal.mjs');
const { writeRuntimeBundle } = await import('./runtime-bundle.mjs');
await writeRuntimeBundle();
const bundle = JSON.parse(await readFile('resources/runtime-bundle.json', 'utf8'));
const installedRuntime = JSON.parse(await readFile(path.join(packaged, 'portal-runtime', 'runtime.json'), 'utf8')).id;
if (installedRuntime !== bundle.taskRuntimeId) {
  throw new Error('The packaged task runtime differs from this build. Run npm run package instead.');
}
await copyFile(path.resolve('resources', name), path.join(packaged, name));
await copyFile('resources/runtime-bundle.json', path.join(packaged, 'runtime-bundle.json'));
const deployed = createHash('sha256').update(await readFile(path.join(packaged, name))).digest('hex');
if (deployed !== bundle.sha256) throw new Error('Deployed engine does not match runtime-bundle.json.');
console.log(`Deployed ${name} ${deployed.slice(0, 12)} to ${packaged}`);
