import { existsSync } from 'node:fs';
import path from 'node:path';
import { windowsExecutable } from '../platform/windows';
import { systemPreferences } from 'electron';
import type { ComputerPermission, ComputerPermissionStatus } from '../../shared/host/portal';
import { macWindowModule, nativeResource } from '../app/resources';
import { ComputerError, ComputerDriver, type ComputerResult } from './driver';

export function computerDriver(directory: string) {
  if (process.platform === 'linux') {
    const script = path.join(directory, 'portal-computer/linux.py');
    if (existsSync(script) && existsSync('/usr/bin/python3'))
      return new ComputerDriver('/usr/bin/python3', ['-I', '-B', script]);
  }
  if (process.platform === 'darwin') {
    const executable = path.join(directory, 'heart-portal');
    if (existsSync(executable)) return new MacComputerDriver(executable, ['--desktop-computer']);
  }
  if (process.platform === 'win32') {
    const script = path.join(directory, 'portal-computer/windows.ps1');
    const shell = windowsExecutable('powershell.exe');
    if (existsSync(script) && existsSync(shell))
      return new ComputerDriver(shell, [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'RemoteSigned',
        '-File',
        script,
      ]);
  }
}

// Both settings and approved tool calls ask Being for consent. Portal only probes
// its effective access, which can lag a changed system grant until relaunch.
class MacComputerDriver extends ComputerDriver {
  override async call(
    operation: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ComputerResult> {
    if (operation !== 'computer.status' && operation !== 'computer.permissions')
      return super.call(operation, input, signal);
    const status = await super.call('computer.status', {}, signal);
    if (status.authorizedHost !== true) return status;
    const accessibility = systemPreferences.isTrustedAccessibilityClient(false);
    const screenRecording = systemPreferences.getMediaAccessStatus('screen') === 'granted';
    status.accessibility = accessibility && status.accessibility === true;
    status.screenRecording = screenRecording && status.screenRecording === true;
    status.nextPermission = !status.accessibility
      ? 'accessibility'
      : !status.screenRecording
        ? 'screenRecording'
        : null;
    if (operation === 'computer.status') return status;
    const permission = input.permission ?? status.nextPermission;
    if (permission !== 'accessibility' && permission !== 'screenRecording') return status;
    if (input.skip_granted !== false && status[permission]) return status;
    signal.throwIfAborted();
    if (status.screenLocked)
      throw new ComputerError(
        'screen_locked',
        'Unlock the Mac before requesting access.',
        'computer.permissions',
      );
    if (permission === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);
    else macWindowModule().requestScreenCaptureAccess();
    return this.call('computer.status', {}, signal);
  }
}

export async function computerPermissions(
  permission?: ComputerPermission,
): Promise<ComputerPermissionStatus> {
  if (process.platform !== 'darwin') return { available: false };
  const driver = computerDriver(nativeResource());
  if (!driver) return { available: false };
  try {
    // A separate status probe must never see or reset the active window's snapshots.
    const signal = AbortSignal.timeout(30_000);
    const result = permission
      ? await driver.call('computer.permissions', { permission }, signal)
      : await driver.call('computer.status', {}, signal);
    if (result.authorizedHost !== true) return { available: false };
    return {
      available: true,
      accessibility: result.accessibility === true,
      screenRecording: result.screenRecording === true,
      screenLocked: result.screenLocked === true,
    };
  } finally {
    driver.close();
  }
}
