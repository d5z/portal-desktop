import { t } from '../../locales/app';
import { errorText } from '../../shared/models/store';
import type { SaveSettings } from '../../../shared/types';
import { portalStatus } from '../../portal/status';
import type { AppModel } from './app';

export class ConnectionDraft {
  constructor(
    private readonly app: Pick<
      AppModel,
      | 'api'
      | 'changed'
      | 'toast'
      | 'snapshot'
      | 'form'
      | 'settingsOpen'
      | 'clientSettingsOpen'
      | 'saving'
      | 'formError'
      | 'portalError'
      | 'settingsRoute'
      | 'connectionFormRevision'
      | 'applySnapshot'
      | 'hasToken'
      | 'closeSettings'
      | 'navigate'
    >,
  ) {}

  private detectedName?: string;
  get portalNameHelp() {
    if (this.detectedName === undefined) return t('youCanKeepTheExistingLocal');
    if (!this.detectedName) return t('noLocalPortalForThisBeing');
    return t('detectedPortalNamePortalnameValue', {
      portalName: this.detectedName,
      value: this.nameEdited ? t('keepingTheNameYouEntered') : t('usingTheExistingNameYouCan'),
    });
  }
  private nameEdited = false;
  private permissionModeEdited = false;
  private defaultsRevision = 0;
  private formBaseline?: SaveSettings;
  private formIdentity = '';
  private connectionIdentity() {
    const app = this.app;
    const settings = app.snapshot?.settings;
    return JSON.stringify([settings?.endpoint, settings?.being, settings?.hasToken]);
  }
  get dirty() {
    const app = this.app;
    return Boolean(
      app.form &&
      this.formBaseline &&
      this.formIdentity === this.connectionIdentity() &&
      JSON.stringify(app.form) !== JSON.stringify(this.formBaseline),
    );
  }
  discardConnectionDraft = () => {
    this.formBaseline = undefined;
    this.showSettings();
  };
  syncPermissions(mode: SaveSettings['permissionMode']) {
    const app = this.app;
    if (!app.form || !this.formBaseline) return;
    if (this.formIdentity !== this.connectionIdentity()) {
      this.close();
      if (app.settingsOpen) this.showSettings();
      return;
    }
    // External permission changes must not be undone by an unrelated draft save.
    const permissionMode = mode ?? 'supervised';
    if (!this.permissionModeEdited) app.form = { ...app.form, permissionMode };
    this.formBaseline = { ...this.formBaseline, permissionMode };
  }
  cancelDefaults() {
    ++this.defaultsRevision;
  }
  showSettings() {
    const app = this.app;
    if (!app.snapshot) return;
    app.clientSettingsOpen = false;
    app.settingsOpen = true;
    if (this.dirty) {
      app.changed();
      void this.fillDefaults();
      return;
    }
    const s = app.snapshot.settings;
    app.form = {
      workspace: s.workspace,
      portalBinary: s.portalBinary,
      portalName: s.portalName,
      autoStart: s.autoStart,
      backgroundEnabled: Boolean(s.backgroundEnabled),
      allowExec: s.allowExec,
      permissionMode: s.permissionMode ?? 'supervised',
      kitsEnabled: s.kitsEnabled,
      portalConfigPath: s.portalConfigPath,
      portalEnvironmentPath: s.portalEnvironmentPath,
    };
    ++app.connectionFormRevision;
    app.saving = false;
    this.formIdentity = this.connectionIdentity();
    this.formBaseline = { ...app.form };
    this.nameEdited = false;
    this.permissionModeEdited = false;
    app.formError = '';
    this.detectedName = undefined;
    app.changed();
    void this.fillDefaults();
  }
  close() {
    const app = this.app;
    this.formBaseline = undefined;
    app.saving = false;
    this.permissionModeEdited = false;
    this.cancelDefaults();
    if (app.form) app.form.subagentSetup = undefined;
  }
  editForm = <K extends keyof SaveSettings>(key: K, value: SaveSettings[K]) => {
    const app = this.app;
    if (!app.form) return;
    const next = { ...app.form, [key]: value };
    if (key === 'workspace' && value !== app.form.workspace) delete next.workspaceChange;
    app.form = next;
    if (key === 'portalName') this.nameEdited = true;
    if (key === 'permissionMode') this.permissionModeEdited = true;
    app.changed();
  };
  fillDefaults = async () => {
    const app = this.app;
    const revision = ++this.defaultsRevision;
    if (!app.hasToken) return;
    try {
      const defaults = await app.api.connectionDefaults({});
      if (revision !== this.defaultsRevision || !app.settingsOpen || !app.form) return;
      if (!this.nameEdited) {
        app.form = { ...app.form, portalName: defaults.portalName };
        if (this.formBaseline)
          this.formBaseline = { ...this.formBaseline, portalName: defaults.portalName };
      }
      this.detectedName = defaults.source ? defaults.portalName : '';
      app.changed();
    } catch {
      /* Keep the current Portal name if discovery fails. */
    }
  };
  saveSettings = async () => {
    const app = this.app;
    if (app.saving || !app.form || !this.formBaseline) return;
    // Defaults and permission updates can replace the form within the same draft.
    const revision = app.connectionFormRevision;
    const current = () => revision === app.connectionFormRevision && !!this.formBaseline;
    app.saving = true;
    app.formError = '';
    app.changed();
    try {
      if (!this.nameEdited) await this.fillDefaults();
      if (!current()) return;
      const expectedSubagent = app.form.subagentEnabled;
      const next = await app.api.save({ ...app.form });
      if (!current()) return;
      if (expectedSubagent !== undefined) {
        const persisted = await app.api.subagentConfig();
        if (!current()) return;
        if ((persisted.enabled !== false) !== expectedSubagent)
          throw new Error(t('subagentSaveFailed'));
      }
      this.close();
      app.portalError = '';
      // A Portal restart must not discard the current chat's in-memory draft.
      // applySnapshot already replaces the chat when the Being changes.
      app.applySnapshot(next, app.snapshot?.chatScene?.scene_id !== next.chatScene?.scene_id);
      if (app.settingsRoute === 'connection' || app.settingsRoute === 'portal') {
        this.showSettings();
        app.toast(t('settingsSavedPortalLabel', { label: portalStatus(next).label }));
      } else {
        app.closeSettings();
        app.navigate('chat');
      }
    } catch (error) {
      if (current()) app.formError = errorText(error);
    } finally {
      if (current()) {
        app.saving = false;
        app.changed();
      }
    }
  };
}
