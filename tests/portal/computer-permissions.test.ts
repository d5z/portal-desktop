import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RegisterHandler } from '../../desktop/main/app/ipc';
import type { PortalController } from '../../desktop/main/portal/controller';
import { ComputerDriver } from '../../desktop/main/computer/driver';
import { computerDriver } from '../../desktop/main/computer/native';
import { registerPortalIpc } from '../../desktop/main/portal/ipc';
import type { Snapshot } from '../../desktop/shared/types';

const driver = vi.hoisted(() => ({ exists: vi.fn(), call: vi.fn(), close: vi.fn() }));
const host = vi.hoisted(() => ({
  isTrustedAccessibilityClient: vi.fn(),
  getMediaAccessStatus: vi.fn(),
  requestScreenCaptureAccess: vi.fn(),
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: driver.exists,
}));
vi.mock('electron', () => ({ systemPreferences: host }));
vi.mock('../../desktop/main/app/resources', () => ({
  nativeResource: () => '/bundled',
  macWindowModule: () => host,
}));
function register() {
  const calls = new Map<string, (...args: unknown[]) => unknown>();
  const handle: RegisterHandler = (channel, callback) =>
    void calls.set(channel, callback as (...args: unknown[]) => unknown);
  registerPortalIpc({
    handle,
    controller: {} as PortalController,
    exclusive: (operation) => operation(),
    snapshot: () => ({}) as Snapshot,
    beforeSave() {},
    afterSave() {},
  });
  return {
    hostAccess: () => calls.get('beings:computer-host-access')!(),
    status: () => calls.get('beings:computer-permission-status')!(),
    request: (permission: unknown) => calls.get('beings:computer-permission-request')!(permission),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(ComputerDriver.prototype, 'call').mockImplementation(driver.call);
  vi.spyOn(ComputerDriver.prototype, 'close').mockImplementation(driver.close);
  vi.stubGlobal('process', { ...process, platform: 'darwin' });
  host.isTrustedAccessibilityClient.mockReturnValue(true);
  host.getMediaAccessStatus.mockReturnValue('granted');
  driver.exists.mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('observes changes to Being access without prompting or launching Portal', () => {
  const ipc = register();
  host.isTrustedAccessibilityClient.mockReturnValueOnce(false);
  host.getMediaAccessStatus.mockReturnValueOnce('granted').mockReturnValueOnce('denied');
  expect(ipc.hostAccess()).toEqual({ accessibility: false, screenRecording: true });
  expect(ipc.hostAccess()).toEqual({ accessibility: true, screenRecording: false });
  expect(ipc.hostAccess()).toEqual({ accessibility: true, screenRecording: true });
  expect(host.isTrustedAccessibilityClient.mock.calls).toEqual([[false], [false], [false]]);
  expect(host.getMediaAccessStatus.mock.calls).toEqual([['screen'], ['screen'], ['screen']]);
  expect(host.requestScreenCaptureAccess).not.toHaveBeenCalled();
  expect(driver.call).not.toHaveBeenCalled();
});

it('checks only Being and a fresh Portal process without requesting any permission', async () => {
  driver.call.mockResolvedValue({
    authorizedHost: true,
    accessibility: true,
    screenRecording: false,
    screenLocked: true,
    nextPermission: 'screenRecording',
  });
  expect(await register().status()).toEqual({
    available: true,
    accessibility: true,
    screenRecording: false,
    screenLocked: true,
  });
  expect(driver.exists).toHaveBeenCalledWith(expect.stringMatching(/heart-portal$/));
  expect(driver.call).toHaveBeenCalledExactlyOnceWith(
    'computer.status',
    {},
    expect.any(AbortSignal),
  );
  expect(host.isTrustedAccessibilityClient).toHaveBeenCalledExactlyOnceWith(false);
  expect(host.getMediaAccessStatus).toHaveBeenCalledExactlyOnceWith('screen');
  expect(host.requestScreenCaptureAccess).not.toHaveBeenCalled();
  expect(driver.close).toHaveBeenCalledTimes(1);
});

it('requests only a known permission and closes its helper even on failure', async () => {
  const ipc = register();
  expect(() => ipc.request('computer.observe')).toThrow();
  expect(() => ipc.request({ permission: 'screenRecording', skip_granted: false })).toThrow();
  expect(() => ipc.request(undefined)).toThrow();
  expect(driver.exists).not.toHaveBeenCalled();

  driver.call.mockRejectedValue(new Error('Helper exited'));
  await expect(ipc.request('screenRecording')).rejects.toThrow('Helper exited');
  expect(host.requestScreenCaptureAccess).not.toHaveBeenCalled();
  expect(driver.call).toHaveBeenCalledExactlyOnceWith(
    'computer.status',
    {},
    expect.any(AbortSignal),
  );
  expect(driver.close).toHaveBeenCalledTimes(1);
});

it('reports an unavailable helper without prompting or attempting a window operation', async () => {
  driver.exists.mockReturnValue(false);
  const ipc = register();
  expect(await ipc.status()).toEqual({ available: false });
  expect(driver.call).not.toHaveBeenCalled();
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  expect(await ipc.request('accessibility')).toEqual({ available: false });
  expect(driver.exists).toHaveBeenCalledTimes(1);
});

const ready = {
  authorizedHost: true,
  accessibility: true,
  screenRecording: true,
  screenLocked: false,
};

it('reports unavailable if Being lacks access even when Portal preflight succeeded', async () => {
  host.isTrustedAccessibilityClient.mockReturnValue(false);
  host.getMediaAccessStatus.mockReturnValue('denied');
  driver.call.mockResolvedValue({ ...ready });
  expect(await register().status()).toEqual({
    available: true,
    accessibility: false,
    screenRecording: false,
    screenLocked: false,
  });
  expect(host.isTrustedAccessibilityClient).not.toHaveBeenCalledWith(true);
  expect(host.requestScreenCaptureAccess).not.toHaveBeenCalled();
});

it('asks Being for screen access and rechecks Portal instead of assuming success', async () => {
  host.getMediaAccessStatus.mockReturnValueOnce('not-determined');
  driver.call
    .mockResolvedValueOnce({ ...ready, screenRecording: false })
    .mockResolvedValueOnce({ ...ready });
  const result = await register().request('screenRecording');
  expect(result).toMatchObject({ available: true, screenRecording: true });
  expect(host.requestScreenCaptureAccess).toHaveBeenCalledOnce();
  expect(host.isTrustedAccessibilityClient).not.toHaveBeenCalledWith(true);
  expect(driver.call.mock.calls.map(([op]) => op)).toEqual(['computer.status', 'computer.status']);
  expect(driver.close).toHaveBeenCalledOnce();
});

it('requests the first missing grant through Being and skips already granted permissions by default', async () => {
  host.isTrustedAccessibilityClient.mockReturnValueOnce(false);
  driver.call.mockImplementation(async () => ({ ...ready, supportsScreenshot: true }));
  const signal = AbortSignal.timeout(5000);
  expect(await computerDriver('/bundled')!.call('computer.permissions', {}, signal)).toMatchObject({
    accessibility: true,
    screenRecording: true,
    nextPermission: null,
    supportsScreenshot: true,
  });
  expect(host.isTrustedAccessibilityClient).toHaveBeenCalledWith(true);
  await computerDriver('/bundled')!.call(
    'computer.permissions',
    { permission: 'screenRecording' },
    signal,
  );
  expect(host.requestScreenCaptureAccess).not.toHaveBeenCalled();
  await computerDriver('/bundled')!.call(
    'computer.permissions',
    { permission: 'screenRecording', skip_granted: false },
    signal,
  );
  expect(host.requestScreenCaptureAccess).toHaveBeenCalledOnce();
});

it('never prompts through an untrusted, locked or cancelled connection', async () => {
  const ipc = register();
  driver.call.mockResolvedValueOnce({ ...ready, authorizedHost: false, screenRecording: false });
  expect(await ipc.request('screenRecording')).toEqual({ available: false });
  driver.call.mockResolvedValueOnce({ ...ready, screenLocked: true, screenRecording: false });
  await expect(ipc.request('screenRecording')).rejects.toThrow('screen_locked');
  driver.call.mockResolvedValueOnce({ ...ready, screenRecording: false });
  await expect(
    computerDriver('/bundled')!.call('computer.permissions', {}, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(host.requestScreenCaptureAccess).not.toHaveBeenCalled();
});
