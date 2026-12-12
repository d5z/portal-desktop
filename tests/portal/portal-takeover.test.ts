import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PortalTakeover } from '../../desktop/main/portal/takeover';
import { PortalRuntimeError, publicErrorMessage } from '../../desktop/shared/errors';
import { parseConnection } from '../../desktop/main/chat/connection';
import type { PortalConflict } from '../../desktop/main/portal/external';
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const connection = parseConnection('https://example.org/alice/?token=private-fixture');
const unknownGuardian = '检测到实例冲突，但无法确认旧守护程序。已停止自动重试，请检查旧 Portal 后手动启动。';
it.each(['runtime-directory-busy', 'restore-failed'] as const)('uses the persisted %s outcome independently of diagnostic wording', async reason => {
  const f = await fixture(); f.targets([]);
  const destination = path.join(f.root, 'portal-runtimes', 'a'.repeat(64));
  const failure = new PortalRuntimeError(reason, { path: destination, detail: 'opaque diagnostic' });
  f.start.mockRejectedValueOnce(failure);
  await expect(f.takeover.run(connection, 'automatic', f.start)).rejects.toThrow(publicErrorMessage(failure));
  const record = JSON.parse(await readFile(f.takeover.file, 'utf8'));
  expect(record.failure).toEqual({ reason, path: destination });
  record.message = unknownGuardian;
  await writeFile(f.takeover.file, JSON.stringify(record));
  const reopened = new PortalTakeover(f.root, f.options);
  expect(await reopened.run(connection, 'automatic', f.start)).toBe(reason === 'runtime-directory-busy');
  if (reason === 'restore-failed') expect(reopened.holdMessage).toBe(publicErrorMessage(failure));
});
it.each(['legacy', 'bounded-retry'])('recovers a saved %s runtime rename failure on client startup', async format => {
  const f = await fixture(); f.targets([]);
  const destination = path.join(f.root, 'portal-runtimes', 'a'.repeat(64));
  const native = `EPERM: operation not permitted, rename '${destination}.12345678-1234-1234-1234-123456789abc.tmp' -> '${destination}'`;
  const message = format === 'legacy' ? native : `Portal 运行时目录重命名失败（已等待 10 秒）。\nError: ${native}`;
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase: 'blocked',
    message: message + '\n已暂停自动切换和重试，请处理后点击启动按钮。', replacing: false }));
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(true);
  expect(f.options.discover).toHaveBeenCalledOnce();
  expect(f.start).toHaveBeenCalledWith(false);
  expect(f.takeover.holdMessage).toBe('');
  await expect(readFile(f.takeover.file)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('tries a persistent deployment failure only once per client launch and still allows manual recovery', async () => {
  const f = await fixture(); f.targets([]);
  const destination = path.join(f.root, 'portal-runtimes', 'b'.repeat(64));
  const failure = new Error(`Portal 运行时目录重命名失败（已等待 10 秒）。\nError: EPERM: operation not permitted, rename '${destination}.12345678-1234-1234-1234-123456789abc.tmp' -> '${destination}'`);
  f.start.mockRejectedValue(failure);
  await expect(f.takeover.run(connection, 'automatic', f.start)).rejects.toThrow('重命名失败');
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.start).toHaveBeenCalledTimes(1);
  const reopened = new PortalTakeover(f.root, f.options);
  await expect(reopened.run(connection, 'automatic', f.start)).rejects.toThrow('重命名失败');
  expect(await reopened.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.start).toHaveBeenCalledTimes(2);
  expect(publicErrorMessage(reopened.holdMessage)).toBe('Portal 运行时部署未完成，目录可能被占用，请稍后点击启动重试。');
  expect(reopened.holdMessage).toContain('EPERM');
  f.start.mockResolvedValue(undefined);
  expect(await reopened.run(connection, 'manual', f.start)).toBe(true);
  await expect(readFile(f.takeover.file)).rejects.toMatchObject({ code: 'ENOENT' });
});
it.each(['external-takeover', 'unknown-ownership', 'interrupted-start', 'other-directory', 'other-source', 'other-error'])(
  'keeps %s failures paused instead of treating them as recoverable deployment', async scenario => {
    const f = await fixture(); f.targets([]);
    const destination = path.join(f.root, scenario === 'other-directory' ? 'portal-service' : 'portal-runtimes', 'c'.repeat(64));
    const source = scenario === 'other-source' ? destination + '.backup' : destination + '.12345678-1234-1234-1234-123456789abc.tmp';
    const message = `${scenario === 'other-error' ? 'EIO' : 'EPERM'}: operation not permitted, rename '${source}' -> '${destination}'`;
    await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice',
      phase: scenario === 'interrupted-start' ? 'starting' : 'blocked', message,
      replacing: scenario === 'unknown-ownership' ? undefined : scenario === 'external-takeover' }));
    expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
    expect(f.options.discover).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
  },
);
it('does not bypass newly discovered guardian conflicts while recovering a deployment failure', async () => {
  const f = await fixture(); f.targets([{ ...f.a, service: undefined, problem: 'unverified guardian' }]);
  const destination = path.join(f.root, 'portal-runtimes', 'd'.repeat(64));
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase: 'blocked', replacing: false,
    message: `EPERM: operation not permitted, rename '${destination}.12345678-1234-1234-1234-123456789abc.tmp' -> '${destination}'` }));
  await expect(f.takeover.run(connection, 'automatic', f.start)).rejects.toThrow('unverified guardian');
  expect(f.start).not.toHaveBeenCalled();
  expect(f.options.stop).not.toHaveBeenCalled();
});
it('recovers a verified foreground orphan even after an older client paused on an unknown guardian', async () => {
  const f = await fixture();
  f.targets([{ id: 'orphan', root: f.root, label: 'orphan', pid: 123,
    orphan: { binary: '/client/heart-portal', proof: 'verified-launch' } }]);
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase: 'blocked',
    message: unknownGuardian + '\n已暂停自动切换和重试，请处理后点击启动按钮。', replacing: false }));
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(true);
  expect(f.events).toEqual(['validate', 'stop:orphan', 'start:true']);
  await expect(readFile(f.takeover.file)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('keeps an unknown guardian failure paused without a verified orphan', async () => {
  const f = await fixture();
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase: 'blocked',
    message: unknownGuardian, replacing: false }));
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.options.stop).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});
it('does not retry a failed orphan stop automatically', async () => {
  const f = await fixture();
  f.targets([{ id: 'orphan', root: f.root, label: 'orphan', pid: 123,
    orphan: { binary: '/client/heart-portal', proof: 'verified-launch' } }]);
  f.options.stop.mockRejectedValue(new Error('identity changed'));
  await expect(f.takeover.run(connection, 'automatic', f.start)).rejects.toThrow('identity changed');
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.options.stop).toHaveBeenCalledTimes(1);
  expect(f.start).not.toHaveBeenCalled();
});
it('does not clear a failed external takeover after recovering a client runtime', async () => {
  const f = await fixture();
  await expect(f.takeover.run(connection, 'automatic', async () => { throw new Error('external takeover failed'); })).rejects.toThrow();
  await f.takeover.clearRuntimeFailure(connection);
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.start).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(f.takeover.file, 'utf8')).replacing).toBe(true);
});
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-takeover-')); roots.push(root);
  const a: PortalConflict = { id: 'a', root: '/old-client', label: 'old-client', service: { label: 'old-client', root: '/old-client', file: '/old.plist', existing: false } };
  const b: PortalConflict = { id: 'b', root: '/independent', label: 'independent', service: { label: 'independent', root: '/independent', file: '', existing: true, kind: 'portable', binary: '/independent/heart-portal' } };
  let targets = [a, b];
  const events: string[] = [];
  const options = {
    discover: vi.fn(async () => [...targets]),
    stop: vi.fn(async (target: PortalConflict) => { events.push('stop:' + target.id); targets = targets.filter(item => item.id !== target.id); }),
    preflight: vi.fn(async () => { events.push('validate'); }),
  };
  const start = vi.fn(async (replacing: boolean) => { events.push(`start:${replacing}`); });
  return { root, a, b, options, start, events, takeover: new PortalTakeover(root, options), targets: (value: PortalConflict[]) => { targets = value; } };
}
it('validates the replacement and automatically stops every verified guardian before starting the client engine', async () => {
  const f = await fixture();
  expect(await f.takeover.run(connection, 'manual', f.start)).toBe(true);
  expect(f.events).toEqual(['validate', 'stop:a', 'stop:b', 'start:true']);
  await expect(readFile(f.takeover.file)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('ignores a legacy cancellation and automatically starts the client engine after restart', async () => {
  const f = await fixture();
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase: 'cancelled', message: 'old choice' }));
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(true);
  expect(f.events).toEqual(['validate', 'stop:a', 'stop:b', 'start:true']);
  await expect(readFile(f.takeover.file)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('does not start or repeatedly retry when an old supervisor cannot stop', async () => {
  const f = await fixture(); f.options.stop.mockRejectedValue(new Error('old guardian still alive'));
  await expect(f.takeover.run(connection, 'manual', f.start)).rejects.toThrow('已暂停');
  expect(f.start).not.toHaveBeenCalled(); expect(f.options.stop).toHaveBeenCalledTimes(1);
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.options.stop).toHaveBeenCalledTimes(1);
});
it('rejects a changed or newly introduced service during preflight before making any mutation', async () => {
  const f = await fixture();
  f.options.preflight.mockImplementation(async () => { f.targets([{ ...f.a, id: 'changed-registration' }]); });
  await expect(f.takeover.run(connection, 'manual', f.start)).rejects.toThrow('启动检查期间发生变化');
  expect(f.options.stop).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
});
it('does not start when an old guardian reappears after stop', async () => {
  const f = await fixture(); f.options.stop.mockResolvedValue();
  await expect(f.takeover.run(connection, 'manual', f.start)).rejects.toThrow('尚未完全停止');
  expect(f.start).not.toHaveBeenCalled();
});
it('pauses an unidentified runtime instead of killing by process name or retrying the client', async () => {
  const f = await fixture(); f.targets([{ ...f.a, service: undefined, problem: 'unknown guardian' }]);
  await expect(f.takeover.run(connection, 'manual', f.start)).rejects.toThrow('unknown guardian');
  expect(f.options.stop).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
});
it('keeps failed replacement stopped and remembers client priority on a later manual retry', async () => {
  const f = await fixture(); f.start.mockRejectedValueOnce(new Error('replacement failed'));
  await expect(f.takeover.run(connection, 'manual', f.start)).rejects.toThrow('replacement failed');
  const reopened = new PortalTakeover(f.root, f.options);
  expect(await reopened.run(connection, 'automatic', f.start)).toBe(false);
  expect(await reopened.run(connection, 'manual', f.start)).toBe(true);
  expect(f.start).toHaveBeenLastCalledWith(true);
});
it('starts normally without a conflict but never retries an unidentified native conflict', async () => {
  const f = await fixture(); f.targets([]);
  expect(await f.takeover.run(connection, 'manual', f.start)).toBe(true);
  expect(f.start).toHaveBeenCalledWith(false); f.start.mockClear();
  await expect(f.takeover.run(connection, 'automatic', f.start, true)).rejects.toThrow('无法确认旧守护');
  expect(f.start).not.toHaveBeenCalled();
});
it.each([
  ['stopping', '上次关闭旧 Portal 的过程未完成，已暂停自动启动，请手动重试。'],
  ['starting', '上次启动客户端 Portal 的过程未完成，已暂停自动启动，请手动重试。'],
  ['blocked', 'ENOENT: missing config\n已暂停自动切换和重试，请处理后点击启动按钮。'],
])('preserves the saved %s guidance and requires manual recovery', async (phase, message) => {
  const f = await fixture(); f.targets([]);
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase, replacing: true, message }));
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.takeover.holdMessage).toBe(message);
  expect(publicErrorMessage(f.takeover.holdMessage)).toBe(phase === 'blocked' ? '所需文件不存在，请检查配置后重试。' : message);
  expect(await f.takeover.run(connection, 'manual', f.start)).toBe(true);
  expect(f.start).toHaveBeenCalledWith(true);
});
it('uses the force discovery and stop path only after a manual action and validates even without conflicts', async () => {
  const f = await fixture();
  await expect(f.takeover.run(connection, 'automatic', f.start, false, true)).rejects.toThrow('只能手动');
  expect(f.options.discover).not.toHaveBeenCalled();
  expect(await f.takeover.run(connection, 'manual', f.start, false, true)).toBe(true);
  expect(f.options.discover).toHaveBeenCalledWith(connection, true);
  expect(f.options.stop).toHaveBeenCalledWith(f.a, true);
  expect(f.start).toHaveBeenCalledWith(true);
  f.events.length = 0;
  expect(await f.takeover.run(connection, 'manual', f.start, false, true)).toBe(true);
  expect(f.events).toEqual(['validate', 'start:true']);
});
it('rechecks a legacy recycled-PID failure automatically without bypassing stop verification', async () => {
  const f = await fixture();
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase: 'blocked', replacing: true,
    message: 'powershell.exe (1): Portal supervisor identity changed; refusing to stop an unrelated process\n已暂停自动切换和重试，请处理后点击启动按钮。' }));
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(true);
  expect(f.events).toEqual(['validate', 'stop:a', 'stop:b', 'start:true']);
  await expect(readFile(f.takeover.file)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('keeps a new stop failure blocked after retrying a legacy recycled PID', async () => {
  const f = await fixture();
  await writeFile(f.takeover.file, JSON.stringify({ schema: 1, identity: 'example.org/alice', phase: 'blocked',
    message: 'Portal supervisor identity changed; refusing to stop an unrelated process' }));
  f.options.stop.mockRejectedValue(new Error('Portal supervisor is still running'));
  await expect(f.takeover.run(connection, 'automatic', f.start)).rejects.toThrow('still running');
  expect(await f.takeover.run(connection, 'automatic', f.start)).toBe(false);
  expect(f.start).not.toHaveBeenCalled();
  expect(f.options.stop).toHaveBeenCalledTimes(1);
});
