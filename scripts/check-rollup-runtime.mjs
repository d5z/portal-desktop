import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const binding = path.resolve('node_modules/@rollup/rollup-darwin-arm64/rollup.darwin-arm64.node');
const systemNode = process.env.PORTAL_DESKTOP_SYSTEM_NODE || [
  '/opt/homebrew/bin/node',
  '/usr/local/bin/node',
].find(candidate => existsSync(candidate));

function signature(binary) {
  const result = spawnSync('codesign', ['-dvv', binary], { encoding: 'utf8' });
  const detail = `${result.stdout}${result.stderr}`;
  return detail.match(/^TeamIdentifier=(.+)$/m)?.[1] ?? 'unavailable';
}

console.log(`Node under check: ${process.version}`);
console.log(`Node path: ${process.execPath}`);
console.log(`Node Team ID: ${signature(process.execPath)}`);
console.log(`Rollup binding: ${binding}`);
console.log(`Rollup Team ID: ${signature(binding)}`);

if (systemNode) {
  const version = spawnSync(systemNode, ['--version'], { encoding: 'utf8' }).stdout.trim();
  console.log(`System Node: ${version} (${systemNode})`);
  console.log(`System Node Team ID: ${signature(systemNode)}`);
  console.log(`Current/system Team ID differs: ${signature(process.execPath) !== signature(systemNode)}`);
} else {
  console.log('System Node: not found (/opt/homebrew/bin/node or /usr/local/bin/node)');
}

try {
  require('@rollup/rollup-darwin-arm64');
  console.log('Rollup native binding: loaded');
} catch (error) {
  console.error(`Rollup native binding: ${error.code ?? error.name}`);
  console.error(error.message);
  if (error.code === 'ERR_DLOPEN_FAILED') {
    console.error('Portal 自带 Node 的 hardened runtime 会执行 library validation；它的 Team ID 与 Rollup 原生模块不一致。这与依赖损坏无关，不要重装 node_modules。请用系统 Node 重试：npm test -- tests/work*.test.ts');
  }
  process.exitCode = 1;
}
