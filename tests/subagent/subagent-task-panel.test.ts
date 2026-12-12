import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ChatMessageMarkdown } from '../../desktop/renderer/shared/components/markdown';
import { HistoricalSubagentActivity } from '../../desktop/renderer/chat/components/messages';
import { SubagentTaskPanel } from '../../desktop/renderer/subagent/components/tasks';
import { SceneScheduling } from '../../desktop/renderer/chat/components/scheduling';
import type { SceneTask, SubagentStep } from '../../desktop/shared/subagent';

const task: SceneTask = { id: 'sub_live', sceneId: 'scene', status: 'running', createdAt: 1, brief: '文件校验\n完整任务说明' };
const steps: SubagentStep[] = [
  { kind: 'thinking', at: 1 },
  { kind: 'tool', at: 2, callId: 'read', name: 'read', input: 'read file' },
  { kind: 'tool', at: 3, callId: 'exec', name: 'python', input: 'time.sleep(45)' },
  { kind: 'tool-result', at: 4, callId: 'read', name: 'read', output: 'FILE_CONTENT' },
];
const render = (value: SceneTask, activity: SubagentStep[], selected = true) => renderToStaticMarkup(createElement(SubagentTaskPanel, {
  tasks: [value], details: [{ taskId: value.id, steps: activity }], initialSelectedId: selected ? value.id : undefined,
  error: '', onRetry() {}, onClose() {},
}));

it.each([
  ['queued', 'running', '2 个执行中', '2 项进行中'],
  ['cancelled', 'interrupted', '2 个未完成', '2 项未完成'],
  ['budget_exhausted', 'timeout', '2 个未完成', '2 项未完成'],
  ['done', 'unknown', '1 个状态待确认', '1 项状态待确认'],
  ['running', 'failed', '1 个未完成', '1 项未完成'],
  ['unknown', 'unknown', '2 个状态待确认', '2 项状态待确认'],
] as const)('keeps mixed %s/%s states visible in both summaries', (first, second, panelSummary, sceneSummary) => {
  const tasks = [{...task, status: first}, {...task, id: 'other', status: second}];
  const panel = renderToStaticMarkup(createElement(SubagentTaskPanel, {tasks, details: [], error: '', onRetry() {}, onClose() {}}));
  const scene = renderToStaticMarkup(createElement(SceneScheduling, {tasks, hint: ''}));
  expect(panel).toContain(panelSummary);
  expect(scene).toContain(sceneSummary);
  if (first === 'running') { expect(panel).toContain('1 个执行中'); expect(scene).toContain('1 项进行中'); }
});

it('keeps an unknown task message in its process instead of presenting a final result', () => {
  const html = render({...task, status: 'unknown'}, [{kind: 'message', at: 2, output: '仍在处理文件'}]);
  expect(html).not.toContain('<h3>执行结果</h3>');
  expect(html).toContain('仍在处理文件');
});

it('keeps an outstanding parallel tool running after another tool returns, in list and detail', () => {
  expect(render(task, steps, false)).toContain('正在运行 python');
  const html = render(task, steps);
  expect(html).toContain('正在运行 python');
  expect(html).toContain('正在执行');
  expect(html).not.toContain('结果未确认');
  expect(html).toContain('time.sleep(45)');
  expect(html).toContain('FILE_CONTENT');
  expect(html).toContain('完整任务说明');
  expect(html).toContain('aria-label="子智能体思考过程"');
  expect(html).not.toMatch(/<details[^>]*\bopen[= >]/);
  expect(html).toContain('任务说明');
});

it('keeps the result visible while grouping tool input and output in the collapsed process', () => {
  const html = render({ ...task, status: 'done', endedAt: 6 }, [...steps,
    { kind: 'tool-result', at: 5, callId: 'exec', name: 'python', failed: true, output: 'TEST_ERROR' },
    { kind: 'message', at: 6, output: '**最终结论**：文件不存在，未修改。' },
    { kind: 'finished', at: 6 },
  ]);
  expect(html).toContain('执行失败');
  expect(html.match(/<strong>python<\/strong>/g)).toHaveLength(1);
  expect(html).toContain('TEST_ERROR');
  expect(html).toContain('执行结果');
  expect(html).toContain('<strong>最终结论</strong>');
  expect(html).not.toContain('正在执行');
});

it('keeps a history-only task behind a closed execution disclosure', () => {
  const html = renderToStaticMarkup(createElement(HistoricalSubagentActivity, {
    tasks: [{ ...task, status: 'done', callback: 'sent', resultPreview: '文件已核对' }], onOpen() {},
  }));
  expect(html).toContain('执行过程</span>');
  expect(html).toMatch(/<details[^>]*>[\s\S]*<\/summary>[\s\S]*查看子智能体执行详情[\s\S]*<\/details>/);
  expect(html).not.toMatch(/<details[^>]*\bopen[= >]|文件已核对|Heart 已接收/);
});

it('renders the legacy name in reply prose while preserving authored input and code', () => {
  const content = '内置 Pi 已完成。Raspberry Pi 和 `Pi Subagent` 是原文。';
  const reply = renderToStaticMarkup(createElement(ChatMessageMarkdown, { content }));
  expect(reply).toContain('内置子代理已完成');
  expect(reply).toContain('Raspberry Pi');
  expect(reply).toContain('<code>Pi Subagent</code>');
  expect(renderToStaticMarkup(createElement(ChatMessageMarkdown, { content, sent: true }))).toContain('内置 Pi 已完成');
});
