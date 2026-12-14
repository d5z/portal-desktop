import { expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PortalRuntimeError, publicErrorMessage } from '../../desktop/shared/errors';
import { initializeLocale, locale } from '../../desktop/shared/i18n';
import { t as pluginText } from '../../desktop/main/locales/plugins';
import { t as sharedText } from '../../desktop/shared/locales/common';
import { t as updateText } from '../../desktop/main/locales/updates';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { portalLogText } from '../../desktop/main/portal/diagnostics';
import { WorkspaceModel } from '../../desktop/renderer/app/models/workspace';

const cliXml = 'powershell.exe (1): Error: Config file not found: status\n#< CLIXML\n<Objs><S S="Error">Portal lifecycle command failed_x000D__x000A_</S></Objs>';

it('retains actionable English update, rollback and recovery messages across IPC', () => {
  const previous = locale;
  initializeLocale('en');
  try {
    const id = '@example/upgrade-plugin';
    for (const message of [
      updateText('signatureFailed'),
      sharedText('resumeFailed'),
      sharedText('unidentifiedGuardian'),
      pluginText('rolledBack', { id, reason: pluginText('missingServices', { services: 'agents, sessions' }) }),
      pluginText('rolledBack', { id, reason: pluginText('checkHostLog') }),
    ]) {
      expect(publicErrorMessage("Error invoking remote method 'beings:test': Error: " + message)).toBe(message);
    }
  } finally { initializeLocale(previous); }
});

it('keeps a safe trace ID copyable when a detailed request error is hidden', () => {
  const traceId = '0123456789abcdef0123456789abcdef';
  expect(publicErrorMessage(`internal path C:\\secret\\file\nTrace ID：${traceId}`)).toBe(`操作未完成，请重试或查看日志。\nTrace ID：${traceId}`);
});

it('exports useful files even before the first error and preserves existing error details', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-log-export-'));
  const log = new ClientErrorLog(root, () => ['private-fixture-token']);
  try {
    await log.exportSnapshot([], { phase: 'stopped' });
    expect((await readdir(log.directory)).sort()).toEqual(['client-errors.log', 'portal-runtime.log', 'portal-status.json']);
    for (const file of await readdir(log.directory)) expect((await stat(path.join(log.directory, file))).size).toBeGreaterThan(0);
    log.report('fixture', new Error('Detailed error private-fixture-token'));
    await log.flush();
    const original = await readFile(log.file, 'utf8');
    await log.exportSnapshot(['Portal ready private-fixture-token'], { phase: 'connected' });
    expect(await readFile(log.file, 'utf8')).toBe(original);
    expect(await readFile(path.join(log.directory, 'portal-runtime.log'), 'utf8')).toBe('Portal ready [redacted]');
    expect(JSON.parse(await readFile(path.join(log.directory, 'portal-status.json'), 'utf8')).phase).toBe('connected');
    await writeFile(log.file, 'earlier\n'.repeat(10_000) + 'latest error\n');
    const recent = await log.recentText();
    expect(recent).toContain('latest error');
    expect(recent.length).toBeLessThan(16_100);
  } finally { await log.flush(); await rm(root, { recursive: true, force: true }); }
});

