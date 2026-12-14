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

function preview(fields: Partial<WorkTaskOverview> = {}) {
  return renderToStaticMarkup(createElement(LocalFileAction.Provider, { value: vi.fn() },
    createElement(WorkTaskPreview, {
      task: { ...task, ...fields }, close: vi.fn(), openWork: vi.fn(), send: vi.fn(),
      answerQuestion: vi.fn(), acceptDelivery: vi.fn(), openDelivery: vi.fn(),
    })));
}

it('previews only the archived files even when the run summary links to mutable originals', () => {
  const html = preview();
  expect([...html.matchAll(/data-preview="([^"]+)"/g)].map(match => match[1]))
    .toEqual(task.result!.files.map(file => file.path));
  expect(html).toContain('href="https://example.com/help"');
  expect(preview({ result: { ...task.result!, files: [] } })).not.toContain('data-preview=');
});

it('keeps a delivery read-only in chat when requirements change or the task has been accepted', () => {
  expect(preview()).toContain('>验收通过<');
  const updated = preview({ currentPlanVersion: 3 });
  expect(updated).not.toContain('>验收通过<');
  expect(updated).toContain('按当前要求复核交付');
  expect(preview({ stage: 'done' })).not.toContain('>验收通过<');
});
