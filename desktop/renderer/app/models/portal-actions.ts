import { t } from '../../locales/app';
import { errorText } from '../../shared/models/store';
import type { AppModel } from './app';

export class PortalActions {
  constructor(
    private readonly app: Pick<
      AppModel,
      | 'api'
      | 'changed'
      | 'toast'
      | 'snapshot'
      | 'chatSource'
      | 'hasToken'
      | 'homeOnly'
      | 'run'
      | 'settingsRoute'
      | 'workspace'
      | 'closeClientSettings'
      | 'navigate'
      | 'applySnapshot'
      | 'portalAction'
      | 'portalError'
      | 'logsLoading'
      | 'collectingLogs'
    >,
  ) {}

  start() {
    const app = this.app;
    let active = true;
    const stop = app.api.onPortal((state) => {
      if (app.homeOnly) return;
      if (app.snapshot) {
        app.snapshot = { ...app.snapshot, portal: state };
        app.changed();
      }
      const source = app.chatSource;
      void app.run(async () => {
        const next = await app.api.snapshot();
        if (active && app.chatSource === source) app.applySnapshot(next);
      });
    });
    return () => {
      active = false;
      this.reset();
      stop();
    };
  }
  collectLogs = async () => {
    const app = this.app;
    if (app.collectingLogs) return;
    app.collectingLogs = true;
    app.changed();
    try {
      await app.api.collectLogs();
      app.toast(t('logsPackagedAndRevealedInDownloads'));
    } catch (error) {
      app.toast(error);
    } finally {
      app.collectingLogs = false;
      app.changed();
    }
  };
  private logsRequest = '';
  reset() {
    const app = this.app;
    this.logsRequest = '';
    app.logsLoading = false;
    app.portalError = '';
  }
  sharePortalLogs = async () => {
    const app = this.app;
    if (app.logsLoading) return;
    const endpoint = app.snapshot?.settings.endpoint,
      source = app.chatSource;
    if (!endpoint || !source || !app.hasToken) {
      app.toast(t('connectBeingBeforeReviewingPortalLogs'));
      return;
    }
    app.logsLoading = true;
    const request = (this.logsRequest = crypto.randomUUID());
    app.changed();
    const fromSettings = app.settingsRoute === 'portal';
    try {
      const logs = await app.api.portalLogReference();
      if (this.logsRequest !== request || (fromSettings && app.settingsRoute !== 'portal')) return;
      if (
        logs.endpoint !== endpoint ||
        app.snapshot?.settings.endpoint !== endpoint ||
        app.chatSource !== source
      ) {
        throw new Error(t('theConnectionChangedSelectThePortal'));
      }
      app.workspace.enter('portal');
      app.workspace.scenes.select({
        id: `portal-logs:${request}`,
        title: t('portalLogs'),
        author: t('localPortalLabel'),
        excerpt: logs.text,
        private: true,
      });
      app.workspace.scenes.pin();
      if (fromSettings) app.closeClientSettings();
      app.navigate('chat');
      app.workspace.toggle(true);
    } catch (error) {
      if (this.logsRequest === request) app.toast(error);
    } finally {
      if (this.logsRequest === request) {
        this.logsRequest = '';
        app.logsLoading = false;
        app.changed();
      }
    }
  };
  changePortal = async (operation: 'start' | 'stop' | 'restart' | 'force') => {
    const app = this.app;
    if (app.portalAction || !app.snapshot) return;
    const source = app.chatSource;
    app.portalAction = operation;
    app.portalError = '';
    app.changed();
    try {
      const portal = await (operation === 'start'
        ? app.api.startPortal()
        : operation === 'restart'
          ? app.api.restartPortal()
          : operation === 'force'
            ? app.api.forceStartPortal()
            : app.api.stopPortal());
      if (app.chatSource !== source) return;
      app.snapshot = { ...app.snapshot, portal };
      app.changed();
      const next = await app.api.snapshot();
      if (app.chatSource === source) app.applySnapshot(next);
    } catch (error) {
      if (app.chatSource === source) app.portalError = errorText(error);
    } finally {
      app.portalAction = null;
      app.changed();
    }
  };
}
