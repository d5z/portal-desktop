import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initializeLocale } from '../../desktop/shared/i18n';
import { visibleMessageText } from '../../desktop/renderer/chat/history/reconcile';
import { searchEntries } from '../../desktop/renderer/chat/history/conversation-search';
import {
  documentReadNotice,
  replyFailure,
} from '../../desktop/renderer/chat/models/document-failure';
import {
  completeToolActivity,
  newToolActivity,
} from '../../desktop/renderer/chat/models/tool-activity';

beforeEach(() => {
  initializeLocale('zh');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  initializeLocale('zh');
});

it.each([
  ['fetch_document', { result: { isError: true, content: 'permission_denied' } }, '申请查看权限'],
  ['read_file', { is_error: true, content: 'ENOENT\n at read(secret)' }, '最新链接'],
  ['portal_file_read', { exit_code: 1, stderr: 'Traceback: secret' }, '粘贴'],
  ['act', { content: '[being-home] {"error":{"code":"token_expired"}}' }, '重新连接'],
  [
    'feishu.fetch_document',
    { structuredContent: { error_code: 'feishu_app_scope_required' } },
    '飞书开放平台',
  ],
  ['fetch_document', { content: '{"code":403,"msg":"secret"}' }, '申请查看权限'],
  ['fetch_document', { structuredContent: { success: false } }, '重试'],
] as const)(
  'protects %s failure %j in collapsed and expanded activity',
  (name, response, action) => {
    const entry = newToolActivity([], { name, input: { body: 'fetch_document id=1' } }, 'row', 1)!;
    completeToolActivity([entry], { ...response, summary: 'ERR_SECRET', next_action: 'secret' });
    expect(entry.error).toBe(true);
    expect(entry.result).toContain(action);
    expect(entry.resultDetail).toBe(entry.result);
    expect(entry.nextAction).toBeUndefined();
    expect(
      JSON.stringify([entry.result, entry.resultDetail, vi.mocked(console.warn).mock.calls]),
    ).not.toMatch(
      /secret|Traceback|ENOENT|permission_denied|token_expired|feishu_app_scope_required/i,
    );
    expect(console.warn).toHaveBeenCalledWith(
      '[chat] document read failed',
      expect.objectContaining({ source: 'tool' }),
    );
  },
);

it.each([
  ['读取文档失败：ERR_INTERNAL\n{"secret":1}', '重试'],
  [
    '<thinking>hidden</thinking>\n无法读取文档\n```json\n{"error":"permission_denied","secret":',
    '申请查看权限',
  ],
  ['{"error":{"code":"DOCUMENT_NOT_FOUND","stack":"secret"}}', '最新链接'],
  ['fetch_document failed\nError: secret\n    at read()', '重试'],
])('filters live, historical and searchable replies %s', (raw, action) => {
  const visible = visibleMessageText('being', raw, true);
  expect(visible).toContain(action);
  expect(visible).not.toMatch(/secret|ERR_|\{|\bat |DOCUMENT_/);
  expect(visibleMessageText('assistant', raw)).toBe(visible);
  expect(visibleMessageText('user', raw)).toBe(raw);
  const rows = [{ seq: 1, role: 'assistant', content: raw }];
  expect(searchEntries(rows, 'secret')).toHaveLength(0);
  expect(searchEntries(rows, action)).toHaveLength(1);
});

it('keeps ordinary replies and successful JSON file contents', () => {
  const content = '{"error":"example","ok":false}';
  const entry = newToolActivity([], { name: 'read_file' }, 'row', 1)!;
  completeToolActivity([entry], { is_error: false, content });
  expect(entry.resultDetail).toBe(content);
  expect(entry.error).toBe(false);
  expect(visibleMessageText('assistant', content)).toBe(content);
  expect(replyFailure('请稍后再试', 'send')).toBe('请稍后再试');
});

it('logs only diagnostic metadata for SSE and HTTP errors', () => {
  expect(replyFailure('DOC_READ_FAILED: 403 secret', 'stream')).toContain('申请查看权限');
  expect(replyFailure('{"error":"secret"}', 'send')).toContain('重试');
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('secret');
  expect(console.warn).toHaveBeenCalledTimes(2);
});

it('provides a localized fallback for an unknown read failure', () => {
  initializeLocale('en');
  expect(replyFailure('DOCUMENT_READ_FAILED: secret', 'stream')).toContain('paste');
});

it('keeps an explicitly successful read quoting a JSON example', () => {
  const reply = '已成功读取文档，内容如下。\n{"error":"example"}';
  expect(visibleMessageText('assistant', reply)).toBe(reply);
});

it('recognizes a missing document without a JSON wrapper', () => {
  expect(visibleMessageText('being', '打开文档时遇到 ENOENT')).toContain('最新链接');
});

it('handles a structured string code without an explicit failure flag', () => {
  const entry = newToolActivity([], { name: 'fetch_document' }, 'row', 1)!;
  completeToolActivity([entry], { result: { code: 'DOC_NOT_FOUND', content: 'secret' } });
  expect(entry.resultDetail).toContain('最新链接');
  expect(entry.result).not.toContain('secret');
});

it.each([
  { error: 'kit_call_ledger_full', code: 'kit_call_ledger_full', message: 'kit_call_ledger_full' },
  { error: '读取没有完成，请稍后重试' },
])('gives a recovery step for the document request when HTTP 409 returns %j', (body) => {
  const hint = replyFailure(JSON.stringify(body), 'send', '读取样本文档末行');
  expect(hint).toContain('本次未取得文档内容');
  expect(hint).toContain('重试');
  expect(hint).not.toMatch(/kit_call|[{}]/);
});

it.each([
  '⚠ ZQ_X77',
  '⚠ {"error":"kit_call_ledger_full"}',
  '⚠ Error: private_trace\n at secret.js:99',
  '⚠️ 读取没有完成，请稍后重试',
])('shows only the localized recovery instruction for %s', (warning) => {
  expect(documentReadNotice('读取样本文档末行', warning)).toBe(
    '本次未取得文档内容。请稍后重试，或直接粘贴需要处理的内容。',
  );
});

it('preserves permission guidance and ignores unrelated notices', () => {
  const question = '读取样本文档末行';
  const permission = replyFailure('{"error":"permission_denied"}', 'send', question);
  expect(documentReadNotice(question, '⚠ ' + permission)).toBe(permission);
  expect(documentReadNotice('查询天气', '⚠ 请求失败')).toBeUndefined();
  expect(documentReadNotice(question, '正在连接')).toBeUndefined();
});

it('provides the result and recovery step in English', () => {
  initializeLocale('en');
  const hint = documentReadNotice('Read the document', '⚠ UNKNOWN');
  expect(hint).toContain('didn’t get the document content');
  expect(hint).toContain('Try again');
});
