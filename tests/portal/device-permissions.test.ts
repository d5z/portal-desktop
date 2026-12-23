import type { ApprovalPrompt } from '../../desktop/main/chat/tool-approval';
import { it, expect, vi } from 'vitest';
import { appScope } from '../../desktop/main/portal/native-task';
import { deviceActions } from '../../desktop/main/portal/device-action';
import { websiteOrigin, type DevicePermissions } from '../../desktop/shared/devices';

const origin = 'https://docs.example:8443';
function fixture(
  native?: Partial<
    Pick<
      Parameters<typeof deviceActions>[0],
      'windows' | 'contactEmail' | 'confirm' | 'notes' | 'mail' | 'pickPhoto' | 'saveAppGrant'
    >
  >,
) {
  const identity = {};
  const policy: DevicePermissions = { scope: 'current', revision: 3, enabled: [], sites: {} };
  const confirm = vi.fn(async ({ native }: ApprovalPrompt) => {
    if (native) await native.step({ kind: 'list' }, vi.fn());
    return true;
  });
  const submission = vi.fn(() => identity as object | undefined);
  const draft = vi.fn(async () => {});
  const pick = vi.fn(async (): Promise<string | undefined> => 'selected');
  const systemCopy = vi.fn(async () => ({
    name: 'example.txt',
    mime: 'text/plain',
    bytes: new Uint8Array([1]),
  }));
  const run = deviceActions({
    appName: 'Test client',
    draft,
    pick,
    systemCopy,
    saveAppGrant: vi.fn(),
    permissions: async () => structuredClone(policy),
    confirm,
    submission,
    ...native,
  });
  const call = (tool: string, args: unknown, manual = false) =>
    run(
      {
        verb: 'device-action',
        args: JSON.stringify({
          id: 'send',
          manual,
          extensions: ['txt'],
          summary: 'request',
          revision: policy.revision,
          tool,
          arguments: args,
        }),
        endpoint: 'test',
        sceneId: 'scene',
      },
      new AbortController().signal,
    );
  return {
    policy,
    draft,
    pick,
    systemCopy,
    confirm,
    submission,
    call,
  };
}

it('reuses only a matching file rule and always requires a new picker selection', async () => {
  const confirm = vi.fn(async () => false);
  const f = fixture({ confirm, saveAppGrant: vi.fn() });
  f.policy.enabled.push('photos', 'calendar', 'screenCapture');
  const scope = appScope('photos', 'copy');
  const pick = (source: string, manual = false) => f.call('portal_system_file', { source }, manual);
  f.policy.appGrants = [{ ...scope, rule: 'allow' }];
  expect(await pick('photos')).toBe('draft');
  expect(confirm).not.toHaveBeenCalled();
  await expect(pick('photos', true)).resolves.toBe('skipped');
  await expect(pick('calendar')).resolves.toBe('skipped');
  await expect(
    f.call('portal_system_file', { source: 'screenCapture', permissionOnly: true }),
  ).rejects.toThrow();
  expect(confirm).toHaveBeenCalledTimes(2);
  f.policy.appGrants = [{ ...scope, rule: 'deny' }];
  f.submission.mockReturnValue({});
  await expect(pick('photos')).resolves.toBe('skipped');
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(f.pick).toHaveBeenCalledOnce();
  expect(f.draft).toHaveBeenCalledOnce();
});

it('keeps an explicitly confirmed rule but never inserts a cancelled selection', async () => {
  const f = fixture({
    saveAppGrant: async (policy) => {
      f.policy.revision++;
      return { ...policy, revision: f.policy.revision };
    },
    confirm: async ({ native }) => {
      if (!native) throw Error();
      const review = await native.step({ kind: 'review' }, vi.fn());
      if (review.state !== 'review') throw Error();
      await native.step({ kind: 'confirm', token: review.token }, vi.fn());
      return true;
    },
  });
  f.policy.enabled.push('notes');
  f.pick.mockResolvedValueOnce(undefined);
  expect(await f.call('portal_system_file', { source: 'notes' })).toBe('skipped-saved');
  expect(f.draft).not.toHaveBeenCalled();
  expect(f.systemCopy).not.toHaveBeenCalled();
});

