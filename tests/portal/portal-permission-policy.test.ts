import { expect, it, vi } from 'vitest';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { portalArguments, portalConfig } from '../../desktop/main/portal/config';
import type { Settings } from '../../desktop/shared/types';

import {permissionMode} from '../../desktop/shared/security';
it('defaults legacy automatic review to supervised access', () => {
  expect(permissionMode('full-access')).toBe('full-access');
  for (const value of [undefined, 'auto-review', 'read-only', 'supervised']) {
    expect(permissionMode(value)).toBe('supervised');
  }
});
it('never imports global authority from an older profile', () => {
  for (const permissionMode of ['full-access', 'auto-review', 'read-only', 'supervised']) {
    const settings = {
      permissionMode,
      portalName: 'fixture',
      workspace: '/workspace',
    } as unknown as Settings;
    expect(portalArguments('config', settings).slice(-2)).toEqual([
      '--permission-mode',
      'supervised',
    ]);
    expect(portalConfig(settings)).toContain('permission_mode = "supervised"');
    expect(portalConfig(settings)).toContain('screenshot = false');
  }
});

it('asks again for unbound documentation reads rather than automatically approving or remembering', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(prompt);
  const request = {
    endpoint: 'https://fixture.test/being',
    verb: 'security-approve',
    sceneId: 'scene-a',
    args: JSON.stringify({
      tool: 'portal_web_fetch',
      isolation: 'public-web-read',
      workspace: 'D:\\work',
      arguments: { url: 'https://docs.python.org/' },
    }),
  };
  for (let i = 0; i < 2; i++) {
    expect(await approval.request(request, new AbortController().signal)).toBe('allow-once');
  }
  expect(prompt).toHaveBeenCalledTimes(2);
});

it('offers both lifetimes only for an exact website tied to a task or message', async () => {
  const prompt = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce('always')
    .mockResolvedValue(false);
  const approval = new ToolApproval(prompt);
  const ask = (origin: string, source: object) =>
    approval.request(
      {
        endpoint: 'fixture',
        verb: 'security-approve',
        sceneId: 'scene',
        args: JSON.stringify({
          tool: 'portal_web_fetch',
          isolation: 'public-site-read',
          workspace: '/work',
          arguments: { origin },
          ...source,
        }),
      },
      new AbortController().signal,
    );
  const site = 'https://docs.example:8443';
  const chat = { chatSource: { summary: 'read docs', manual: false } };
  expect(await ask(site, chat)).toBe('allow-task');
  expect(await ask(site, { managedTask: 'task' })).toBe('allow-always');
  expect(await ask(site, chat)).toBe('deny');
  for (const [input] of prompt.mock.calls)
    expect(input).toMatchObject({ scope: 'website', detail: site, focusDialog: true });
  await expect(ask(site, {})).rejects.toThrow();
  await expect(ask(site + '/path', chat)).rejects.toThrow();
  expect(prompt).toHaveBeenCalledTimes(3);
});

it('identifies the specific Work action without making one-shot consent reusable', async () => {
  const prompt = vi.fn().mockResolvedValue(true);
  const approval = new ToolApproval(prompt);
  for (const operation of ['goal.list', 'project.add', 'task.delete']) {
    const request = {
      endpoint: 'fixture',
      verb: 'security-approve',
      args: JSON.stringify({
        tool: 'portal_work',
        isolation: 'host-tool',
        workspace: '/work',
        chatSource: { manual: true, summary: 'continue' },
        workOperation: operation,
        arguments: { operation, input: { title: 'visible payload' } },
      }),
    };
    expect(await approval.request(request, new AbortController().signal)).toBe('allow-once');
    expect(prompt.mock.lastCall?.[0].message).toContain(operation);
    expect(prompt.mock.lastCall?.[0].detail).toContain('visible payload');
    expect(prompt.mock.lastCall?.[0].remember).toBeUndefined();
  }
  expect(prompt).toHaveBeenCalledTimes(3);
});

it('displays the precise per-task read bounds and reserves the task answer for trusted reads', async () => {
  const prompt = vi.fn().mockResolvedValue(true);
  const approval = new ToolApproval(prompt);
  const request = {
    endpoint: 'https://fixture.test/being',
    verb: 'security-approve',
    sceneId: 'scene-a',
  };
  const read = {
    tool: 'portal_web_fetch',
    isolation: 'public-web-read',
    workspace: '/workspace',
    taskRead: true,
    chatSource: { summary: 'check a public page', manual: false },
    arguments: { url: 'https://docs.example/guide?q=a', max_chars: 1024 },
  };
  const ask = (patch: object) =>
    approval.request(
      { ...request, args: JSON.stringify({ ...read, ...patch }) },
      new AbortController().signal,
    );
  expect(await ask({})).toBe('allow-task');
  expect(prompt.mock.lastCall?.[0]).toMatchObject({
    scope: 'task',
    detail: expect.stringMatching(/guide\?q=a[\s\S]*1024/),
    focusDialog: true,
  });
  for (const operation of ['task.get', 'goal.get']) {
    expect(
      await ask({
        tool: 'portal_work',
        isolation: 'host-tool',
        arguments: { operation, id: 'record-2' },
      }),
    ).toBe('allow-task');
    expect(prompt.mock.lastCall?.[0].detail).toContain('record-2');
  }
  for (const patch of [
    { chatSource: null },
    { chatSource: { summary: 'candidate', manual: true } },
    { tool: 'portal_exec' },
    { tool: 'portal_camera' },
    { arguments: { ...read.arguments, max_chars: 0 } },
    { arguments: { ...read.arguments, headers: {} } },
    {
      tool: 'portal_work',
      isolation: 'host-tool',
      arguments: { operation: 'task.create', id: 'record-2' },
    },
    { rememberPath: '/private' },
    { managedTask: 'another' },
    { requestId: 'file' },
  ])
    await expect(ask(patch)).rejects.toThrow();
  expect(prompt).toHaveBeenCalledTimes(3);
  expect(await ask({ taskRead: false })).toBe('allow-once');
  prompt.mockResolvedValueOnce(false);
  expect(await ask({})).toBe('deny');
});
