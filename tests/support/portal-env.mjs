// A shell started by a live Portal (a Being's portal_exec, for example) carries
// that Portal's launch identity: its ready/status/client files, their nonces
// and its connection link. A fixture engine that inherits them publishes its
// own PID into the live profile, and the real client then rejects its Portal.
const portalIdentity = name => /^HEART_PORTAL_/i.test(name) || /^PORTAL_CONNECT_LINK$/i.test(name);

/** Environment for a fixture Portal: nothing inherited from a live Portal,
 * then only the variables the fixture names itself. */
export function isolatedPortalEnv(overrides = {}, inherited = process.env) {
  return { ...Object.fromEntries(Object.entries(inherited).filter(([name]) => !portalIdentity(name))), ...overrides };
}

/** PortalSupervisor and `command` read process.env themselves. Test files that
 * run them against the real engine drop the inherited identity up front. */
export function clearInheritedPortalEnv(environment = process.env) {
  for (const name of Object.keys(environment)) if (portalIdentity(name)) delete environment[name];
}
