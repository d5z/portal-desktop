export type WorkExecutorCapabilities = {
  attachments?: 'image' | 'file';
  steerAttachments?: boolean;
  models?: boolean;
  steer?: boolean;
  connect?: boolean;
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
};

export const codexWorkSandbox = { type: 'workspaceWrite', writableRoots: [], networkAccess: false,
  excludeTmpdirEnvVar: false, excludeSlashTmp: false } as const;

export function isUnsupportedCodexMethod(method: string, error: { code?: number; message?: string } | undefined) {
  return error?.code === -32601 || (error?.code === -32600 && error.message?.includes('unknown variant `' + method + '`') === true);
}
