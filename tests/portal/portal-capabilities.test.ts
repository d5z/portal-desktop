import { expect, it } from 'vitest';
import { assertDesktopProtocols, assertPortalPermissionModes } from '../../scripts/portal-capabilities.mjs';

it('requires an engine that can expose computer use alongside the existing desktop bridge', () => {
  expect(() => assertDesktopProtocols({ capabilityProtocol: 2 })).toThrow('computer protocol');
  expect(() => assertDesktopProtocols({ capabilityProtocol: 1, computerProtocol: 1 })).toThrow();
  if (process.platform === 'darwin')
    expect(() => assertDesktopProtocols({ capabilityProtocol: 2, computerProtocol: 1 })).toThrow('computer protocol');
  const compatible = { capabilityProtocol: 2, computerProtocol: 1, nativeComputerProtocol: 1 };
  expect(() => assertDesktopProtocols(compatible)).toThrow('permission protocol');
  const previous = { ...compatible, permissionProtocol: 1 };
  expect(() => assertDesktopProtocols(previous)).toThrow('relay header protocol');
  expect(() => assertDesktopProtocols({ ...previous, relayHeaderProtocol: 2 })).toThrow('relay header protocol');
  const header = { ...previous, relayHeaderProtocol: 1 };
  expect(() => assertDesktopProtocols(header)).toThrow('instance relay protocol');
  expect(() => assertDesktopProtocols({ ...header, instanceRelayProtocol: 1 })).toThrow('instance relay protocol');
  const relay = { ...header, instanceRelayProtocol: 2 };
  expect(() => assertDesktopProtocols(relay)).toThrow('Kit directory protocol');
  const kits = { ...relay, kitDirectoryProtocol: 1 };
  expect(() => assertDesktopProtocols(kits)).toThrow('relay subagent protocol');
  const models = { ...kits, relaySubagentProtocol: 1 };
  expect(() => assertDesktopProtocols(models)).toThrow('workspace default protocol');
  const workspace = { ...models, workspaceDefaultProtocol: 1 };
  expect(() => assertDesktopProtocols(workspace)).toThrow('Town credential protection');
  expect(() => assertDesktopProtocols({ ...workspace, townCredentialProtocol: 1 })).not.toThrow();
});

it('requires both permission modes on the actual permission flag', () => {
  expect(() => assertPortalPermissionModes('--permission-mode <PERMISSION_MODE>\nApplication tool authorization [possible values: full-access]'))
    .toThrow("'supervised'");
  expect(() => assertPortalPermissionModes('--permission-mode <PERMISSION_MODE>\nApplication tool authorization [possible values: supervised]'))
    .toThrow("'full-access'");
  expect(() => assertPortalPermissionModes('--help Print help')).toThrow();
  expect(() => assertPortalPermissionModes('--unrelated [possible values: supervised, full-access]')).toThrow();
});

it('accepts the two client permission modes including wrapped help output', () => {
  expect(() => assertPortalPermissionModes('--permission-mode <PERMISSION_MODE>\nApplication tool authorization [possible values: read-only, supervised,\nfull-access]\n-h, --help Print help'))
    .not.toThrow();
});
