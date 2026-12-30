import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { authorizeCapability } from '../../desktop/main/capabilities/policy';
import { ClientCapabilityRuntime } from '../../desktop/main/capabilities/runtime';
import { parseConnection } from '../../desktop/main/chat/connection';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { ToolApproval, type ApprovalPrompt } from '../../desktop/main/chat/tool-approval';
import { t } from '../../desktop/main/locales/work';
import { workCapability } from '../../desktop/main/work/capability';
import type { LoadApprovalData } from '../../desktop/main/work/approval';
import { newWorkItem } from '../../desktop/main/work/items';
import { workPriorities } from '../../desktop/shared/work/domain';
import { ToolApprovalDialog } from '../../desktop/renderer/app/components/permissions';
import type { AppModel } from '../../desktop/renderer/app/models/app';
import { initializeLocale, locale } from '../../desktop/shared/i18n';
import { workDraftLink } from '../../desktop/shared/work/references';

function fixture(load?: LoadApprovalData) {
  const connection = parseConnection('https://fixture.test/alice/?token=fixture');
  const scene = {
    scene_id: 'desktop-' + randomUUID(),
    scene_meta: { client: 'test', scene_label: 'Chat' },
  };
  const proxy = new ChatProxy(
    () => connection,
    async () => new Response(new ReadableStream()),
    scene,
  );
  const send = (message: string, guide?: string) =>
    proxy.handle(
      new Request('beings://chat/api/chat/stream', {
        method: 'POST',
        body: JSON.stringify({ message, scene_meta: { guide } }),
      }),
    );
  const run = vi.fn(async () => 'ok');
  const prompt = vi.fn(async (_input: ApprovalPrompt) => false);
  let full = false;
  const approvals = new ToolApproval(() => (full ? 'full-access' : 'supervised'), prompt);
  const runtime = new ClientCapabilityRuntime(
    [
      workCapability(
        run,
        (endpoint, sceneId, id) => proxy.mentionsWorkItem(endpoint, sceneId, id),
        load,
      ),
    ],
    (context, plan) => authorizeCapability(context, plan, approvals, { allowExec: true }),
  );
  const context = {
    endpoint: connection.endpoint,
    sceneId: scene.scene_id,
    generation: 1,
    signal: new AbortController().signal,
    caller: 'heart' as const,
  };
  const call = { capability: 'work', operation: 'task.get', allowExec: true, supervised: true };
  const item = 'work_' + randomUUID();
  const summary = { ...call, input: { item_id: item } };
  return {
    send,
    run,
    prompt,
    runtime,
    context,
    call,
    item,
    summary,
    enableFull: () => {
      full = true;
    },
  };
}

it('describes normalized edits but never grants them through a task reference', async () => {
  const load = vi.fn(async () => ({
    items: [],
    results: [],
    projects: [{ id: 'docs', name: 'Handbook', directory: '', createdAt: 1 }],
  }));
  const { context, call, runtime, item, prompt, run, send, enableFull } = fixture(load);
  const response = await send(workDraftLink('Draft', item));
  const input = {
    item_id: item,
    title: 'New draft',
    priority: 'urgent',
    project_id: 'docs',
    dueDate: '',
    expectedVersion: 5,
  };
  const change = { ...call, operation: 'task.update', input };
  await expect(runtime.invoke(change, context)).rejects.toThrow('approval_denied');
  expect(prompt).toHaveBeenCalledTimes(1);
  const card = prompt.mock.calls[0][0];
  expect(card.message).toBe(t('allowUpdateTask'));
  expect(card.preview).toContain('New draft');
  expect(card.preview).toContain(workPriorities.urgent);
  expect(card.preview).toContain('Handbook');
  expect(card.preview).toContain(t('changeClear'));
  expect(card.preview).not.toContain('expectedVersion');
  expect(card.preview).not.toContain(item);
  expect(JSON.parse(card.detail).input).toMatchObject({ projectId: 'docs', expectedVersion: 5 });
  expect(run).not.toHaveBeenCalled();
  enableFull();
  await expect(runtime.invoke(change, context)).resolves.toBe('ok');
  expect(run).toHaveBeenCalledTimes(1);
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
  await response.body?.cancel();
});

