import { systemPreferences } from 'electron';
import type { ComputerPermission } from '../../shared/host/portal';
import { macWindowModule } from '../app/resources';

// Run both checks and user-initiated prompts under the main app's identity.
export function macComputerAccess() {
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screenRecording: systemPreferences.getMediaAccessStatus('screen') === 'granted',
  };
}

export function requestMacComputerAccess(permission: ComputerPermission) {
  if (permission === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);
  else macWindowModule().requestScreenCaptureAccess();
}
