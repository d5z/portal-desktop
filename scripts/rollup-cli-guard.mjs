import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const entries = {
  vitest: 'node_modules/vitest/vitest.mjs',
  vite: 'node_modules/vite/bin/vite.js',
};

const systemNode = process.env.PORTAL_DESKTOP_SYSTEM_NODE || (
  process.platform === 'darwin'
    ? ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find(candidate => existsSync(candidate))
    : null
);

export function guardedExec(tool) {
  const relativeEntry = entries[tool];
  if (!relativeEntry) {
    throw new Error(`Unknown guarded command: ${tool}`);
  }
  const entry = path.join(root, relativeEntry);
  if (process.platform === 'darwin') {
    const blocked = rollupLoadBlock(tool, entry);
    if (blocked) {
      process.stderr.write(`${blocked}\n`);
      process.exit(1);
    }
  }

  const child = spawn(process.execPath, [entry, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: process.env,
    cwd: process.cwd(),
  });
  child.on('error', error => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
}

function rollupLoadBlock(tool, entry) {
  const id = `@rollup/rollup-${process.platform}-${process.arch}`;
  let error;
  try {
    require(id);
    return null;
  } catch (caught) {
    error = dlopenError(caught);
    if (!error) return null;
  }

  const binding = resolveBinding(id);
  const nodeTeam = teamId(process.execPath);
  const rollupTeam = binding ? teamId(binding) : 'unknown';
  const original = shorten(error.message);
  const sameCommand = [systemNode, entry, ...process.argv.slice(2)].filter(Boolean).join(' ');
  const systemHint = systemNode
    ? `或改用系统 Node 执行同一命令：\n  ${sameCommand}`
    : '或设置 PORTAL_DESKTOP_SYSTEM_NODE=/path/to/node 后执行 npm test。';

  return [
    `当前 Node 无法启动 ${tool}：加载 Rollup 原生模块失败（${error.code}）。`,
    '',
    `真实原因：Portal 自带 Node 带 hardened runtime，macOS 会执行 library validation，只允许加载 Team ID 相同或由 Apple 签名的原生库。当前 Node 的 Team ID（${nodeTeam}）与 Rollup 原生模块的 Team ID（${rollupTeam}）不一致。这与依赖损坏无关，不要重装 node_modules。`,
    '',
    '可执行的替代做法：npm test',
    systemHint,
    '',
    `当前 Node：${process.execPath}（${process.version}）`,
    binding ? `Rollup 原生模块：${binding}` : `Rollup 包：${id}`,
    `原始错误：${original}`,
  ].join('\n');
}

function dlopenError(error) {
  let current = error;
  while (current) {
    if (current.code === 'ERR_DLOPEN_FAILED') return current;
    current = current.cause;
  }
  return null;
}

function resolveBinding(id) {
  try {
    return require.resolve(id);
  } catch {
    return null;
  }
}

function teamId(binary) {
  const result = spawnSync('codesign', ['-dv', binary], { encoding: 'utf8' });
  const detail = `${result.stdout || ''}${result.stderr || ''}`;
  return detail.match(/^TeamIdentifier=(.*)$/m)?.[1]?.trim() || 'unknown';
}

function shorten(message) {
  const line = String(message || '').split('\n')[0].trim();
  return line.length > 500 ? `${line.slice(0, 500)}…` : line;
}