it.each(['clickEditor', 'typeText', 'pageDown'] as const)(
  'rechecks empty and ambiguous windows without authorizing %s',
  async (action) => {
    const run = vi.fn(async () => 'clicked' as const);
    const lists = [[], ['Duplicate', 'Duplicate'], ['Editor']];
    const list = vi.fn(async () => ({ labels: lists.shift()!, run }));
    const f = fixture({
      windows: { list, control: () => () => {} },
      confirm: async ({ native }) => {
        if (!native) throw Error();
        const finish = vi.fn();
        const scan = () => native.step({ kind: 'list' }, finish);
        expect(await scan()).toEqual({ state: 'noWindows' });
        await expect(native.step({ kind: 'apply', key: 'old' }, finish)).rejects.toThrow();
        expect(await scan()).toEqual({ state: 'noWindows' });
        const ready = await scan();
        if (ready.state !== 'ready') throw Error();
        expect(ready.targets.map((target) => target.label)).toEqual(['Editor']);
        expect(finish).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
        const apply = () => native.step({ kind: 'apply', key: ready.targets[0].key }, finish);
        expect(await apply()).toEqual({ state: 'done' });
        await expect(apply()).rejects.toThrow();
        expect(run).toHaveBeenCalledOnce();
        return true;
      },
    });
    f.policy.enabled.push('inputControl');
    const params =
      action === 'clickEditor'
        ? { xPercent: 50, yPercent: 20 }
        : action === 'typeText'
          ? { text: 'sample' }
          : {};
    await f.call('portal_desktop_action', { action, ...params });
    expect(list).toHaveBeenCalledTimes(3);
  },
);

it('checks revocation before redetecting a document', async () => {
  const list = vi.fn(async () => ({ labels: [], run: vi.fn() }));
  const f = fixture({
    windows: { list, control: () => () => {} },
    confirm: async ({ native }) => {
      if (!native) throw Error();
      const scan = () => native.step({ kind: 'list' }, vi.fn());
      expect(await scan()).toEqual({ state: 'noWindows' });
      f.policy.enabled = [];
      f.policy.revision++;
      expect(await scan()).toEqual({ state: 'unavailable' });
      return false;
    },
  });
  f.policy.enabled.push('inputControl');
  expect(await f.call('portal_desktop_action', { action: 'pageUp' })).toBe('skipped');
  expect(list).toHaveBeenCalledOnce();
});

it('binds editor parameters to approval and never repeats an uncertain insertion', async () => {
  const run = vi.fn(async () => 'unverified' as const);
  const list = vi.fn(async () => ({ labels: ['Doc'], run }));
  const f = fixture({
    windows: { list, control: () => () => {} },
    confirm: async ({ native }) => {
      if (!native) throw Error();
      const choices = await native.step({ kind: 'list' }, vi.fn());
      if (choices.state !== 'ready') throw Error();
      await native.step({ kind: 'apply', key: choices.targets[0].key }, vi.fn());
      return true;
    },
  });
  const send = (args: unknown) => f.call('portal_desktop_action', args);
  const input = { action: 'typeText', text: ' 新文字 +^%' };
  await expect(send(input)).rejects.toThrow();
  f.policy.enabled.push('inputControl');
  for (const args of [
    { ...input, handle: 1 },
    ...['', '\t', 'a\nb', 'a\u202eb', 'a\0b'].map((text) => ({ ...input, text })),
    ...[100, -1, 0.5, '42'].map((xPercent) => ({ action: 'clickEditor', xPercent, yPercent: 5 })),
    { action: 'clickEditor', xPercent: 5, yPercent: 5, button: 'right' },
  ])
    await expect(send(args)).rejects.toThrow();
  expect(list).not.toHaveBeenCalled();
  expect(await send(input)).toBe('unverified');
  expect(run).toHaveBeenCalledWith(0, { ...input, appName: 'Test client' });
  expect(await send(input)).toBe('skipped');
  expect(run).toHaveBeenCalledOnce();
  expect(f.draft).not.toHaveBeenCalled();
});

