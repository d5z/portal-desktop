import { assert, expect, it, vi } from 'vitest';
import { AppModel } from '../../desktop/renderer/app/models/app';
import { ChatHost } from '../../desktop/renderer/shared/services/chat-host';
import type { DesktopAPI, Snapshot } from '../../desktop/shared/types';

function snapshot(being: string): Snapshot {
  return {
    settings: {
      being,
      endpoint: 'https://fixture.test/' + being,
      hasToken: true,
      workspace: '/workspace',
      portalBinary: '/portal',
      portalName: 'portal',
      autoStart: false,
      allowExec: true,
      kitsEnabled: true,
    },
    portal: { phase: 'stopped', message: '', logs: [] },
    chatScene: { scene_id: being, scene_meta: { client: 'portal-desktop', scene_label: being } },
  };
}

it('keeps the active feedback editor when a menu tries to open another form', () => {
  const app = new AppModel({} as DesktopAPI);
  const entry = { kind: 'draft' as const, text: 'original', replyId: 'fixture' };
  app.openFeedback(entry);
  app.openFeedback();
  app.openFeedback({ kind: 'message', text: 'other' });
  expect(app.feedback).toBe(entry);
  app.closeFeedback();
  app.openFeedback();
  expect(app.feedback?.kind).toBe('client');
});

it.each(['message', 'draft'] as const)('dismisses %s feedback on scene change but keeps standalone feedback', (kind) => {
  const app = new AppModel({} as DesktopAPI);
  app.applySnapshot(snapshot('first'));
  const entry = { kind, text: 'conversation text', replyId: 'fixture' };
  app.openFeedback(entry);
  app.applySnapshot(snapshot('first'));
  expect(app.feedback).toEqual(entry);
  app.applySnapshot({ ...snapshot('first'), chatScene: snapshot('second').chatScene });
  expect(app.feedback).toBeUndefined();
  app.openFeedback();
  app.applySnapshot(snapshot('first'));
  expect(app.feedback).toBeDefined();
});

it('ignores a pending session choice after reconnecting to the same endpoint', async () => {
  let finish!: (state: Snapshot) => void;
  const pending = new Promise<Snapshot>((resolve) => {
    finish = resolve;
  });
  const app = new AppModel({ changeChatSession: () => pending } as unknown as DesktopAPI);
  app.post = vi.fn();
  app.applySnapshot(snapshot('first'));
  const select = app.changeChatSession('select', 'stale');
  app.applySnapshot(snapshot('second'));
  app.applySnapshot(snapshot('first'));
  finish({ ...snapshot('first'), chatScene: snapshot('stale').chatScene });
  await select;
  expect(app.snapshot?.chatScene?.scene_id).toBe('first');
  expect(app.post).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: 'beings:session-select' }),
  );
});

it.each(['original', 'other', 'reconnected'] as const)(
  'keeps Work visible and sends the choice only to the original chat (%s)',
  async (outcome) => {
    const pending = pendingResult<Snapshot>();
    const changeChatSession = vi.fn(() => pending.promise);
    const app = new AppModel({ changeChatSession } as unknown as DesktopAPI);
    app.applySnapshot(snapshot('first'));
    app.frameLoaded();
    app.view = 'work';
    const host = new ChatHost(app.chatSource, {
      ready: vi.fn(), openExamples: vi.fn(), edit: vi.fn(), copyText: vi.fn(),
    });
    app.chatHost = host;
    host.sendWorkChoice = vi.fn(async () => {});
    host.receive = vi.fn();
    const sending = app.sendWorkChoice('original', 'Choose for me', 'choice guide');
    expect(changeChatSession).toHaveBeenCalledWith('select', 'original', 'https://fixture.test/first');
    expect(host.sendWorkChoice).not.toHaveBeenCalled();
    if (outcome === 'reconnected') app.applySnapshot(snapshot('first'), true);
    const chatScene = snapshot(outcome === 'other' ? 'other' : 'original').chatScene;
    pending.resolve({ ...snapshot('first'), chatScene });
    if (outcome === 'original') {
      await sending;
      expect(host.receive).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ type: 'beings:session-select', scene: chatScene, revision: host.revision }),
      }));
      expect(host.sendWorkChoice).toHaveBeenCalledExactlyOnceWith('original', 'Choose for me', 'choice guide');
    } else {
      await expect(sending).rejects.toThrow();
      expect(host.sendWorkChoice).not.toHaveBeenCalled();
    }
    expect(app.view).toBe('work');
  },
);

