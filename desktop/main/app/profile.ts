import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { beingStorageKey, ENVIRONMENT, HOME_BASE_URL } from '../../shared/environment';
import type { Connection } from '../chat/connection';

export function homeOwner(connection: Connection) {
  const key = beingStorageKey(connection.endpoint, connection.being);
  return createHash('sha256')
    .update(JSON.stringify([connection.homeAccountId, key]))
    .digest('hex');
}

// The Shanghai deployment has its own accounts. A CN test build using the
// previous host must never supply a refresh token to this one.
const cnHost = ENVIRONMENT === 'cn' ? new URL(HOME_BASE_URL).hostname : undefined;
export const profileName = cnHost ? 'portal-desktop-' + cnHost : 'portal-desktop';
export const homeSessionFile =
  ENVIRONMENT === 'pre' ? 'home-session.json' : `home-session-${cnHost ?? ENVIRONMENT}.json`;
const profileMarker = '.desktop-profile';

// Only the normal, single-instance startup records the choice. A logout can
// remove connection.json while another launch is resolving the instance lock.
export async function rememberClientProfile(directory: string) {
  await appendFile(path.join(directory, profileMarker), '', { mode: 0o600 });
}

export function clientUserData(
  appData: string | (() => string),
  override?: string,
  exists = existsSync,
) {
  if (override) return path.resolve(override);
  const directory = typeof appData === 'function' ? appData() : appData;
  // The unqualified profiles belong to PRE, including installations that
  // predate release channels. Never reuse their Heart connection in CN.
  const current = path.join(directory, profileName);
  if (cnHost) return current;
  const legacy = path.join(directory, 'Beings');
  // Keep 0.1.21's connection precedence on upgrade. Its installer also leaves
  // a recovery record in the running profile when the user is signed out.
  for (const file of [profileMarker, 'connection.json', 'client-install.json']) {
    if (exists(path.join(current, file))) return current;
    if (exists(path.join(legacy, file))) return legacy;
  }
  // A main-only chat can have a full transcript. Named rooms in the other
  // profile must not displace it. Leave both profiles intact for manual recovery.
  const history = [
    homeSessionFile,
    homeSessionFile + '.desktop-login',
    'chat-scene.json',
    'chat-sessions.json',
  ];
  for (const profile of [current, legacy]) {
    if (history.some((file) => exists(path.join(profile, file)))) return profile;
  }
  return current;
}