it('keeps a picked contact in the local draft and rejects caller-specified addresses', async () => {
  const contactEmail = vi.fn(async () => 'user@example.test');
  const f = fixture({
    contactEmail,
    confirm: async ({ native }) => {
      if (!native) throw Error();
      return (await native.step({ kind: 'list' }, vi.fn())).state === 'done';
    },
  });
  const pick = { action: 'contactEmail' };
  const send = (args: unknown) => f.call('portal_desktop_action', args);
  f.policy.enabled.push('mail');
  await expect(send(pick)).rejects.toThrow();
  f.policy.enabled.push('contacts');
  await expect(send({ ...pick, address: 'other@example.test' })).rejects.toThrow();
  expect(contactEmail).not.toHaveBeenCalled();
  expect(await send(pick)).toBe('draft');
  expect(f.draft).toHaveBeenCalledWith(
    'test',
    'scene',
    { text: 'user@example.test' },
    expect.any(AbortSignal),
  );
});

it('requires a single enabled source and never prompts twice after skipping it', async () => {
  const f = fixture();
  const record = (source: string) => f.call('portal_record', { source });
  await expect(record('microphone')).rejects.toThrow();
  f.policy.enabled.push('camera', 'microphone');
  await expect(record('clipboard')).rejects.toThrow();
  await expect(f.call('portal_record', { source: 'camera', audio: true })).rejects.toThrow();
  expect(f.confirm).not.toHaveBeenCalled();
  f.confirm.mockResolvedValueOnce(false);
  expect(await record('microphone')).toBe('skipped');
  expect(await record('microphone')).toBe('skipped');
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(await record('camera')).toBe('skipped');
  expect(f.confirm).toHaveBeenCalledTimes(2);
  expect(f.draft).not.toHaveBeenCalled();
});

it('rejects the retired browser tool even for an allowed site', async () => {
  const f = fixture();
  f.policy.sites[origin] = 'allow';
  await expect(f.call('portal_browser_selection', { origin })).rejects.toThrow();
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.draft).not.toHaveBeenCalled();
});

it('accepts exact origins without silently widening page scope', () => {
  expect(websiteOrigin(' HTTPS://Docs.Example:443/ ')).toBe('https://docs.example');
  expect(websiteOrigin('http://[::1]:8090')).toBe('http://[::1]:8090');
  expect(websiteOrigin('https://例子.测试')).toBe(new URL('https://例子.测试').origin);
  for (const value of [
    'file:///home',
    'http://',
    'https://a.test/link',
    'https://a.test/..',
    'https://a.test/%2e',
    'https://a.test/?',
    'https://a.test#',
    'https://a.test:',
    'https://login@a.test',
    'https://a.test:99999',
    'https://a.test\\page',
  ])
    expect(websiteOrigin(value)).toBeUndefined();
});
it.each([{ action: 'copy', text: 'specified' }, { action: 'paste' }])(
  'rejects retired clipboard $action requests without asking or creating a draft',
  async (args) => {
    const f = fixture();
    // Simulate a stale client with the old switch still on.
    Object.assign(f.policy, { enabled: ['clipboard'] });
    await expect(f.call('portal_clipboard', args)).rejects.toThrow();
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.draft).not.toHaveBeenCalled();
  },
);
it('requires a user pick, discards stale selections and returns only a draft status', async () => {
  const f = fixture();
  const attach = () => f.call('portal_system_file', { source: 'notes' });
  await expect(attach()).rejects.toThrow();
  f.policy.enabled = ['notes'];
  await expect(f.call('portal_system_file', { source: 'notes', path: 'other' })).rejects.toThrow();
  f.confirm.mockResolvedValueOnce(false);
  await expect(attach()).resolves.toBe('skipped');
  await expect(attach()).resolves.toBe('skipped');
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.pick).not.toHaveBeenCalled();
  f.submission.mockReturnValue({});
  f.pick.mockResolvedValueOnce(undefined);
  await expect(attach()).resolves.toBe('skipped');
  f.submission.mockReturnValue({});
  f.pick.mockImplementationOnce(async () => {
    f.policy.revision++;
    return 'stale';
  });
  await expect(attach()).rejects.toThrow();
  expect(f.systemCopy).not.toHaveBeenCalled();
  expect(f.draft).not.toHaveBeenCalled();
  await expect(attach()).resolves.toBe('draft');
  expect(f.draft).toHaveBeenCalledOnce();
});

