import { readFileSync } from 'node:fs';
import { buildRelease } from './release-tag.mjs';

export function desktopDefines(development) {
  const environment = development
    ? (useDevHome(true) ? 'dev' : 'pre')
    : (buildRelease().channel === 'stable' ? 'cn' : 'pre');
  return { PORTAL_DESKTOP_ENVIRONMENT: JSON.stringify(environment) };
}

export function useDevHome(development) {
  if (!development) return false;
  try {
    const config = JSON.parse(readFileSync(new URL('../.portal-home.local.json', import.meta.url), 'utf8'));
    return config?.environment === 'dev';
  } catch {
    return false;
  }
}
