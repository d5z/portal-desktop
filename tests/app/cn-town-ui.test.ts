import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';
import { AppModel } from '../../desktop/renderer/app/models/app';
import { NotificationSettings } from '../../desktop/renderer/app/components/notification-settings';
import { baseSettingsTabs } from '../../desktop/renderer/app/components/settings-tabs';
import { destinations } from '../../desktop/renderer/app/components/workspace-options';
import { composerGuide } from '../../desktop/renderer/chat/services/composer-command-context';
import { hostPluginContext } from '../../desktop/renderer/plugins/context';
import { Markdown } from '../../desktop/renderer/shared/components/markdown';
import { placeFromURL, validPlaceTarget } from '../../desktop/renderer/shared/lib/navigation';
import { shortcutIds } from '../../desktop/renderer/shared/shortcuts';
import type { HomeState } from '../../desktop/shared/home/api';
import { composerWorkReferences } from '../../desktop/shared/work/references';
import type { DesktopAPI } from '../../desktop/shared/types';

vi.hoisted(() => {
  vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', 'cn');
});
afterAll(() => vi.unstubAllGlobals());

it('starts without a Town host, ignores old notifications and keeps local workspace features', async () => {
  const on = () => () => {};
  let notifyHome!: (state: HomeState) => void;
  const prepareKit = vi.fn(async (id) => ({ ticket: id }));
  const discardKit = vi.fn(async () => {});
  const app = new AppModel({
    onUpdate: on,
    onPortal: on,
    onNotificationOpen: on,
    takeNotificationTarget: async () => ({ channel: 'firesides', firesideId: '23' }),
    updateState: async () => ({ phase: 'idle' }),
    appearance: async () => 'light',
    snapshot: async () => ({ settings: { hasToken: false, endpoint: '' }, portal: {} }),
    home: {
      state: async () => undefined,
      subscribe: (notify: typeof notifyHome) => {
        notifyHome = notify;
        return () => {};
      },
    },
    prepareKit,
    discardKit,
  } as unknown as DesktopAPI);
  const stop = app.start();
  try {
    await vi.waitFor(() => expect(app.startup).toBe('ready'));
    expect(app.view).toBe('chat');
    expect(app.town).toBeUndefined();
    for (const view of [
      'town',
      'mail',
      'bonfire',
      'firesides',
      'contacts',
      'announcements',
      'kits',
      'seeds',
      'embers',
      'scrolls',
    ]) {
      app.navigate(view);
      expect(app.view).toBe('chat');
      expect(validPlaceTarget({ view })).toBe(false);
    }
    app.openTownSettings();
    expect(app.settingsRoute).toBe('');
    app.navigate('work');
    expect(hostPluginContext(app)).toMatchObject({ townGeneration: 0, context: { view: 'work' } });
    app.plugins.manage();
    expect(app.settingsRoute).toBe('plugins');
    await app.kits.prepare('local', 'release');
    expect(prepareKit).toHaveBeenCalledWith('local', 'release');
    expect(app.kits.plan?.ticket).toBe('local');
    notifyHome({
      authenticated: false,
      authenticating: false,
      viewer: 'closed',
      sessionVersion: 1,
    });
    expect(discardKit).toHaveBeenCalledWith('local');
    await app.kits.prepare('next', 'release');
  } finally {
    stop();
  }
  expect(discardKit).toHaveBeenCalledWith('next');
});

it('omits Town destinations, pairing, shortcut and notification switches from CN settings', () => {
  expect(destinations()).toEqual([]);
  const tabs = baseSettingsTabs().map((tab) => tab.id);
  expect(tabs).toContain('permissions');
  expect(tabs).not.toContain('town');
  expect(shortcutIds).not.toContain('sendTown');
  expect(shortcutIds).toContain('sendWork');
  const app = new AppModel({} as DesktopAPI);
  const html = renderToStaticMarkup(createElement(NotificationSettings, { app }));
  expect(html).toContain('notification-scenes');
  expect(html).not.toMatch(/notification-(mail|firesides|bonfire)/);
});

it('keeps historical Town references readable without local actions or automatic links', () => {
  expect(placeFromURL('https://beings.town/api/messages')).toBeNull();
  const html = renderToStaticMarkup(
    createElement(Markdown, {
      content:
        '篝火 围炉 私信 通讯录 [旧卷轴](/api/scrolls/story) [旧消息](https://beings.town/messages) Portal [网页](https://example.org)',
      chat: true,
      onPlace: vi.fn(),
    }),
  );
  expect(html).toContain('篝火 围炉 私信 通讯录 旧卷轴 旧消息');
  expect(html).not.toContain('beings.town');
  expect(html).toContain('href="https://example.org/"');
  expect(html.match(/chat-place-link/g)).toHaveLength(1);
  expect(html).toContain('>Portal</button>');
  expect(validPlaceTarget({ view: 'work' })).toBe(true);
});

it('does not instruct Heart to open Town guides or send private messages from old Work drafts', () => {
  const id = 'work_12345678-1234-1234-1234-123456789abc';
  const guide = composerGuide('/connector /doc /cloud /image /ui draft', false);
  expect(guide).toContain('/cloud 是客户端的云电脑选择标记');
  expect(guide).toContain('不猜测接口');
  expect(composerGuide('保存这首诗', false)).not.toContain('/cloud');
  expect(guide).toContain('intelligent-ui');
  expect(guide).not.toContain('beings.town');
  for (const action of ['assign', 'share']) {
    const draft = `[@task](beings://work/${id}#${action}=t_user)`;
    expect(composerWorkReferences(draft)).toEqual([]);
    expect(composerGuide(draft, false)).toBe('');
  }
  expect(composerGuide(`[@task](beings://work/${id}#read)`, false)).toContain('task.get');
});
