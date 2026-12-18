import { valid } from 'semver';

export function updateChannel(version: unknown) {
  if (typeof version !== 'string' || valid(version) !== version) return;
  const match = /^\d+\.\d+\.\d+(?:-(beta|rc)\.\d+)?$/.exec(version);
  if (match) return match[1] ?? 'stable';
}
