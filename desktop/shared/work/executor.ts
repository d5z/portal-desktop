import { localized } from '../i18n';
import { t } from '../locales/work';
export const workRunGroupLimit = 12;
export const agvExecutor = { id: 'agv', name: 'Antigravity CLI' } as const;
export const geminiExecutor = { id: 'gemini', name: 'Gemini CLI' } as const;
export const claudeExecutor = { id: 'claude', name: 'Claude Code' } as const;

export const externalExecutorNames = {
  codex: 'Codex',
  deepseek: 'DeepSeek Harness',
  [agvExecutor.id]: agvExecutor.name,
  [geminiExecutor.id]: geminiExecutor.name,
  [claudeExecutor.id]: claudeExecutor.name,
} as const;

export type WorkExecutorCapabilities = {
  attachments?: 'image' | 'file';
  steerAttachments?: boolean;
  models?: boolean;
  steer?: boolean;
  connect?: boolean;
  historyImport?: boolean;
};

export type WorkAgentDescriptor = {
  id: string;
  name: string;
  available: boolean;
  canExecute?: boolean;
  historyAvailable?: true;
  message?: string;
  capabilities?: WorkExecutorCapabilities;
  defaultAgent?: true;
};

// Display-only receipt. Native permission negotiation stays in the adapter.
export type WorkRunPolicy = {
  inheritedFrom?: string;
  approvalPolicy: string;
  reviewer: 'manual' | 'automatic' | 'none';
  sandbox: string;
  networkAccess: boolean;
};

export function runPolicyLabel(policy: WorkRunPolicy) {
  const permissions = t('runPolicy', {
    policy: policy.approvalPolicy,
    reviewer: t(
      policy.reviewer === 'none'
        ? 'runNoReview'
        : policy.reviewer === 'manual'
          ? 'runUserReview'
          : 'runAutoReview',
    ),
    sandbox: policy.sandbox,
    network: t(policy.networkAccess ? 'runNetworkOn' : 'runNetworkOff'),
  });
  return policy.inheritedFrom
    ? [t('runInherited', { name: policy.inheritedFrom }), permissions].join(' · ')
    : permissions;
}

export type ExecutorPermission =
  'follow' | 'supervised' | 'ask' | 'workspace-write' | 'auto-review' | 'full-access';

export type WorkCLISource = 'managed' | 'external';
export type WorkCLIUpdateMode = 'off' | 'remind' | 'auto';

export type WorkAgentConnection = WorkAgentDescriptor & {
  permission?: ExecutorPermission;
  permissionOptions?: readonly ExecutorPermission[];
  enabled?: boolean;
  diagnostic?: 'unavailable' | 'error';
  runtime?: WorkAgentRuntime;
  source?: WorkCLISource;
  canSwitchSource?: boolean;
  canInstall?: boolean;
  canUpgrade?: boolean;
  cliBusy?: boolean;
  installing?: boolean;
  command?: string;
  executable?: string;
  canLogin?: boolean;
  signedIn?: boolean;
  latestVersion?: string;
  updateMode?: WorkCLIUpdateMode;
  checkingUpdates?: boolean;
};

export function canRunWork(agent: WorkAgentConnection) {
  return (
    agent.available &&
    agent.canExecute !== false &&
    agent.enabled !== false &&
    agent.signedIn !== false
  );
}

export type WorkAgentRuntime = {
  name: string;
  version?: string;
  loginCommand?: string;
  runPolicy?: WorkRunPolicy;
};

export const workAgentGuides = localized(
  (): Record<
    string,
    {
      url: string;
      setup: string;
    }
  > => ({
    codex: {
      url: 'https://developers.openai.com/codex/cli/',
      setup: t('codexSetup'),
    },
    claude: {
      url: 'https://code.claude.com/docs/en/setup',
      setup: t('claudeSetup'),
    },
    gemini: {
      url: 'https://geminicli.com/docs/get-started/authentication/',
      setup: t('geminiSetup'),
    },
    deepseek: {
      url: 'https://www.deepseek.com/download/',
      setup: t('deepseekSetup'),
    },
    agv: {
      url: 'https://antigravity.google/docs/cli/tutorial/',
      setup: t('agySetup'),
    },
  }),
);

export function isUnsupportedCodexMethod(
  method: string,
  error: { code?: number; message?: string } | undefined,
) {
  return (
    error?.code === -32601 ||
    (error?.code === -32600 && error.message?.includes('unknown variant `' + method + '`') === true)
  );
}
