import { valid } from 'semver';
import type { UpdateChannel } from '../../shared/host/system';

export function updateChannel(version: unknown): UpdateChannel | undefined {
  if (typeof version !== 'string' || valid(version) !== version) return;
  const match = /^\d+\.\d+\.\d+(?:-([a-z]+)\.\d+)?$/.exec(version);
  if (!match) return;
  if (!match[1]) return 'stable';
  if (match[1] === 'beta' || match[1] === 'rc') return match[1];
}
