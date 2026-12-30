import { expect, it } from 'vitest';
import { visibleMessageText } from '../../desktop/renderer/chat/history/reconcile';
import { searchEntries } from '../../desktop/renderer/chat/history/conversation-search';

const stamp = '[12-30 19:39]';

it('hides split reply time labels across streaming, history and search', () => {
  const content = stamp + ' 正文';
  for (let i = 1; i <= stamp.length + 1; i++)
    expect(visibleMessageText('being', content.slice(0, i), true)).toBe('');
  expect(visibleMessageText('being', content, true)).toBe('正文');
  expect(visibleMessageText('assistant', '<thinking>plan</thinking>\n' + content)).toBe('正文');
  const rows = [{ seq: 1, role: 'assistant', content }];
  expect(searchEntries(rows, '19:39')).toHaveLength(0);
  expect(searchEntries(rows, '正文')[0].text).toBe('正文');
  expect(rows[0].content).toBe(content);
  expect(visibleMessageText('user', content)).toBe(content);
});

it('preserves standalone times, links, examples and ordinary brackets', () => {
  for (const text of [stamp, stamp + '(url)', '时间 ' + stamp, '[12-30 25:00] 示例', '[提示] 正文'])
    expect(visibleMessageText('being', text)).toBe(text);
});
