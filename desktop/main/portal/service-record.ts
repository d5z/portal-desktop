import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Connection } from '../chat/connection';
import type { Settings } from '../../shared/types';
import { permissionMode } from '../../shared/security';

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
  cwd?: string;
  binary?: string;
}

export function serviceLabel(directory: string) {
  return `town.beings.portal-desktop.portal.${hash(path.resolve(directory))}`;
}

export function fingerprint(settings: Settings, connection: Connection) {
  return hash(
    JSON.stringify([
      connection.link,
      settings.portalBinary,
      settings.portalConfigPath,
      settings.portalName,
      settings.workspace,
      settings.portalEnvironmentPath,
      settings.allowExec,
      settings.kitsEnabled,
      permissionMode(settings.permissionMode),
      'client-tools-v8-explicit-consent',
    ]),
  );
}