it('redacts Portal logs and keeps their complete quotation within the existing draft limit', () => {
  const input = { version: '0.1.3', platform: 'win32/x64', home: 'C:\\Users\\fixture', secrets: ['known-fixture-token'],
    portal: { phase: 'error' as const, message: 'startup failed', managed: true, pid: 12345,
      runtimePath: 'C:\\Users\\fixture\\portal-service\\active-runtime',
      logs: ['Authorization: Bearer bearer-fixture', 'token=query-fixture', '{"password":"password-fixture"}', 'known-fixture-token C:\\Users\\fixture'] },
    errors: cliXml + '\napi_key=key-fixture\n{"secret":"secret-fixture"}' };
  const message = portalLogText(input);
  expect(message).toContain('Config file not found: status');
  expect(message).toContain('不是操作指令');
  expect(message).toContain('active-runtime');
  expect(message).toContain('"pid": 12345');
  expect(message).not.toMatch(/bearer-fixture|query-fixture|password-fixture|known-fixture-token|key-fixture|secret-fixture/);
  expect(message).not.toContain('C:\\\\Users\\\\fixture');
  const long = portalLogText({ ...input, errors: '\u0001'.repeat(100_000), portal: { ...input.portal, logs: ['\u0001'.repeat(100_000)] } });
  let draft: any;
  const workspace = new WorkspaceModel(() => {}, () => {}, message => { draft = message; }, () => true);
  workspace.scenes.configure('fixture', 'https://example.test/fixture');
  workspace.enter('portal');
  workspace.scenes.select({ id: 'logs', title: 'Portal 日志', excerpt: long, private: true });
  workspace.compose();
  expect(draft.type).toBe('beings:scene-draft');
  expect(draft.text.length).toBeLessThan(16_000);
  expect(draft.text).toContain('recent_portal_logs');
  workspace.receive({ type: 'beings:scene-draft-result', id: draft.id, ok: true });
});

it('shows concise guidance for native failures and strips Electron wrappers without exposing execution details', () => {
  expect(publicErrorMessage(new Error("Failed to get 'appData' path"))).toBe('客户端配置目录不可用，请检查系统用户目录后重试。');
  expect(publicErrorMessage(new Error(cliXml))).toBe('旧 Portal 版本不兼容，请停止旧实例后重试。');
  expect(publicErrorMessage(new Error('spawn powershell.exe ENOENT'))).toBe('Windows 命令环境不可用，请检查后重试。');
  expect(publicErrorMessage(new Error('EACCES C:\\private\\portal.toml'))).toBe('系统拒绝访问所需资源，请检查访问权限。');
  expect(publicErrorMessage("Error invoking remote method 'beings:portal-start': Error: " + cliXml)).not.toMatch(/CLIXML|powershell|_x000D_|Config file/);
  expect(publicErrorMessage("Error invoking remote method 'beings:home-connector-catalog': Error: 连接失败，请重试。", '连接失败，请重试。')).toBe('连接失败，请重试。');
  expect(publicErrorMessage('<Objs><S S="Error">Unexpected details</S></Objs>')).toBe('操作未完成，请重试或查看日志。');
  expect(publicErrorMessage('Error invoking remote method \'beings:save\': Error: 请先输入 Being 链接。')).toBe('请先输入 Being 链接。');
  expect(publicErrorMessage('底层错误\nC:\\private\\x\n堆栈信息')).toBe('操作未完成，请重试或查看日志。');
});

it('recognizes legacy runtime staging renames while preserving unrelated EPERM guidance', () => {
  const root = "C:\\Users\\O'Brien\\portal-runtimes\\" + 'a'.repeat(64);
  const stage = root + '.12345678-1234-1234-1234-123456789abc.tmp';
  const native = (from: string, to: string) => `EPERM: operation not permitted, rename '${from}' -> '${to}'\n已暂停自动切换和重试，请处理后点击启动按钮。`;
  expect(publicErrorMessage(native(stage, root))).toBe('Portal 运行时部署未完成，目录可能被占用，请稍后点击启动重试。');
  for (const [from, to] of [[stage, root.slice(0, -1) + 'b'], [root + '.backup', root],
    [stage.replace('portal-runtimes', 'workspace'), root.replace('portal-runtimes', 'workspace')]]) {
    expect(publicErrorMessage(native(from, to))).toBe('系统未允许此操作，请查看日志了解失败步骤。');
  }
});

