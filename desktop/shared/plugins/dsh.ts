/** DSH package identity stays separate from the existing Town HTML Plugin SDK. */
import type { HostLocale } from '../i18n';
import { t } from '../locales/dsh';
import type { DshServiceConfig as SdkServiceConfig } from '../../../plugins/sdk/dsh';
import type { HEART_PROXY_ENV } from '../environment';
export interface DshServiceConfig extends SdkServiceConfig {
  heartEnv?: typeof HEART_PROXY_ENV;
}
export interface DshMissingClient {
  kind: 'module' | 'service';
  ids: string[];
}
export type DshLimitation = 'modelService' | 'speechUnsupported';
export type DshPackageText = Record<string, string> & { en: string };
export interface DshPlugin {
  id: string;
  version: string;
  description: string;
  meta?: { title: DshPackageText; description: DshPackageText };
  source: string;
  enabled: boolean;
  installedAt: string;
  error?: string;
  missingServices?: string[];
  missingClient?: DshMissingClient;
  limitations?: DshLimitation[];
  config?: Record<string, unknown>;
  status: 'disabled' | 'active' | 'blocked' | 'error';
}
export interface DshHostEntry {
  root: string;
  plugin: DshPlugin;
  config?: Record<string, unknown>;
}

export type DshHostRequest =
  | {
      type: 'start';
      locale: HostLocale;
      entries: DshHostEntry[];
      services: DshServiceConfig;
      modelCompatibility?: DshModelCompatibility;
    }
  | { type: 'model-compatibility'; value?: DshModelCompatibility; services: DshServiceConfig }
  | { type: 'locale'; locale: HostLocale }
  | { type: 'shutdown' };

export type DshHostEvent =
  | { type: 'ready'; state: DshPluginState; port: number }
  | { type: 'routes'; routes: DshPluginState['routes'] }
  | { type: 'open-client' | 'model-unavailable' }
  | { type: 'model-error'; message: string }
  | { type: 'error'; error: string };

export interface DshConfigView {
  ns: string;
  owner: string;
  autoGenerate: boolean;
  schema: unknown;
  revision: number;
  value: unknown;
  base: unknown;
  user: unknown;
  applies: 'live';
  secrets: { path: string[]; set: boolean }[];
}

export interface DshClientModule {
  id: string;
  owner: string;
  url: string;
  inject: string[];
  immediately?: boolean;
}
/** Host-normalized document contributions consumed by the renderer. */
export type DshDocumentInjection = { placement: 'head' | 'body'; owner?: string } & (
  { kind: 'html'; html: string } | { kind: 'script-src'; src: string; type?: string }
);
export interface DshPluginState {
  modelCompatibility?: DshModelCompatibility;
  plugins: DshPlugin[];
  clients: DshClientModule[];
  injections: DshDocumentInjection[];
  routes: { kind: 'exact' | 'prefix'; path: string }[];
  error?: string;
}
export interface DshActivationFailure {
  id: string;
  installedAt: string;
  error: string;
  missingClient?: DshMissingClient;
}
export interface DshPluginAPI {
  onModelNotice?(listener: (message: string) => void): () => void;
  reportFailures(failures: DshActivationFailure[]): Promise<void>;
  state(): Promise<DshPluginState>;
  install(source?: string): Promise<boolean>;
  enable(id: string, enabled: boolean): Promise<void>;
  remove(id: string): Promise<boolean>;
  configure(id: string, config: Record<string, unknown>): Promise<void>;
}
export type DshModelReason =
  | {
      key:
        | 'beingDisconnected'
        | 'modelMissing'
        | 'modelCheckFailed'
        | 'subagentMissing'
        | 'subagentReadError'
        | 'subagentDisabled'
        | 'subagentEndpoint'
        | 'subagentGatewayUnauthorized'
        | 'subagentCredentials'
        | 'subagentKeyMissing';
    }
  | { key: 'modelReadFailed'; status: number }
  | { key: 'modelChatOnly'; model: string }
  | { key: 'subagentProtocol'; modelId: string; protocol: string }
  | { key: 'subagentModel'; modelId: string };

export interface DshModelCompatibility {
  model?: string;
  supported: boolean;
  // Keep the original text for hosts without structured status information.
  message: string;
  reason?: DshModelReason;
  being?: DshModelReason;
}

export function subagentModelName(modelId: string) {
  return modelId || t('gatewayDefault');
}

function reasonText(reason: DshModelReason) {
  switch (reason.key) {
    case 'modelReadFailed':
      return t('modelReadFailed', reason);
    case 'modelChatOnly':
      return t('modelChatOnly', reason);
    case 'subagentProtocol':
      return t('subagentProtocol', { ...reason, modelId: subagentModelName(reason.modelId) });
    case 'subagentModel':
      return t('subagentModel', { modelId: subagentModelName(reason.modelId) });
    default:
      return t(reason.key);
  }
}

export function modelCompatibilityText(status: DshModelCompatibility) {
  if (!status.reason) return status.message;
  const detail = reasonText(status.reason);
  if (!status.being) return detail;
  const being = reasonText(status.being);
  return status.supported ? t('modelFallback', { being, subagent: detail }) : being + ' ' + detail;
}

export function modelCompatibility(reason: DshModelReason, being?: DshModelReason) {
  const status: DshModelCompatibility = {
    reason,
    being,
    supported: reason.key === 'subagentModel',
    message: '',
    model:
      reason.key === 'subagentModel'
        ? reason.modelId
        : reason.key === 'modelChatOnly'
          ? reason.model
          : undefined,
  };
  status.message = modelCompatibilityText(status);
  return status;
}

export const DSH_SLOTS = [
  'settings.section',
  'settings.trigger',
  'settings.header',
  'settings.action',
  'settings.close',
  'settings.launcher',
  'settings.general.item',
  'settings.plugins.tab',
  'settings.onboarding',
  'main',
  'sidebar',
  'sidebar.panellist',
  'sidebar.footer',
  'sidebar.footer.action',
  'plugins.bundle.config',
  'settings.plugin.item',
  'rightbar',
  'sidebar.right.pane.tab',
  'shell.overlay',
  'overlay',
  'app.overlay',
] as const;

export interface DshCommand {
  name: string;
  description?: string;
  input?: { hint?: string };
}
export const DEFAULT_DSH_SERVICE_CONFIG: DshServiceConfig = {
  provider: 'openai-compatible',
  baseUrl: '',
  model: '',
  apiKey: '',
};
