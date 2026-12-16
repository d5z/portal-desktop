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

export type WorkAgentConnection = WorkAgentDescriptor & {
  enabled?: boolean;
  diagnostic?: 'unavailable' | 'error';
  runtime?: WorkAgentRuntime;
  canInstall?: boolean;
  installing?: boolean;
};

export type WorkAgentRuntime = { name: string; version?: string; loginCommand?: string };

export const workAgentGuides = localized(
  (): Record<
    string,
    { url: string; commands?: { label: string; command: string }[]; setup: string }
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

export const codexWorkSandbox = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
} as const;

export function isUnsupportedCodexMethod(
  method: string,
  error: { code?: number; message?: string } | undefined,
) {
  return (
    error?.code === -32601 ||
    (error?.code === -32600 && error.message?.includes('unknown variant `' + method + '`') === true)
  );
}
