import { expect, it, vi } from 'vitest';
import {
  NativeTask,
  type CalendarAccess,
  type WindowAccess,
} from '../../desktop/main/portal/native-task';
import type { AppGrant, DesktopAction, NativeResult } from '../../desktop/shared/devices';

function key(reply: NativeResult) {
  if (reply.state !== 'ready') throw Error(reply.state);
  return reply.targets[0].key;
}
const ok = async () => {};
const view = (action: Exclude<DesktopAction, 'clickEditor' | 'typeText'>) => ({
  action,
  appName: 'Example',
});
function calendarFixture() {
  const calendar = {
    access: vi.fn<CalendarAccess['access']>().mockResolvedValue('granted'),
    settings: vi.fn(ok),
    calendars: vi.fn(async () => ({
      zone: 'Asia/Seoul',
      items: [{ id: 'secret', label: 'Team · Events' }],
    })),
    read: vi.fn(async () => 'Meeting'),
  };
  const recheck = vi.fn(ok);
  const task = new NativeTask(view('calendarDay'), 'active', recheck, { calendar });
  const finish = vi.fn();
  return { calendar, task, finish, recheck };
}

it('reviews a fixed day without reading and commits only the confirmed scope, once', async () => {
  const { calendar, finish } = calendarFixture();
  const save = vi.fn(ok).mockRejectedValueOnce(Error());
  const task = new NativeTask(view('calendarDay'), 'active', ok, { calendar }, { saved: [], save });
  const target = key(await task.step({ kind: 'list' }, finish));
  const request = { kind: 'review' as const, key: target, date: '2028-02-29' };
  const first = await task.step(request, finish);
  if (first.state !== 'review') throw Error();
  expect(first.scope).toMatchObject({
    source: 'calendar',
    operation: 'read',
    day: request.date,
    zone: 'Asia/Seoul',
    label: 'Team · Events',
  });
  expect(JSON.stringify(first)).not.toContain('secret');
  await task.step({ kind: 'back', token: first.token }, finish);
  const review = await task.step(request, finish);
  if (review.state !== 'review') throw Error();
  await expect(task.step({ kind: 'confirm', token: first.token }, finish)).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
  const confirm = { kind: 'confirm' as const, token: review.token };
  expect(await task.step(confirm, finish)).toEqual({ ...review, failed: true });
  expect(calendar.read).not.toHaveBeenCalled();
  const pending = task.step(confirm, finish);
  await expect(task.step(confirm, finish)).rejects.toThrow();
  expect(await pending).toEqual({ state: 'done' });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(review.scope, 'allow', expect.any(AbortSignal));
  expect(calendar.read).toHaveBeenCalledExactlyOnceWith(
    'secret',
    'Team · Events',
    request.date,
    'Asia/Seoul',
  );
  expect(finish).toHaveBeenCalledExactlyOnceWith(true);
});

it('does not widen a stored day across accounts, time zones or dates and enforces denial at execution', async () => {
  const { calendar, finish } = calendarFixture();
  const save = vi.fn(ok);
  const create = (saved: AppGrant[]) =>
    new NativeTask(view('calendarDay'), 'active', ok, { calendar }, { saved, save });
  const initial = create([]);
  const date = '2029-05-17';
  const review = await initial.step(
    { kind: 'review', key: key(await initial.step({ kind: 'list' }, finish)), date },
    finish,
  );
  if (review.state !== 'review') throw Error();
  for (const [id, zone, matched] of [
    ['another', 'Asia/Seoul', false],
    ['secret', 'Europe/Paris', false],
    ['secret', 'Asia/Seoul', true],
  ] as const) {
    calendar.calendars.mockResolvedValueOnce({ zone, items: [{ id, label: 'Team · Events' }] });
    const task = create([{ ...review.scope, rule: 'deny' }]);
    const list = await task.step({ kind: 'list' }, finish);
    if (list.state !== 'ready') throw Error();
    expect(list.targets[0].rules).toEqual(matched ? [{ day: date, rule: 'deny' }] : undefined);
    if (matched)
      expect(await task.step({ kind: 'apply', key: key(list), date }, finish)).toEqual({
        state: 'blocked',
      });
  }
  expect(calendar.read).not.toHaveBeenCalled();
  const task = create([{ ...review.scope, rule: 'allow' }]);
  const list = await task.step({ kind: 'list' }, finish);
  expect(list).toMatchObject({ targets: [{ rules: [{ day: date, rule: 'allow' }] }] });
  expect(
    await task.step({ kind: 'review', key: key(list), date: '2029-05-18' }, finish),
  ).toMatchObject({ state: 'review' });
  expect(save).not.toHaveBeenCalled();
});

