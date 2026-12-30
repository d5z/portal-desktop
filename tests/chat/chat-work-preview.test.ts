import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WorkTaskPreview } from '../../desktop/renderer/chat/components/work-task-preview';
import { LocalFileAction } from '../../desktop/renderer/shared/components/local-file-link';
import type { WorkTaskOverview } from '../../desktop/shared/work/split';

// Show which paths would be checked and opened without touching the local filesystem.
vi.mock(import('../../desktop/renderer/shared/components/local-file-link'), async (original) => ({
  ...await original(),
  LocalFileLink: ({ path }) => createElement('button', { 'data-preview': path }),
}));

const task: WorkTaskOverview = {
  id: 'work_report', title: '出库对账', stage: 'review', createdAt: 1,
  currentPlanVersion: 2, deliveryPlanVersion: 2,
  result: {
    id: 'turn_2', at: 2, status: 'done',
    summary: '已更新[对账表](/workspace/report.csv)和 `notes.md`。附[说明](https://example.com/help)。',
    files: [
      { name: 'report.csv', path: '/deliveries/hash_2/report.csv' },
      { name: 'notes.md', path: '/deliveries/hash_3/notes.md' },
    ],
  },
};

function preview(fields: Partial<WorkTaskOverview> = {}, unavailable = false) {
  return renderToStaticMarkup(createElement(LocalFileAction.Provider, { value: vi.fn() },
    createElement(WorkTaskPreview, {
      task: { ...task, ...fields }, unavailable, close: vi.fn(), openWork: vi.fn(), send: vi.fn(),
      answerInput: vi.fn(), answerQuestion: vi.fn(), delegateChoice: vi.fn(), acceptDelivery: vi.fn(), openDelivery: vi.fn(),
    })));
}

it.each(['work_report', 'goal_report'])('explains an unavailable source before navigation in %s', id => {
  const html = preview({ id, chatSource: { sceneId: 'other-device', seq: 42 } });
  expect(html).toContain('来源对话在本机暂不可用。');
  expect(html).not.toContain('查看原消息');
  expect(preview({ id })).not.toContain('来源对话在本机暂不可用。');
});

it('previews only the archived files even when the run summary links to mutable originals', () => {
  const html = preview();
  expect([...html.matchAll(/data-preview="([^"]+)"/g)].map(match => match[1]))
    .toEqual(task.result!.files.map(file => file.path));
  expect(html).toContain('href="https://example.com/help"');
  expect(preview({ result: { ...task.result!, files: [] } })).not.toContain('data-preview=');
});

it('presents executor choices before existing questions without a second blocker prompt', () => {
  const html = preview({
    stage: 'blocked',
    decision: '执行器已阻塞',
    inputRequest: { id: 'request', questions: [
      { prompt: '输出什么格式？', options: ['表格', '文档'], descriptions: ['方便筛选', '便于阅读'] },
      { prompt: '收件人是谁？', options: [] },
    ] },
    questions: [{ id: 'ask', prompt: '另一个问题', status: 'open', options: ['甲', '乙'] }],
  });
  expect(html).toContain('待答复');
  expect(html).toContain('输出什么格式？');
  expect(html).toContain('方便筛选');
  expect(html).toContain('收件人是谁？');
  expect(html).toContain('答复并继续');
  expect(html).toContain('另一个问题');
  expect(html).not.toContain('让 Being 选');
  expect(html).not.toContain('执行器已阻塞');
  expect(html).not.toContain('>验收通过<');
});

it('keeps a cached question visible and disables answering until progress refreshes', () => {
  const inputRequest = { id: 'request', questions: [{ prompt: '选择规格', options: ['普通', '高清'] }] };
  const html = preview({ stage: 'blocked', inputRequest }, true);
  expect(html).toContain('选择规格');
  expect(html).not.toContain('让 Being 选');
  expect(html).toMatch(/<button(?=[^>]*aria-label="普通")[^>]*disabled/);
  expect(html).toMatch(/<textarea[^>]*readOnly/i);
});

it('keeps a delivery read-only in chat when requirements change or the task has been accepted', () => {
  expect(preview()).toContain('>验收通过<');
  const updated = preview({ currentPlanVersion: 3 });
  expect(updated).not.toContain('>验收通过<');
  expect(updated).toContain('按当前要求复核交付');
  expect(preview({ stage: 'done' })).not.toContain('>验收通过<');
});
