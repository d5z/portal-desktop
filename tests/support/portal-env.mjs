import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A shell started by a live Portal (a Being's portal_exec, for example) carries
// that Portal's launch identity: its ready/status/client files, their nonces
// and its connection link. A fixture engine that inherits them publishes its
// own PID into the live profile, and the real client then rejects its Portal.
const portalIdentity = name => /^HEART_PORTAL_/i.test(name) || /^PORTAL_CONNECT_LINK$/i.test(name);

// The engine keeps its locks and subagent ledgers under <home>/.heart-portal.
// Windows reads USERPROFILE before HOME.
const homeNames = process.platform === 'win32' ? ['HOME', 'USERPROFILE'] : ['HOME'];

/** Environment for a fixture Portal: nothing inherited from a live Portal,
 * then only the variables the fixture names itself. A fixture that names no
 * home gets a new temporary one, never the user's own. */
export function isolatedPortalEnv(overrides = {}, inherited = process.env) {
  const unnamed = homeNames.filter(name => overrides[name] === undefined);
  const home = unnamed.length ? mkdtempSync(path.join(os.tmpdir(), 'portal-fixture-home-')) : '';
  return { ...Object.fromEntries(Object.entries(inherited).filter(([name]) => !portalIdentity(name))),
    ...Object.fromEntries(unnamed.map(name => [name, home])), ...overrides };
}

/** PortalSupervisor and `command` read process.env themselves. Test files that
 * run them against the real engine drop the inherited identity up front. */
export function clearInheritedPortalEnv(environment = process.env) {
  for (const name of Object.keys(environment)) if (portalIdentity(name)) delete environment[name];
}