it('configures picker access without opening the system picker or reading data', async () => {
  const contactEmail = vi.fn(async () => 'example@example.invalid');
  const save = vi.fn(ok);
  const task = new NativeTask(
    { ...view('contactEmail'), permissionOnly: true },
    'active',
    ok,
    { contactEmail },
    { saved: [], save },
  );
  const finish = vi.fn();
  await expect(task.step({ kind: 'list' }, finish)).rejects.toThrow();
  expect(await task.step({ kind: 'configure', rule: 'deny' }, finish)).toEqual({ state: 'done' });
  expect(task.outcome).toBe('configured');
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ source: 'contacts', operation: 'picker' }),
    'deny',
    expect.any(AbortSignal),
  );
  expect(contactEmail).not.toHaveBeenCalled();
});

it('waits for calendar permission and rechecks without repeating the system prompt', async () => {
  const { calendar, task, finish } = calendarFixture();
  calendar.access.mockResolvedValueOnce('denied').mockResolvedValueOnce('unknown');
  const list = () => task.step({ kind: 'list' }, finish);
  await expect(task.step({ kind: 'check' }, finish)).rejects.toThrow();
  expect(await list()).toEqual({ state: 'denied' });
  expect(calendar.calendars).not.toHaveBeenCalled();
  expect(await task.step({ kind: 'settings' }, finish)).toEqual({ state: 'waiting' });
  expect(calendar.access).toHaveBeenCalledOnce();
  expect(await task.step({ kind: 'check' }, finish)).toEqual({ state: 'unknown' });
  const choices = await task.step({ kind: 'check' }, finish);
  expect(JSON.stringify(choices)).not.toContain('secret');
  expect(calendar.read).not.toHaveBeenCalled();
  const step = { kind: 'apply' as const, key: key(choices), date: '2028-02-29' };
  await expect(task.step({ ...step, key: 'secret' }, finish)).rejects.toThrow();
  const reading = task.step(step, finish);
  await expect(task.step(step, finish)).rejects.toThrow();
  expect(await reading).toEqual({ state: 'done' });
  expect(calendar.read).toHaveBeenCalledWith('secret', 'Team · Events', '2028-02-29', 'Asia/Seoul');
  expect(calendar.access.mock.calls).toEqual([[true], [false], [false], [false]]);
  expect(task.outcome).toEqual({ text: 'Meeting' });
  expect(finish).toHaveBeenCalledOnce();
});

it('does not read after invalid dates, task revocation or loss of read access', async () => {
  for (const reason of ['date', 'lost', 'denied']) {
    const { calendar, task, finish, recheck } = calendarFixture();
    const target = key(await task.step({ kind: 'list' }, finish));
    if (reason === 'lost') recheck.mockRejectedValueOnce(Error());
    if (reason === 'denied') calendar.access.mockResolvedValueOnce('denied');
    await task.step(
      { kind: 'apply', key: target, date: reason === 'date' ? '2027-02-29' : '2027-02-28' },
      finish,
    );
    expect(calendar.read).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  }
});

it.each(['captureWindow', 'captureDesktop', 'captureRegion'] as const)(
  'binds %s to the original target and never retries with a different scope',
  async (action) => {
    const run = vi.fn().mockRejectedValue(Error('window changed'));
    const windows = { list: vi.fn(async () => ({ labels: ['A'], run })), control: vi.fn() };
    const task = new NativeTask(view(action), 'active', ok, { windows });
    const finish = vi.fn();
    const choices = await task.step({ kind: 'list' }, finish);
    expect(windows.list).toHaveBeenCalledWith(action, expect.any(AbortSignal));
    expect(run).not.toHaveBeenCalled();
    await expect(task.step({ kind: 'apply', key: '0' }, finish)).rejects.toThrow();
    expect(await task.step({ kind: 'apply', key: key(choices) }, finish)).toEqual({
      state: 'unavailable',
    });
    expect(run).toHaveBeenCalledOnce();
    expect(windows.list).toHaveBeenCalledOnce();
    expect(windows.control).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  },
);

