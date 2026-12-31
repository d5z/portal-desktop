import { execFileSync } from 'node:child_process';

export function assertPortalPermissionModes(help) {
  const option = /--permission-mode\b[^\[]*\[possible values:\s*([^\]]+)\]/.exec(help);
  const modes = new Set(option?.[1].split(',').map(value => value.trim()));
  for (const mode of ['supervised', 'full-access']) {
    if (!modes.has(mode)) throw new Error(`Bundled Portal does not support permission mode '${mode}'. Run pnpm run build:portal.`);
  }
}

export function assertDesktopProtocols(protocols) {
  if (protocols?.capabilityProtocol !== 2 || protocols.computerProtocol !== 1 ||
      (process.platform === 'darwin' && protocols.nativeComputerProtocol !== 1))
    throw new Error('Bundled Portal is missing the required desktop computer protocol. Run pnpm run build:portal.');
  if (protocols.permissionProtocol !== 1)
    throw new Error('Bundled Portal is missing the live desktop permission protocol. Run pnpm run build:portal.');
  if (protocols.relayHeaderProtocol !== 1)
    throw new Error('Bundled Portal is missing the relay header protocol. Run pnpm run build:portal.');
  if (protocols.instanceRelayProtocol !== 2)
    throw new Error('Bundled Portal is missing the instance relay protocol. Run pnpm run build:portal.');
  if (protocols.kitDirectoryProtocol !== 1)
    throw new Error('Bundled Portal is missing the managed Kit directory protocol. Run pnpm run build:portal.');
  if (protocols.relaySubagentProtocol !== 1)
    throw new Error('Bundled Portal is missing the relay subagent protocol. Run pnpm run build:portal.');
  if (protocols.workspaceDefaultProtocol !== 1)
    throw new Error('Bundled Portal is missing the workspace default protocol. Run pnpm run build:portal.');
  if (protocols.townCredentialProtocol !== 1)
    throw new Error('Bundled Portal is missing Town credential protection. Run pnpm run build:portal.');
}

export function checkPortalCapabilities(binary) {
  const options = { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: 'pipe' };
  assertPortalPermissionModes(execFileSync(binary, ['--help'], options));
  assertDesktopProtocols(JSON.parse(execFileSync(binary, ['--desktop-protocols'], options)));
}
