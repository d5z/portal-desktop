import { t } from '../../locales/app';
import type { AppModel } from '../models/app';

type GlobalShortcut = 'chat' | 'search' | 'settings' | 'commands';
const pending = new WeakMap<AppModel, MutationObserver>();

export function runGlobalShortcut(app: AppModel, action: GlobalShortcut) {
  pending.get(app)?.disconnect();
  pending.delete(app);
  if (app.startup !== 'ready') return;
  if (action === 'search' && !app.snapshot?.settings.hasToken) {
    app.toast(t('connectABeingToSearchChats'));
    return;
  }

  // Approval and other owned modal workflows keep their own close behavior.
  // Do not cancel them to switch views; replay the last requested navigation after they close.
  if (document.querySelector('dialog:modal:not(#chat-search-panel, #plugin-commands)')) {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('dialog:modal:not(#chat-search-panel, #plugin-commands)'))
        runGlobalShortcut(app, action);
    });
    pending.set(app, observer);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    return;
  }

  const execute = () => {
    if (action !== 'search' && app.searchOpen) {
      app.searchOpen = false;
      app.changed();
    }
    if (action !== 'commands' && app.plugins.commandsOpen) app.plugins.showCommands(false);

    if (action === 'chat') {
      void app.returnToMainChat();
      requestAnimationFrame(() =>
        document.getElementById('rail-main-chat-trigger')?.focus({ preventScroll: true }),
      );
    } else if (action === 'search') {
      app.openSearch();
      requestAnimationFrame(() =>
        document.getElementById('chat-search-input')?.focus({ preventScroll: true }),
      );
    } else if (action === 'commands') {
      app.plugins.showCommands(true);
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('#plugin-commands input')
          ?.focus({ preventScroll: true }),
      );
    } else if (app.clientSettingsOpen || app.settingsRoute) {
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('#client-settings-dialog .settings-page-title')
          ?.focus({ preventScroll: true }),
      );
    } else {
      void app.openClientSettings();
    }
  };

  if (action !== 'settings' && (app.clientSettingsOpen || app.settingsRoute)) {
    app.leaveClientSettingsForShortcut?.(execute);
  } else execute();
}