it('waits only after activation fails and does not repeat an unverified action', async () => {
  const wait = vi.fn(async () => 'unverified' as const);
  const run = vi.fn(async () => wait);
  const windows = { list: async () => ({ labels: ['A'], run }), control: () => () => {} };
  const task = new NativeTask(
    { action: 'clickEditor', appName: 'Example', xPercent: 40, yPercent: 70 },
    'active',
    ok,
    { windows },
  );
  const finish = vi.fn();
  const target = key(await task.step({ kind: 'list' }, finish));
  const focus = { kind: 'waitForFocus' } as const;
  const apply = { kind: 'apply', key: target } as const;
  await expect(task.step(focus, finish)).rejects.toThrow();
  expect(await task.step(apply, finish)).toEqual({ state: 'manual' });
  expect(finish).not.toHaveBeenCalled();
  await expect(task.step(apply, finish)).rejects.toThrow();
  expect(await task.step(focus, finish)).toEqual({ state: 'done' });
  expect(task.outcome).toBe('unverified');
  await expect(task.step(focus, finish)).rejects.toThrow();
  expect(wait).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledExactlyOnceWith(true);
});

it('releases the tray on pause and discards an old window choice', async () => {
  const clear = vi.fn();
  const control = vi.fn(() => clear);
  const windows: WindowAccess = {
    control,
    list: async (_, signal) => ({
      labels: ['A'],
      run: () =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error()))),
    }),
  };
  const finish = vi.fn();
  const task = new NativeTask(view('pageUp'), 'active', ok, { windows });
  const target = key(await task.step({ kind: 'list' }, finish));
  const moving = task.step({ kind: 'apply', key: target }, finish);
  await vi.waitFor(() => expect(control).toHaveBeenCalledOnce());
  await task.step({ kind: 'pause' }, finish);
  expect(await moving).toEqual({ state: 'paused' });
  expect(clear).toHaveBeenCalledOnce();
  expect(key(await task.step({ kind: 'list' }, finish))).not.toBe(target);
  await expect(task.step({ kind: 'apply', key: target }, finish)).rejects.toThrow();
  expect(finish).not.toHaveBeenCalled();
  task.stop();
});

it('refuses ambiguous targets instead of picking the first name', async () => {
  const { task, calendar, finish } = calendarFixture();
  calendar.calendars.mockResolvedValueOnce({
    zone: 'UTC',
    items: [
      { id: 'a', label: 'Account · Work' },
      { id: 'b', label: 'Account · Work' },
    ],
  });
  expect(await task.step({ kind: 'list' }, finish)).toEqual({ state: 'unavailable' });
  expect(calendar.read).not.toHaveBeenCalled();
});

it.each(['captureDesktop', 'captureRegion'] as const)(
  'returns one local draft only after %s approval with the original scope',
  async (action) => {
    const image = { name: 'test.png', mime: 'image/png', bytes: new Uint8Array([1, 2]) };
    const run = vi.fn(async () => image);
    const windows = { list: vi.fn(async () => ({ labels: [''], run })), control: vi.fn() };
    const task = new NativeTask(view(action), 'active', ok, { windows });
    const finish = vi.fn();
    const choices = await task.step({ kind: 'list' }, finish);
    expect(task.outcome).toBeUndefined();
    expect(await task.step({ kind: 'apply', key: key(choices) }, finish)).toEqual({
      state: 'done',
    });
    expect(task.outcome).toEqual(image);
    expect(run).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith(true);
    expect(windows.control).not.toHaveBeenCalled();
  },
);

it.each(['cancel', 'revoke'])('discards a region on %s without another capture', async (reason) => {
  const finish = vi.fn();
  const signalCheck = vi.fn();
  const windows: WindowAccess = {
    list: async (_, signal) => ({
      labels: [''],
      run: async () => {
        signalCheck(signal.aborted);
        if (reason === 'cancel') return 'cancelled';
        task.stop();
        return { name: 'region.png', mime: 'image/png', bytes: new Uint8Array([1]) };
      },
    }),
    control: vi.fn(),
  };
  const task = new NativeTask(view('captureRegion'), 'active', ok, { windows });
  const target = key(await task.step({ kind: 'list' }, finish));
  const apply = { kind: 'apply' as const, key: target };
  await task.step(apply, finish);
  expect(signalCheck).toHaveBeenCalledExactlyOnceWith(false);
  expect(task.outcome).toBeUndefined();
  if (reason === 'cancel') expect(finish).toHaveBeenCalledExactlyOnceWith(false);
  else expect(finish).not.toHaveBeenCalled();
  await expect(task.step(apply, finish)).rejects.toThrow();
});

