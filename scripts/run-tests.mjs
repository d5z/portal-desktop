import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const binding = `@rollup/rollup-${process.platform}-${process.arch}`;
const candidates = [
  process.env.PORTAL_DESKTOP_SYSTEM_NODE,
  process.execPath,
  process.platform === 'darwin' ? '/opt/homebrew/bin/node' : null,
  process.platform === 'darwin' ? '/usr/local/bin/node' : null,
].filter(Boolean);

const node = [...new Set(candidates)].find(candidate => existsSync(candidate) && rollupLoads(candidate));

if (!node) {
  throw new Error(
    '找不到能加载 Rollup 原生模块的 Node。Portal 自带 Node 带 hardened runtime，Team ID 与 Rollup 不一致时会 ERR_DLOPEN_FAILED。这与依赖损坏无关，不要重装 node_modules。请安装系统 Node，或设置 PORTAL_DESKTOP_SYSTEM_NODE=/path/to/node 后重试。',
  );
}

// A shell started by a live Portal names that Portal's launch files. Tests that
// run the real engine must never publish into them, even if one forgets to
// isolate its own environment.
const env = { ...process.env };
for (const name of ['HEART_PORTAL_READY_FILE', 'HEART_PORTAL_READY_NONCE', 'HEART_PORTAL_STATUS_FILE',
  'HEART_PORTAL_STATUS_NONCE', 'HEART_PORTAL_CLIENT_FILE']) delete env[name];

console.log(`Running Vitest with Node: ${node}`);
const result = spawnSync(node, [path.resolve('node_modules/vitest/vitest.mjs'), 'run', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

function rollupLoads(nodePath) {
  const result = spawnSync(nodePath, ['-e', `require(${JSON.stringify(binding)})`], { encoding: 'utf8' });
  return result.status === 0;
}