it.each(['zh', 'en'] as const)(
  'shows the actual delivery and action before approval (%s)',
  async (language) => {
    const previous = locale;
    try {
      initializeLocale(language);
      const item = newWorkItem(
        'work_' + randomUUID(),
        {
          title: 'Release notes',
          description: '',
          executor: '',
          projectId: '',
          parentId: '',
          stage: 'review',
          labels: [],
          priority: 'none',
          dueDate: '',
        },
        Date.now(),
        'being',
      );
      const resultId = randomUUID();
      item.executions = [
        {
          resultId,
          executor: 'internal',
          taskId: 'sub_' + randomUUID(),
          at: Date.now(),
          status: 'done',
          deliveryVersion: 7,
        },
      ];
      const { runtime, context, call, prompt } = fixture(async () => ({
        items: [item],
        results: [],
      }));
      const input = { item_id: item.id, resultId, expectedVersion: 4, deliveryPlanVersion: 3 };
      await expect(
        runtime.invoke({ ...call, operation: 'delivery.accept', input }, context),
      ).rejects.toThrow('approval_denied');
      const request = {
        ...prompt.mock.calls[0][0],
        id: randomUUID(),
        requestedAt: Date.now(),
        taskTitle: 'Chat name',
      };
      const html = renderToStaticMarkup(
        createElement(ToolApprovalDialog, {
          app: { permissionMode: 'supervised' } as AppModel,
          slot: null,
          request,
          setRequest: vi.fn(),
        }),
      );
      const visible = html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, '');
      expect(visible).toContain(t('allowAcceptDelivery'));
      expect(visible).toContain('Release notes');
      expect(visible).toContain(t('changeDeliveryVersion', { version: 7 }));
      expect(visible).toContain(t('changeDifferentPlan', { previous: '3', current: '4' }));
      expect(visible).toContain(t('changeComplete'));
      expect(visible).not.toMatch(/Chat name|delivery\.accept|expectedVersion/);
      expect(visible).not.toContain(resultId);
      expect(html).toContain(resultId);
      expect(html).not.toMatch(/<details\b[^>]*\bopen\b/);
    } finally {
      initializeLocale(previous);
    }
  },
);

it('reads only the mentioned task summary during the current live turn', async () => {
  const { send, run, prompt, runtime, context, call, item, summary } = fixture();
  const response = await send(workDraftLink('Draft', item, { kind: 'continue' }));
  await expect(runtime.invoke(summary, context)).resolves.toBe('ok');
  await expect(runtime.invoke({ ...call, id: item }, context)).resolves.toBe('ok');
  expect(prompt).not.toHaveBeenCalled();
  for (const other of [{ sceneId: 'other' }, { endpoint: 'other' }, { taskId: 'sub_test' }]) {
    await expect(runtime.invoke(summary, { ...context, ...other })).rejects.toThrow(
      'approval_denied',
    );
  }
  await response.body?.cancel();
  await expect(runtime.invoke(summary, context)).rejects.toThrow('approval_denied');
  const retry = await send('Retry', workDraftLink('Draft', item));
  await expect(runtime.invoke(summary, context)).rejects.toThrow('approval_denied');
  await retry.body?.cancel();
  expect(run).toHaveBeenCalledTimes(2);
});

it('keeps other tasks, expanded sections and task details subject to approval and strict validation', async () => {
  const { send, run, prompt, runtime, context, call, item, summary, enableFull } = fixture();
  const other = 'work_' + randomUUID();
  const link = workDraftLink('Other', other);
  const response = await send(workDraftLink('Review', item) + ' `' + link + '` ' + other, link);
  const unrelated = { ...call, id: other };
  await expect(runtime.invoke(unrelated, context)).rejects.toThrow('approval_denied');
  expect(prompt.mock.calls[0][0].message).toBe(t('allowReadTaskSummary'));
  expect(prompt.mock.calls[0][0].workItemId).toBe(other);
  expect(JSON.parse(prompt.mock.calls[0][0].detail).input).toEqual({ item_id: other });
  for (const section of ['children', 'subtasks', 'requirements']) {
    const input = { item_id: item, section };
    await expect(runtime.invoke({ ...call, input }, context)).rejects.toThrow('approval_denied');
    expect(prompt.mock.calls.at(-1)?.[0].message).toBe(
      t(section === 'requirements' ? 'allowReadRequirements' : 'allowReadSubtasks'),
    );
  }
  await expect(runtime.invoke({ ...summary, operation: 'task.detail' }, context)).rejects.toThrow(
    'approval_denied',
  );
  await expect(
    runtime.invoke({ ...call, input: { item_id: item, requested: true } }, context),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(prompt).toHaveBeenCalledTimes(5);
  prompt.mockClear();
  enableFull();
  await expect(runtime.invoke(unrelated, context)).resolves.toBe('ok');
  expect(prompt).not.toHaveBeenCalled();
  await response.body?.cancel();
});

it.each(['zh', 'en'] as const)(
  'shows the task name and keeps raw parameters in closed details (%s)',
  async (language) => {
    const previous = locale;
    try {
      initializeLocale(language);
      const { prompt, runtime, context, summary } = fixture();
      await expect(runtime.invoke(summary, context)).rejects.toThrow('approval_denied');
      const request = {
        ...prompt.mock.calls[0][0],
        id: randomUUID(),
        requestedAt: Date.now(),
        taskTitle: 'Release notes',
      };
      const html = renderToStaticMarkup(
        createElement(ToolApprovalDialog, {
          app: { permissionMode: 'supervised' } as AppModel,
          slot: null,
          request,
          setRequest: vi.fn(),
        }),
      );
      const visible = html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, '');
      expect(visible).toContain(language === 'zh' ? '摘要和进度' : 'summary and progress');
      expect(visible).toContain('Release notes');
      expect(visible).not.toContain('task.get');
      expect(visible).not.toContain(summary.input.item_id);
      expect(html).toContain(summary.input.item_id);
      expect(html).not.toMatch(/<details\b[^>]*\bopen\b/);
      expect(visible).toContain('data-approval-action="settings"');
      expect(visible).toContain('data-approval-action="deny"');
      expect(visible).toContain('data-approval-action="allow"');
    } finally {
      initializeLocale(previous);
    }
  },
);
