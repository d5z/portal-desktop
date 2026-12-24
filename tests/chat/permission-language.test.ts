import { afterEach, expect, it, vi } from 'vitest';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { initializeLocale, locale } from '../../desktop/shared/i18n';
import {
  completeToolActivity,
  newToolActivity,
} from '../../desktop/renderer/chat/models/tool-activity';
import { permissionFeedback } from '../../desktop/renderer/shared/lib/permission-feedback';

const original = locale;
afterEach(() => initializeLocale(original));

it('translates the review without translating or dropping targets, destinations or tool input', async () => {
  const prompt = vi.fn().mockResolvedValue(false);
  const approval = new ToolApproval(prompt);
  const args = {
    tool: 'portal_file_copy',
    workspace: '/work',
    isolation: 'file-scope',
    arguments: { path: '数据 $& {tool}' },
    target: '/source/数据',
    destination: '/work/inputs/数据',
    reason: 'Internal diagnostics',
  };
  for (const lang of ['en', 'zh'] as const) {
    initializeLocale(lang);
    await approval.request(
      {
        endpoint: 'https://fixture.test/being',
        verb: 'security-approve',
        sceneId: 'scene',
        args: JSON.stringify(args),
      },
      new AbortController().signal,
    );
    const detail = prompt.mock.calls.at(-1)![0].detail;
    for (const label of lang === 'en'
      ? ['Tool', 'Workspace', 'Target', 'Destination', 'Arguments']
      : ['工具', '工作目录', '操作对象', '目标位置', '输入参数'])
      expect(detail).toContain(label);
    for (const value of [
      args.tool,
      args.workspace,
      args.target,
      args.destination,
      args.arguments.path,
    ])
      expect(detail).toContain(value);
    expect(detail).not.toContain(args.reason);
  }
});

it.each([
  ['Tool approval denied by user; operation was not executed.', '拒绝', 'denied'],
  ['Tool approval did not complete; operation was not executed', '未完成授权', 'did not complete'],
  ['Command revoked. The local process exited.', '已退出', 'process exited'],
  ['Command revoked. Process exit unconfirmed.', '尚未确认', 'Check the process'],
  ['Tool permission changed after submission.', '权限已变更', 'Permissions changed'],
  ['Access mode changed before execution', '权限已变更', 'Permissions changed'],
  ['Invalid device arguments: xPercent', '设备操作参数无效', 'Invalid device request'],
  ['Invalid parameters for the requested desktop action', '未执行设备操作', 'Nothing was executed'],
  ['Device task ended', '无法继续访问设备', 'no longer active'],
  [
    'Device access disabled: inputControl. Tell the user to enable it in Permissions.',
    '鼠标与键盘控制」已关闭',
    'Mouse and keyboard control is off',
  ],
  [
    'Device access disabled: screenCapture. Do not retry.',
    '屏幕捕获」已关闭',
    'Screen capture is off',
  ],
  ['Device operation does not match the request.', '设备操作与请求不符', 'does not match'],
  ['Device request stopped. Do not retry.', '本次设备请求已停止', 'request has stopped'],
  ['Device access disabled', '不允许', 'block'],
  ['File access prohibited', '不允许', 'block'],
  ['Kit disabled', '不允许', 'block'],
  ['Approval expired or consumed', '有效授权', 'No current approval'],
  ['Unknown, disabled or ambiguous external tool', '名称重复', 'duplicate name'],
])('translates an existing activity after switching language: %s', (message, zh, en) => {
  const resultDetail = 'Tool error: ' + message;
  const entries = [newToolActivity([], { call_id: 'one', name: 'portal_exec' }, 'one', 1)!];
  completeToolActivity(entries, {
    call_id: 'one',
    result: { isError: true, content: [{ type: 'text', text: resultDetail }] },
  });
  const trace = { type: 'tool', name: 'portal_exec', error: true, resultDetail: message };
  for (const entry of [entries[0], trace]) {
    initializeLocale('zh');
    expect(permissionFeedback(entry)).toContain(zh);
    initializeLocale('en');
    expect(permissionFeedback(entry)).toContain(en);
  }
  expect(entries[0].resultDetail).toBe(resultDetail);
});

it.each([
  ['sandbox_spawn', '命令未运行', 'command did not run'],
  ['sandbox_setup', '已有产物', 'any output'],
  ['command_exit', '文件权限', 'file permissions'],
])(
  'uses the reported failure code for %s without changing raw diagnostics',
  (failure_code, zh, en) => {
    const entries = [newToolActivity([], { call_id: 'one', name: 'portal_exec' }, 'one', 1)!];
    const text = 'EACCES: fixture';
    completeToolActivity(entries, {
      call_id: 'one',
      result: { isError: true, failure_code, content: [{ type: 'text', text }] },
    });
    initializeLocale('zh');
    expect(permissionFeedback(entries[0])).toContain(zh);
    initializeLocale('en');
    expect(permissionFeedback(entries[0])).toContain(en);
    expect(entries[0].resultDetail).toBe(text);
  },
);

it.each(['zh', 'en'] as const)('avoids conflicting retry advice after revocation in %s', lang => {
  initializeLocale(lang);
  const detail = 'Tool error: Command revoked. Process exit unconfirmed.';
  const finish = (content: string, next_action?: string) => {
    const entry = newToolActivity([], { name: 'portal_exec', input: { command: 'example' } }, 'one', 1)!;
    completeToolActivity([entry], { is_error: true, content, next_action });
    return entry;
  };
  const revoked = finish(detail);
  expect(permissionFeedback(revoked)).toContain(lang === 'zh' ? '勿重复操作' : 'Check the process');
  expect(revoked.resultDetail).toBe(detail);
  expect(revoked.nextAction).toBeUndefined();
  expect(finish(detail, 'Inspect the existing process').nextAction).toBe('Inspect the existing process');
  expect(finish('Command timed out').nextAction).toContain(lang === 'zh' ? '再试' : 'retrying');
});

it('distinguishes saved permission, skipped capture and unsent drafts from third-party output', () => {
  const entry = {
    type: 'tool',
    name: 'portal_desktop_action',
    resultDetail: 'Permission saved. This step was skipped. Nothing was added.',
  };
  initializeLocale('zh');
  expect(permissionFeedback(entry)).toContain('已跳过');
  initializeLocale('en');
  expect(permissionFeedback(entry)).toContain('skipped');
  entry.resultDetail = 'Permission saved. Added to the local draft. Nothing was sent.';
  expect(permissionFeedback(entry)).toContain('without sending');
  expect(permissionFeedback({ ...entry, name: 'other.capture' })).toBeUndefined();
  expect(permissionFeedback({ ...entry, type: 'think' })).toBeUndefined();
  expect(
    permissionFeedback({
      ...entry,
      name: 'other',
      error: true,
      resultDetail: 'Device access disabled',
    }),
  ).toBeUndefined();
  expect(
    permissionFeedback({
      ...entry,
      name: 'portal_exec',
      error: true,
      failureCode: 'command_exit',
      resultDetail: 'Tool error: File access prohibited',
    }),
  ).toBeUndefined();
});