it('requires a fresh choice after user takeover and never claims an action succeeded', async () => {
  const windows: WindowAccess = {
    list: async () => ({ labels: ['Report'], run: async () => 'paused' }),
    control: () => () => {},
  };
  const task = new NativeTask(view('scrollDown'), 'active', ok, { windows });
  const finish = vi.fn();
  const before = key(await task.step({ kind: 'list' }, finish));
  expect(await task.step({ kind: 'apply', key: before }, finish)).toEqual({ state: 'paused' });
  expect(task.outcome).toBeUndefined();
  expect(finish).not.toHaveBeenCalled();
  await expect(task.step({ kind: 'apply', key: before }, finish)).rejects.toThrow();
});

it('reads only the approved reminder list, day and time zone independent of calendar access', async () => {
  const { calendar: reminders, finish } = calendarFixture();
  const { calendar } = calendarFixture();
  reminders.calendars.mockResolvedValueOnce({
    zone: 'Europe/Paris',
    items: [{ id: 'work', label: 'Office · Projects' }],
  });
  reminders.read.mockResolvedValueOnce('Delivery');
  const task = new NativeTask(view('remindersDay'), 'active', ok, { calendar, reminders });
  const choices = await task.step({ kind: 'list' }, finish);
  expect(reminders.read).not.toHaveBeenCalled();
  await task.step({ kind: 'apply', key: key(choices), date: '2027-03-28' }, finish);
  expect(reminders.read).toHaveBeenCalledWith(
    'work',
    'Office · Projects',
    '2027-03-28',
    'Europe/Paris',
  );
  expect(reminders.access.mock.calls).toEqual([[true], [false]]);
  expect(calendar.access).not.toHaveBeenCalled();
  expect(task.outcome).toEqual({ text: 'Delivery' });
});

it('takes a single picked email only while the request is current', async () => {
  for (const mode of ['pick', 'cancel', 'revoke']) {
    const finish = vi.fn();
    const address = 'team@example.test';
    const contactEmail = vi.fn(async () => (mode === 'cancel' ? undefined : address));
    const task = new NativeTask(
      view('contactEmail'),
      'active',
      async () => {
        if (mode === 'revoke' && contactEmail.mock.calls.length) throw Error();
      },
      { contactEmail },
    );
    const result = await task.step({ kind: 'list' }, finish);
    expect(result.state).toBe(mode === 'revoke' ? 'unavailable' : 'done');
    if (mode === 'revoke') expect(finish).not.toHaveBeenCalled();
    else expect(finish).toHaveBeenCalledWith(mode === 'pick');
    expect(task.outcome).toEqual(mode === 'pick' ? { text: address } : undefined);
    await expect(task.step({ kind: 'list' }, finish)).rejects.toThrow();
    expect(contactEmail).toHaveBeenCalledOnce();
  }
});

it('cancels a pending contact choice and discards a late callback', async () => {
  let release!: (value: string) => void;
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const contactEmail = vi.fn((_signal: AbortSignal) => pending);
  const finish = vi.fn();
  const task = new NativeTask(view('contactEmail'), 'active', ok, { contactEmail });
  const choice = task.step({ kind: 'list' }, finish);
  await vi.waitFor(() => expect(contactEmail).toHaveBeenCalledOnce());
  task.stop();
  expect(contactEmail.mock.calls[0][0].aborted).toBe(true);
  release('later@example.test');
  expect(await choice).toEqual({ state: 'unavailable' });
  expect(task.outcome).toBeUndefined();
  expect(finish).not.toHaveBeenCalled();
});

