import { localized } from '../i18n';
import { t } from '../locales/work';
export const workRunGroupLimit = 12;
export const agvExecutor = { id: 'agv', name: 'Antigravity CLI' } as const;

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
  message?: string;
  capabilities?: WorkExecutorCapabilities;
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

export type WorkAgentConnection = WorkAgentDescriptor & {
  permission?: ExecutorPermission;
  permissionOptions?: readonly ExecutorPermission[];
  enabled?: boolean;
  diagnostic?: 'unavailable' | 'error';
  runtime?: WorkAgentRuntime;
  canInstall?: boolean;
  installing?: boolean;
};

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
      commands?: { label: string; command: string }[];
      setup: string;
    }
  > => ({
    codex: {
      url: 'https://developers.openai.com/codex/cli/',
      commands: [{ label: t('terminalPnpm'), command: 'pnpm add -g @openai/codex' }],
      setup: t('codexSetup'),
    },
    deepseek: {
      url: 'https://www.deepseek.com/download/',
      setup: t('deepseekSetup'),
    },
    agv: {
      url: 'https://antigravity.google/docs/cli/tutorial/',
      commands: [
        {
          label: t('macosLinuxTerminal'),
          command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        },
        {
          label: 'Windows · PowerShell',
          command: 'irm https://antigravity.google/cli/install.ps1 | iex',
        },
      ],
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
