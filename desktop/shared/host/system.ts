import type { TownChannel } from '../town/types';
import type { ChatSceneActivity } from '../chat/activity';
import type { WorkFailureTarget } from '../work/domain';
export interface UpdateActivity {
  phase: 'metadata' | 'downloading' | 'verifying' | 'preparing' | 'ready' | 'installing';
  version: string;
  received?: number;
  total?: number;
}

export type UpdateChannel = 'stable' | 'beta' | 'rc';

export interface ClientUpdateResult {
  stage: 'download' | 'verification' | 'preparation' | 'handoff' | 'restart' | 'running';
  currentVersion: string;
  targetVersion: string;
  message: string;
}

export interface UpdateState {
  phase: 'idle' | 'checking' | 'available' | 'current' | 'unavailable';
  currentVersion: string;
  channel: UpdateChannel;
  latestVersion?: string;
  message: string;
  releaseUrl: string;
  activity?: UpdateActivity;
  lastAttempt?: ClientUpdateResult;
}

export interface NotificationPreferences {
  enabled: boolean;
  mail: boolean;
  firesides: boolean;
  bonfire: boolean;
  scenes: boolean;
}

export interface NotificationSettings {
  preferences: NotificationPreferences;
  supported: boolean;
  message: string;
}

export type NotificationTarget =
  | { channel: TownChannel; firesideId?: string }
  | {
      channel: 'scenes';
      sceneId: string;
      endpoint: string;
      failedRun?: WorkFailureTarget;
    };

export interface DiagnosticReport {
  version: string;
  build: string;
  platform: string;
  pid: number;
  startedAt: string;
  checkedAt: string;
  checks: { name: string; status: 'ok' | 'warning' | 'error'; detail: string }[];
  logs: string[];
}

export interface ClientStartup {
  supported: boolean;
  enabled: boolean;
  message: string;
}

export interface SystemAPI {
  clientStartup(enabled?: boolean): Promise<ClientStartup>;
  notifications(patch?: Partial<NotificationPreferences>): Promise<NotificationSettings>;
  testNotification(): Promise<void>;
  notifySceneActivity(
    endpoint: string,
    activity: Record<string, ChatSceneActivity>,
    sends?: Record<string, string>,
  ): Promise<void>;
  takeNotificationTarget(): Promise<NotificationTarget | null>;
  onNotificationOpen(callback: () => void): () => void;
  quit(): Promise<void>;
  checkUpdates(channel?: UpdateChannel): Promise<UpdateState>;
  downloadUpdate(expectedVersion?: string): Promise<void>;
  installUpdate(): Promise<void>;
  cancelUpdate(): Promise<void>;
  updateState(): Promise<UpdateState>;
  onUpdate(callback: (state: UpdateState) => void): () => void;
  clearClientCache(): Promise<boolean>;
  diagnostics(): Promise<DiagnosticReport>;
  openLogs(): Promise<void>;
  captureFeedbackWindow(): Promise<ArrayBuffer | null>;
  feedbackContext(): Promise<{ version: string; arch: string; osVersion: string }>;
  collectLogs(): Promise<string>;
  exportDiagnostics(): Promise<boolean>;
}
