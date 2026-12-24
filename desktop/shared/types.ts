import type { SubagentSetup, SubagentAPI } from './subagent/tasks';
import type { LocalFilesAPI } from './files/local';
import type { TownAPI } from './town/types';
import type { ChatScene, RecentChatMessage } from './chat/scenes';
import type { WindowAPI } from './host/window';
import type { SystemAPI } from './host/system';
import type { PortalAPI, PortalState, BackgroundState } from './host/portal';
import type { ToolLibraryAPI } from './host/tools';
export interface Settings {
  /** Reported by the main process. A config path alone does not imply an import. */
  managedPortalConfig?: boolean;
  permissionMode?: import('./security').PermissionMode;
  endpoint: string;
  being: string;
  hasToken: boolean;
  workspace: string;
  portalBinary: string;
  portalName: string;
  autoStart: boolean;
  backgroundEnabled?: boolean;
  allowExec: boolean;
  kitsEnabled: boolean;
  portalConfigPath?: string;
  portalEnvironmentPath?: string;
}

export interface SaveSettings {
  workspaceChange?: { from: string; copy: boolean };
  permissionMode?: import('./security').PermissionMode;
  workspaceSelection?: import('./security').WorkspaceSelection;
  subagentEnabled?: boolean;
  subagentSetup?: SubagentSetup;
  subagentProfile?: import('./subagent/tasks').SubagentProfileChange;
  subagentSelfHostedModel?: string;
  subagentInherit?: boolean;
  subagentConcurrency?: number;
  subagentDefaultThinking?: import('./subagent/model').DefaultThinking;
  connectionLink?: string;
  workspace: string;
  portalBinary: string;
  portalName: string;
  autoStart: boolean;
  backgroundEnabled?: boolean;
  allowExec: boolean;
  kitsEnabled: boolean;
  portalConfigPath?: string;
  portalEnvironmentPath?: string;
}

export interface Snapshot {
  commandSavePending?: boolean;
  deliveryScope?: string;
  settings: Settings;
  portal: PortalState;
  background?: BackgroundState;
  chatScene?: ChatScene;
  chatSessions?: (ChatScene & { removalVersion?: string })[];
  notice?: string;
}

export interface DesktopAPI
  extends WindowAPI, SystemAPI, PortalAPI, ToolLibraryAPI, TownAPI, SubagentAPI, LocalFilesAPI {
  readonly locale?: import('./i18n').Locale;
  onLocaleChanged?(
    callback: (locale: import('./i18n').Locale, state: import('./i18n').HostLocale) => void,
  ): () => void;
  home?: import('./home/api').HomeAPI;
  dshPlugins?: import('./plugins/dsh').DshPluginAPI;
  onDeviceNotice?(callback: (notice: import('./devices').DeviceNotice) => void): () => void;
  onDeviceDraft?(callback: (draft: import('./devices').DeviceDraft) => void): () => void;
  answerDeviceDraft?(id: string, accepted: boolean): Promise<void>;
  nativeDeviceStep?(
    id: string,
    step: import('./devices').NativeStep,
  ): Promise<import('./devices').NativeResult>;
  requestRecording?(
    id: string,
    action: 'start' | 'check' | 'settings',
  ): Promise<import('./devices').MediaStatus>;
  finishRecording?(id: string, bytes: Uint8Array): Promise<void>;
  accessMode?(): Promise<import('./security').AccessMode>;
  changeAccessMode?(
    scope: string,
    revision: number,
    full: boolean,
    approval?: string,
  ): Promise<import('./security').AccessMode>;
  onAccessModeChanged?(callback: () => void): () => void;
  devicePermissions?(): Promise<import('./devices').DevicePermissions>;
  changeDevicePermission?(
    scope: string,
    revision: number,
    change: import('./devices').DeviceChange,
  ): Promise<import('./devices').DevicePermissions>;
  selectTaskWorkspace?(taskId: string): Promise<import('./security').TaskWorkspaceChoice | null>;
  selectWorkspace?(): Promise<import('./security').WorkspaceSelection | null>;
  workspacePermission?(): Promise<import('./security').WorkspacePermission>;
  localFilePermissions?(
    pick?: 'file' | 'folder',
  ): Promise<import('./security').LocalFilePermissions | null>;
  onWorkspaceFiles?(
    id: string,
    revision: number,
    accept: (files: import('./security').WorkspaceInput[]) => void,
  ): () => void;
  saveFileRule?(
    id: string,
    revision: number,
    rule: import('./security').ResourceRule | null,
  ): Promise<void | import('./security').StopReport>;
  setGrantBlocked?(
    id: string,
    revision: number,
    blocked: boolean,
  ): Promise<void | import('./security').StopReport>;
  savedFileGrants?(): Promise<import('./security').SavedFileGrants>;
  revokeWorkGrant?(id: string): Promise<void | import('./security').StopReport>;
  revokeProjectGrant?(id: string): Promise<void | import('./security').StopReport>;
  revokeFileGrant?(id: string, revision: number): Promise<void | import('./security').StopReport>;
  waitingPermissions?: import('./security').FileReview['waitingPermissions'];
  reviewPermission?: import('./security').FileReview['reviewPermission'];
  toolApprovalPending?(): Promise<import('./security').ToolApprovalView | null>;
  answerToolApproval?(id: string, allowed: import('./security').ApprovalAnswer): Promise<void>;
  prepareWorkSessionDirectory?(
    endpoint: string,
    sceneId: string,
    executor: string,
    projectId?: string,
  ): Promise<string>;
  onWorkChanged?(callback: (endpoint: string) => void): () => void;
  onChatSessionsChanged?(callback: (endpoint: string, open: boolean) => void): () => void;
  onWorkBlockersChanged?(callback: () => void): () => void;
  onToolApproval?(
    callback: (value: import('./security').ToolApprovalView | null) => void,
  ): () => void;
  plugins?: import('./plugins/manifest').DesktopPluginAPI;
  platform: string;
  changeChatSession(
    operation: 'select' | 'create' | 'delete',
    value: string,
    endpoint: string,
    removalVersion?: string,
  ): Promise<Snapshot>;
  language?(
    preference?: import('./i18n').LanguagePreference,
  ): Promise<import('./i18n').LanguagePreference>;
  appearance(theme?: 'light' | 'dark'): Promise<'light' | 'dark'>;
  desktopTheme?(change?: import('./theme').ThemeChange): Promise<import('./theme').ThemeState>;
  exportDesktopTheme?(
    variant: import('./theme').ThemeVariant,
    palette: import('./theme').DesktopTheme,
  ): Promise<boolean>;
  snapshot(): Promise<Snapshot>;
  save(input: SaveSettings): Promise<Snapshot>;
  recentChatHistory(endpoint: string): Promise<RecentChatMessage[]>;
  connectionDefaults(
    input: Pick<SaveSettings, 'connectionLink'>,
  ): Promise<{ portalName: string; source?: string }>;
  choose(kind: 'workspace' | 'project'): Promise<string | null>;
}
declare global {
  interface Window {
    beings: DesktopAPI;
  }
}