it('does not apply a Portal reply from the previous Being', async () => {
  let finish!: (portal: Snapshot['portal']) => void;
  const pending = new Promise<Snapshot['portal']>((resolve) => {
    finish = resolve;
  });
  const refresh = vi.fn(async () => snapshot('first'));
  const app = new AppModel({
    startPortal: () => pending,
    snapshot: refresh,
  } as unknown as DesktopAPI);
  app.applySnapshot(snapshot('first'));
  const change = app.changePortal('start');
  app.applySnapshot(snapshot('second'));
  finish({ ...snapshot('first').portal, message: 'first Portal' });
  await change;
  expect(app.snapshot?.settings.being).toBe('second');
  expect(app.snapshot?.portal.message).toBe('');
  expect(refresh).not.toHaveBeenCalled();
});

function pendingResult<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function linkedApp(overrides: Partial<DesktopAPI>) {
  const account = {
    authenticated: true,
    authenticating: false,
    desktopAccess: 'linked' as const,
    accountId: 'first',
    sessionVersion: 1,
    viewer: 'closed' as const,
  };
  const app = new AppModel({
    home: { refresh: async () => ({ ...account, accountId: 'second', sessionVersion: 2 }) },
    snapshot: async () => snapshot('second'),
    connectionDefaults: async () => ({ portalName: 'p_first' }),
    ...overrides,
  } as DesktopAPI);
  app.homeState = account;
  app.applySnapshot(snapshot('first'));
  return app;
}

function connectionDraft(overrides: Partial<DesktopAPI>) {
  const app = linkedApp(overrides);
  app.openConnectionSettings('portal');
  app.editForm('workspace', '/first-edited');
  return app;
}

it('keeps the active chat and deduplicates Heart errors without alerting for sync retries', async () => {
  const app = linkedApp({});
  const account = app.homeState!;
  const source = app.chatSource;
  const toast = vi.spyOn(app, 'toastError');
  const refresh = vi.spyOn(app.api.home!, 'refresh');
  const offline = { ...account, accessError: 'Home temporarily offline', retryAccess: true };
  refresh.mockResolvedValue({ ...offline, syncFailure: { since: 1000, repeated: false } });
  await app.refreshHome();
  await app.refreshHome();
  expect(toast).not.toHaveBeenCalled();
  expect(app.homeState?.syncFailure?.repeated).toBe(false);
  refresh.mockResolvedValue(offline);
  await app.refreshHome();
  await app.refreshHome();
  expect(app.chatSource).toBe(source);
  expect(toast).toHaveBeenCalledTimes(1);
  expect(app.toastMessage).toBe(offline.accessError);
  refresh.mockResolvedValue(account);
  await app.refreshHome();
  expect(app.toastMessage).toBe('');
  refresh.mockResolvedValue(offline);
  await app.refreshHome();
  expect(toast).toHaveBeenCalledTimes(2);
  app.toast('');
});

it('keeps the live chat and its unsent draft when migrating the same Being’s workspace', async () => {
  const next = snapshot('first');
  next.settings.workspace = '/first-edited';
  const app = connectionDraft({ save: async () => next });
  const source = app.chatSource;
  app.editForm('workspaceChange', { from: '/workspace', copy: true });
  await app.saveSettings();
  expect(app.snapshot?.settings.workspace).toBe('/first-edited');
  expect(app.chatSource).toBe(source);
});

