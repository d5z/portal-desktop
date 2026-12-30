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
  settings: Settings;
  deliveryScope?: string;
  skydiveAvailable?: boolean;
  portal: PortalState;
  background?: BackgroundState;
  chatScene?: ChatScene;
  chatSessions?: ChatScene[];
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
  toolApprovalPending?(): Promise<import('./security').ToolApprovalView | null>;
  permissionLocations?(): Promise<import('./security').LocationGrant[]>;
  editPermissionLocation?(
    change: import('./security').LocationChange,
  ): Promise<import('./security').LocationGrant[]>;
  answerToolApproval?(
    id: string,
    allowed: boolean | 'allow-turn' | import('./security').AccessDuration,
  ): Promise<void>;
  prepareWorkSessionDirectory?(
    endpoint: string,
    sceneId: string,
    executor: string,
    projectId?: string,
  ): Promise<string>;
  onWorkChanged?(callback: (endpoint: string) => void): () => void;
  onChatSessionsChanged?(callback: (endpoint: string, open: boolean) => void): () => void;
  onWorkBlockersChanged?(callback: () => void): () => void;
  setToolApprovalMode?(
    id: string | undefined,
    mode: import('./security').PermissionMode,
    deliveryScope: string | undefined,
  ): Promise<import('./security').PermissionMode | null>;
  onToolApproval?(
    callback: (value: import('./security').ToolApprovalView | null) => void,
  ): () => void;
  plugins?: import('./plugins/manifest').DesktopPluginAPI;
  platform: string;
  changeChatSession(
    operation: 'select' | 'create' | 'delete',
    value: string,
    endpoint: string,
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