it('invalidates pending file picks if a setting or active submission changes', async () => {
  const f = fixture();
  f.policy.enabled = ['screenCapture'];
  const attach = () => f.call('portal_system_file', { source: 'screenCapture' });
  f.confirm.mockImplementationOnce(async () => {
    f.policy.revision += 2;
    return true;
  });
  await expect(attach()).rejects.toThrow();
  f.confirm.mockImplementationOnce(async () => {
    f.submission.mockReturnValue(undefined);
    return true;
  });
  await expect(attach()).rejects.toThrow();
  expect(f.pick).not.toHaveBeenCalled();
  expect(f.draft).not.toHaveBeenCalled();
});
it('does not report a failed file read as success or deliver to a different chat', async () => {
  const f = fixture();
  f.policy.enabled = ['screenCapture'];
  const attach = () => f.call('portal_system_file', { source: 'screenCapture' });
  f.systemCopy.mockRejectedValueOnce(new Error('busy'));
  await expect(attach()).rejects.toThrow();
  f.systemCopy.mockImplementationOnce(async () => {
    f.submission.mockReturnValue({});
    return { name: 'capture.png', mime: 'image/png', bytes: new Uint8Array([1]) };
  });
  await expect(attach()).rejects.toThrow();
  f.submission.mockReturnValue(undefined);
  await expect(attach()).rejects.toThrow();
  expect(f.systemCopy).toHaveBeenCalledTimes(2);
  expect(f.draft).not.toHaveBeenCalled();
});

it('requires distinct app switches, disallows model-selected items, and returns no content', async () => {
  const selected = vi.fn(async () => ({ id: 'private', label: 'Reviewed target' }));
  const adapter = {
    access: async () => 'granted' as const,
    settings: async () => {},
    selected,
    read: vi.fn(async () => 'local text'),
  };
  const photo = { name: 'photo.jpg', mime: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) };
  const pickPhoto = vi.fn(async () => photo);
  const f = fixture({
    mail: adapter,
    notes: adapter,
    pickPhoto,
    confirm: async ({ native }) => {
      if (!native) throw Error();
      const result = await native.step({ kind: 'list' }, vi.fn());
      if (result.state === 'ready')
        await native.step({ kind: 'apply', key: result.targets[0].key }, vi.fn());
      return true;
    },
  });
  const desktop = (args: object) => f.call('portal_desktop_action', args);
  for (const [source, action] of [
    ['mail', 'selectedMail'],
    ['notes', 'selectedNote'],
    ['photos', 'pickPhoto'],
  ] as const) {
    await expect(desktop({ action })).rejects.toThrow();
    f.policy.enabled.push(source);
    await expect(desktop({ action, id: 'private' })).rejects.toThrow();
    await expect(desktop({ action, send: true })).rejects.toThrow();
    expect(await desktop({ action })).toBe('draft');
    expect(f.draft).toHaveBeenLastCalledWith(
      'test',
      'scene',
      source === 'photos' ? photo : { text: 'local text' },
      expect.any(AbortSignal),
    );
  }
  expect(selected).toHaveBeenCalledTimes(2);
  expect(pickPhoto).toHaveBeenCalledOnce();
  expect(f.pick).not.toHaveBeenCalled();
});
