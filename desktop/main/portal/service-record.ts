import { chatCacheScope, directScopePrefix } from '../../shared/chat/history';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import type { Connection } from '../chat/connection';
import type { Settings } from '../../shared/types';

export const contentHash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const hash = (value: string) => contentHash(value).slice(0, 16);
export interface Service extends ServiceRegistration {
  rollback?: ServiceRegistration | null;
}
export interface ServiceRegistration {
  engineSha256?: string;
  generatedConfigHash?: string;
  label: string;
  file: string;
  root: string;
  existing: boolean;
  kind?: 'portable';
  login?: boolean;
  name?: string;
  beingEndpoint?: string;
  environmentPath?: string;
  environment?: Record<string, string>;
  fingerprint?: string;
  bundleId?: string;
  runtimeId?: string;
  configPath?: string;
  generatedConfig?: boolean;
  liveCommands?: boolean;
  cwd?: string;
  binary?: string;
}

export function serviceLabel(directory: string) {
  return `town.beings.portal-desktop.portal.${hash(path.resolve(directory))}`;
}

// Home sessions can rotate credentials. Direct links have no verified account
// ID, so changing either credential must start a different partition.
export function permissionSubject(connection: Connection) {
  return connection.homeAccountId
    ? contentHash(JSON.stringify(['home', connection.endpoint, connection.homeAccountId]))
    : createHmac('sha256', connection.token)
        .update(JSON.stringify(['direct', connection.endpoint, connection.relaySecret]))
        .digest('hex');
}

// Retain linked accounts' existing outboxes. An address alone cannot establish
// ownership of an old direct queue, so leave those records untouched.
export function deliveryScope(connection: Connection) {
  return connection.homeAccountId
    ? chatCacheScope(connection.endpoint, {
        desktopAccess: 'linked',
        accountId: connection.homeAccountId,
      })
    : directScopePrefix + permissionSubject(connection);
}

export function fingerprint(settings: Settings, connection: Connection) {
  return hash(
    JSON.stringify([
      connection.link,
      permissionSubject(connection),
      settings.portalBinary,
      settings.portalConfigPath,
      settings.portalName,
      settings.workspace,
      ...(connection.sharedWorkspace ? [connection.sharedWorkspace.identity] : []),
      settings.portalEnvironmentPath,
      settings.allowExec,
      settings.kitsEnabled,
      'client-tools-v10-workspace-commit',
    ]),
  );
}
