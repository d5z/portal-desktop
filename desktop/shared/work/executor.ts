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

export const workAgentGuides: Record<string, { url: string; commands?: { label: string; command: string }[]; setup: string }> = {
  codex: {
    url: 'https://developers.openai.com/codex/cli/',
    commands: [{ label: '终端 · npm', command: 'npm install -g @openai/codex' }],
    setup: '安装后在终端运行 codex 完成登录，再重新检测。也可使用已安装的 ChatGPT 客户端。',
  },
  deepseek: {
    url: 'https://www.deepseek.com/download/',
    setup: '下载并登录 DeepSeek Harness 桌面版，配置本机连接后重启 DeepSeek Harness，再重新检测。',
  },
  agv: {
    url: 'https://antigravity.google/docs/cli/tutorial/',
    commands: [
      { label: 'macOS / Linux · 终端', command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
      { label: 'Windows · PowerShell', command: 'irm https://antigravity.google/cli/install.ps1 | iex' },
    ],
    setup: '安装后在终端运行 agy 完成登录，再重新检测。也可使用已登录的 Gemini 客户端自带的 CLI。',
  },
};

export const codexWorkSandbox = { type: 'workspaceWrite', writableRoots: [], networkAccess: false,
  excludeTmpdirEnvVar: false, excludeSlashTmp: false } as const;

export function isUnsupportedCodexMethod(method: string, error: { code?: number; message?: string } | undefined) {
  return error?.code === -32601 || (error?.code === -32600 && error.message?.includes('unknown variant `' + method + '`') === true);
}
