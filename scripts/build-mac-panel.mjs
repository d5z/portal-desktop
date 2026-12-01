// Compiles the macOS addon that cancels an open NSOpenPanel. N-API is stable, so any
// Node header new enough for N-API 10 can build a binary Electron will load.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'darwin') process.exit(0);

const source = path.resolve('desktop/main/app/mac-panel.m');
const outfile = path.resolve('desktop/main/app/mac-panel.node');
const besideNode = path.resolve(path.dirname(process.execPath), '../include/node/node_api.h');
// userInfo().homedir is the account home, not $HOME, so a temporary HOME still finds the headers.
const accountHome = os.userInfo().homedir;
const roots = [path.join(accountHome, 'Library/Caches/node-gyp'), path.join(accountHome, '.cache/node-gyp')];
let include = existsSync(besideNode) ? path.dirname(besideNode) : '';
for (const root of roots) {
  if (include || !existsSync(root)) continue;
  for (const version of readdirSync(root).sort().reverse()) {
    const header = path.join(root, version, 'include/node/node_api.h');
    if (existsSync(header)) { include = path.dirname(header); break; }
  }
}
if (!include) {
  console.error('build-mac-panel: node_api.h not found; the folder dialog cannot be cancelled on macOS');
  process.exit(1);
}
execFileSync('clang', [
  '-fobjc-arc', '-dynamiclib', `-I${include}`, '-framework', 'Cocoa', '-undefined', 'dynamic_lookup',
  '-o', outfile, source,
], { stdio: 'inherit' });
console.log(`built ${path.relative(process.cwd(), outfile)}`);