it.each(['saving settings', 'switching Being'])(
  'clears a prior Portal startup error after %s',
  async (action) => {
    const recovered = snapshot('first');
    recovered.portal = {
      phase: 'connected',
      beingEndpoint: recovered.settings.endpoint,
      message: '',
      logs: [],
    };
    const app = linkedApp({
      startPortal: vi.fn().mockRejectedValue(new Error('Portal startup failed')),
      save: async () => recovered,
    });
    await app.changePortal('start');
    expect(app.portalError).toBeTruthy();
    if (action === 'saving settings') {
      app.openConnectionSettings('portal');
      await app.saveSettings();
      expect(app.snapshot?.portal.phase).toBe('connected');
    } else {
      app.applySnapshot(snapshot('second'));
    }
    expect(app.portalError).toBe('');
  },
);

it('does not save the old workspace after switching Home accounts during Portal name discovery', async () => {
  const defaults = pendingResult<{ portalName: string }>();
  const save = vi.fn<DesktopAPI['save']>(async () => snapshot('first'));
  const app = connectionDraft({ connectionDefaults: () => defaults.promise, save });
  const saving = app.saveSettings();
  app.refreshHome();
  await vi.waitFor(() => expect(app.snapshot?.settings.being).toBe('second'));
  defaults.resolve({ portalName: 'p_first' });
  await saving;
  expect(save).not.toHaveBeenCalled();
  expect(app.saving).toBe(false);
  expect(app.settingsOpen).toBe(false);
});

it.each(['saved', 'failed', 'subagent'] as const)(
  'ignores a stale %s response while the replacement draft saves',
  async (stage) => {
    const first = pendingResult<Snapshot>();
    const second = pendingResult<Snapshot>();
    const config = pendingResult<Awaited<ReturnType<DesktopAPI['subagentConfig']>>>();
    const subagentConfig = vi.fn(() => config.promise);
    const save = vi
      .fn<DesktopAPI['save']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const app = connectionDraft({ save, subagentConfig });
    app.editForm('portalName', 'first-portal');
    if (stage === 'subagent') app.editForm('subagentEnabled', true);
    const saving = app.saveSettings();
    if (stage === 'subagent') {
      first.resolve(snapshot('first'));
      await vi.waitFor(() => expect(subagentConfig).toHaveBeenCalled());
    }
    app.refreshHome();
    await vi.waitFor(() => expect(app.snapshot?.settings.being).toBe('second'));
    app.openConnectionSettings('portal');
    app.editForm('portalName', 'second-portal');
    const next = app.saveSettings();
    expect(save).toHaveBeenCalledTimes(2);
    if (stage === 'saved') first.resolve(snapshot('first'));
    else if (stage === 'failed') first.reject(new Error('old save failed'));
    else config.reject(new Error('old configuration failed'));
    await saving;
    expect(app.snapshot?.settings.being).toBe('second');
    expect(app.form?.portalName).toBe('second-portal');
    expect(app.formError).toBe('');
    expect(app.toastMessage).toBe('');
    expect(app.saving).toBe(true);
    second.reject(new Error('new save failed'));
    await next;
    expect(app.saving).toBe(false);
    expect(app.formError).toContain('new save failed');
    expect(app.form?.portalName).toBe('second-portal');
  },
);

it('discards the Town pairing session when the Home account changes', async () => {
  const townAuth = vi
    .fn<DesktopAPI['townAuth']>()
    .mockResolvedValueOnce({ configured: false, chatBeing: 'first' })
    .mockResolvedValueOnce({ configured: false, chatBeing: 'second' });
  const app = linkedApp({ townAuth });
  assert.isDefined(app.town);
  const pairing = app.town.pairing;
  app.openTownSettings();
  await vi.waitFor(() => expect(pairing.chatBeing).toBe('first'));
  pairing.pairCode = 'unsaved-code';
  pairing.token = 'unsaved-token';

  app.refreshHome();
  await vi.waitFor(() => expect(app.snapshot?.settings.being).toBe('second'));
  expect(pairing.open).toBe(false);
  expect(pairing.pairCode).toBe('');
  expect(pairing.token).toBe('');

  app.openTownSettings();
  await vi.waitFor(() => expect(pairing.chatBeing).toBe('second'));
  expect(townAuth).toHaveBeenCalledTimes(2);
});