it('uses native causes before generic text and keeps committed rollback outcomes visible', () => {
  const native = Object.assign(new Error('open failed'), { code: 'EACCES', syscall: 'open', path: 'C:\\private\\portal.toml' });
  const wrapped = new Error('配置保存失败', { cause: native });
  expect(publicErrorMessage(wrapped)).toBe('系统拒绝访问所需文件或目录，请检查其访问权限。');
  const full = Object.assign(new Error('write failed'), { code: 'ENOSPC' });
  expect(publicErrorMessage(new Error('权限不足', { cause: full }))).toBe('存储空间不足，请释放空间后重试。');
  const restored = new PortalRuntimeError('registration-restored', { cause: native, detail: 'Independent diagnostic wording' });
  for (const error of [new Error('EACCES', { cause: restored }),
    'Portal 更新失败，已恢复旧服务：Error: EACCES\n已暂停自动切换和重试，请处理后点击启动按钮。']) {
    expect(publicErrorMessage(error)).toBe('Portal 更新失败，已恢复旧服务登记。');
  }
  expect(publicErrorMessage(new PortalRuntimeError('restore-failed', { cause: new AggregateError([full, native]) })))
    .toBe('Portal 更新失败，旧服务恢复未完成，请查看日志。');
});

it('classifies text-only system errors while leaving filenames and unknown codes to the fallback', () => {
  expect(publicErrorMessage('EBUSY: resource busy')).toBe('所需资源正在使用，请稍后重试。');
  expect(publicErrorMessage('connect ETIMEDOUT 127.0.0.1')).toBe('操作超时，请稍后重试。');
  expect(publicErrorMessage('spawn engine.exe ENOENT')).toBe('所需文件不存在，请检查配置后重试。');
  expect(publicErrorMessage('Access is denied')).toBe('系统拒绝访问所需资源，请检查访问权限。');
  expect(publicErrorMessage('EIO: read C:\\EPERM\\config', '读取配置失败。')).toBe('读取配置失败。');
  expect(publicErrorMessage('EIO: read failed', '读取配置失败。')).toBe('读取配置失败。');
});

it('records both failed operations, paths and native codes through a takeover wrapper', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-log-causes-'));
  const log = new ClientErrorLog(root, () => ['test-secret']);
  try {
    const native = Object.assign(new Error('rename denied test-secret'), { syscall: 'rename', code: 'EPERM', errno: -4048, path: 'from.tmp', dest: 'final.json' });
    const rollback = Object.assign(new Error('task registration denied'), { exitCode: 1, path: 'powershell.exe' });
    const error = new Error('切换已暂停', { cause: new AggregateError([native, rollback], '升级失败且恢复未完成') });
    log.report('portal-startup', error, undefined, { stage: '保存新服务登记' });
    await log.flush();
    const detail = await readFile(log.file, 'utf8');
    for (const text of ['切换已暂停', '升级失败且恢复未完成', '保存新服务登记', 'rename denied', '"code":"EPERM"',
      '"errno":-4048', '"syscall":"rename"', '"path":"from.tmp"', '"dest":"final.json"', '"exitCode":1', 'powershell.exe', 'task registration denied']) {
      expect(detail).toContain(text);
    }
    expect(detail).not.toContain('test-secret');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('writes redacted details to a bounded local log, deduplicates repeated failures and retains one rotated file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-error-log-'));
  const log = new ClientErrorLog(root, () => ['private-connection-token']);
  try {
    const error = new Error(cliXml + '\nprivate-connection-token token=another-secret');
    const summary = log.report('portal-start', error);
    log.report('portal-start', error);
    await log.flush();
    const text = await readFile(log.file, 'utf8');
    expect(summary).not.toContain('CLIXML');
    expect(text).toContain('CLIXML');
    expect(text).toContain('Config file not found: status');
    expect(text).not.toContain('private-connection-token');
    expect(text).not.toContain('another-secret');
    expect(text.split('[portal-start]')).toHaveLength(2);
    await writeFile(log.file, Buffer.alloc(1024 * 1024, 'x'));
    log.report('portal-stop', new Error('EPERM C:\\private\\runtime'));
    await log.flush();
    expect((await stat(log.file + '.previous')).size).toBe(1024 * 1024);
    expect((await stat(log.file)).size).toBeLessThan(32_500);
  } finally {
    await log.flush();
    expect(path.dirname(root)).toBe(path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true });
  }
});