it.each(['selectedMail', 'selectedNote'] as const)(
  'keeps saved %s access tied to the reviewed identity even when titles match',
  async (action) => {
    const source = action === 'selectedMail' ? 'mail' : 'notes';
    const item = { id: 'first-version', label: 'Account · Folder · Title' };
    const adapter = {
      access: vi.fn<CalendarAccess['access']>().mockResolvedValue('granted'),
      settings: vi.fn(ok),
      selected: vi.fn(async () => ({ ...item })),
      read: vi.fn(async () => 'Private body'),
    };
    const save = vi.fn(ok),
      finish = vi.fn();
    const create = (saved: AppGrant[]) =>
      new NativeTask(view(action), 'active', ok, { [source]: adapter }, { saved, save });
    const initial = create([]);
    const review = await initial.step(
      { kind: 'review', key: key(await initial.step({ kind: 'list' }, finish)) },
      finish,
    );
    if (review.state !== 'review') throw Error();
    expect(JSON.stringify(review)).not.toContain(item.id);
    const task = create([{ ...review.scope, rule: 'allow' }]);
    expect(await task.step({ kind: 'list' }, finish)).toMatchObject({
      targets: [{ rules: [{ rule: 'allow' }] }],
    });
    item.id = 'second-version';
    const updated = await task.step({ kind: 'list' }, finish);
    if (updated.state !== 'ready') throw Error();
    expect(updated.targets[0].rules).toBeUndefined();
    expect(adapter.read).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  },
);
it.each(['selectedMail', 'selectedNote'] as const)(
  'reviews %s metadata and binds a single read to the latest choice',
  async (action) => {
    const access = vi
      .fn<CalendarAccess['access']>()
      .mockResolvedValueOnce('denied')
      .mockResolvedValue('granted');
    const current = { id: 'private-id', label: 'Account · Folder · Subject' };
    const adapter = {
      access,
      settings: vi.fn(ok),
      selected: vi.fn(async () => current),
      read: vi.fn(async () => 'Body'),
    };
    const source = action === 'selectedMail' ? 'mail' : 'notes';
    const task = new NativeTask(view(action), 'active', ok, { [source]: adapter });
    const finish = vi.fn();
    const request = () => task.step({ kind: 'list' }, finish);
    expect(await request()).toEqual({ state: 'denied' });
    expect(adapter.selected).not.toHaveBeenCalled();
    expect(await task.step({ kind: 'settings' }, finish)).toEqual({ state: 'waiting' });
    expect(adapter.settings).toHaveBeenCalledOnce();
    const result = await task.step({ kind: 'check' }, finish);
    expect(JSON.stringify(result)).not.toContain(current.id);
    const first = key(result);
    const next = key(await request());
    expect(next).not.toBe(first);
    await expect(task.step({ kind: 'apply', key: first }, finish)).rejects.toThrow();
    expect(adapter.read).not.toHaveBeenCalled();
    expect(await task.step({ kind: 'apply', key: next }, finish)).toEqual({ state: 'done' });
    expect(adapter.read).toHaveBeenCalledWith(current.id, current.label);
    expect(access.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(task.outcome).toEqual({ text: 'Body' });
    await expect(task.step({ kind: 'apply', key: next }, finish)).rejects.toThrow();
    expect(adapter.read).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith(true);
  },
);

it.each(['changed', 'denied', 'cancelled'])(
  'discards a %s selection before delivering mail',
  async (reason) => {
    const access = vi.fn<CalendarAccess['access']>().mockResolvedValue('granted');
    const read = vi.fn(async () => {
      if (reason === 'changed') throw Error();
      task.stop();
      return 'late result';
    });
    const mail = {
      access,
      read,
      settings: ok,
      selected: async () => ({ id: 'id', label: 'current' }),
    };
    const task = new NativeTask(view('selectedMail'), 'active', ok, { mail });
    const finish = vi.fn();
    const selection = key(await task.step({ kind: 'list' }, finish));
    if (reason === 'denied') access.mockResolvedValueOnce('denied');
    const result = await task.step({ kind: 'apply', key: selection }, finish);
    expect(result.state).toBe(reason === 'denied' ? 'denied' : 'unavailable');
    expect(read).toHaveBeenCalledTimes(reason === 'denied' ? 0 : 1);
    expect(finish).not.toHaveBeenCalled();
    expect(task.outcome).toBeUndefined();
  },
);

it.each(['picked', 'cancelled', 'revoked'])(
  'limits a %s photo request to its original task',
  async (reason) => {
    const image = { mime: 'image/jpeg', name: 'picture.jpg', bytes: new Uint8Array([1, 2]) };
    const pickPhoto = vi.fn(async () => (reason === 'cancelled' ? undefined : image));
    const task = new NativeTask(
      view('pickPhoto'),
      'active',
      async () => {
        if (reason === 'revoked' && pickPhoto.mock.calls.length) throw Error();
      },
      { pickPhoto },
    );
    const finish = vi.fn();
    const result = await task.step({ kind: 'list' }, finish);
    expect(result.state).toEqual(reason === 'revoked' ? 'unavailable' : 'done');
    if (reason === 'revoked') expect(finish).not.toHaveBeenCalled();
    else expect(finish).toHaveBeenCalledWith(reason === 'picked');
    expect(task.outcome).toEqual(reason === 'picked' ? image : undefined);
    await expect(task.step({ kind: 'list' }, finish)).rejects.toThrow();
    expect(pickPhoto).toHaveBeenCalledOnce();
  },
);
