import { shell } from 'electron';
import { nativeResource } from '../app/resources';
import type { SelectedAccess } from './native-task';

export function selectedAccess(source: 'mail' | 'notes'): SelectedAccess {
  const call = async (request: object) => {
    const execute = require(nativeResource('macos-calendar.node'));
    return JSON.parse(await execute(JSON.stringify({ ...request, source })));
  };
  return {
    access: (prompt) => call({ kind: 'access', prompt }),
    settings: () =>
      shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
      ),
    selected: () => call({ kind: 'selected' }),
    read: (id, label) => call({ kind: 'read', id, label }),
  };
}
