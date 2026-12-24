import { deviceCapabilities } from '../../../shared/devices';
import { t } from '../locales/activity';
import { t as deviceName, type messages as deviceNames } from '../locales/device-names';
interface FeedbackEntry {
  type: string;
  name?: string;
  result?: string;
  resultDetail?: string;
  error?: boolean;
  failureCode?: string;
  exitCode?: number;
}

// Device RPC and older tool histories only carry text. Interpret the engine's
// own receipts at the display boundary, never arguments, model text or policy.
function deviceReceipt(text: string) {
  switch (text.split('. ', 1)[0]) {
    case 'Permission preference confirmed':
      return t('deviceConfirmed');
    case 'Permission preference saved':
      return t('deviceSaved');
    case 'Permission saved':
      if (text.startsWith('Permission saved. This step was skipped.'))
        return t('deviceSavedSkipped');
      if (text.startsWith('Permission saved. Added to the local draft.'))
        return t('deviceSavedDraft');
      return;
    case 'Added to the local draft':
      return t('deviceDraft');
    case 'This step was skipped':
      return t('deviceSkipped');
    case 'Clicked once inside the chosen editor.':
      return t('deviceClicked');
    case 'Inserted the reviewed text once':
      return t('deviceInserted');
    case 'The effect is unconfirmed':
      return t('deviceUnconfirmed');
    case 'Moved the selected document once.':
      return t('deviceScrolled');
  }
}

export function permissionFeedback(entry: FeedbackEntry) {
  if (entry.type !== 'tool') return;
  const tool = entry.name?.split('.').at(-1) ?? '';
  const text = (entry.resultDetail || entry.result || '').trim();
  if (!entry.error) {
    if (
      /^portal_(record|desktop_action|system_file|input_control|screen_capture|microphone|camera|device_\w+|pick_\w+_file)$/.test(
        tool,
      )
    )
      return deviceReceipt(text);
    return;
  }
  if (entry.failureCode === 'sandbox_spawn') return t('sandboxSpawnFailed');
  if (entry.failureCode === 'sandbox_setup') return t('sandboxSetupFailed');
  if (entry.failureCode === 'command_exit' && /\b(?:EPERM|EACCES)\b/.test(text))
    return t('checkFilePermissions');
  if (entry.failureCode || entry.exitCode !== undefined) return;

  // A Kit can also receive a Portal approval error. Its own output must
  // remain intact unless the RPC explicitly reports a tool error.
  if (!text.startsWith('Tool error: ') && !tool.startsWith('portal_')) return;
  const reason = text.replace(/^Tool error: /, '').slice(0, 200);
  if (/^Unknown, disabled or ambiguous external tool\b/.test(reason))
    return t('externalUnavailable');
  if (/^Access mode change incomplete\b/.test(reason)) return t('restoreStandardFailed');
  if (/^Invalid (?:device arguments|parameters for the requested desktop action)\b/.test(reason))
    return t('deviceArgumentsInvalid');
  if (reason.startsWith('Device access disabled: ')) {
    const capability: keyof typeof deviceNames | undefined = deviceCapabilities.find((key) =>
      reason.startsWith('Device access disabled: ' + key + '.'),
    );
    if (capability) return t('deviceDisabled', { device: deviceName(capability) });
  }
  if (/^(Device operation does not match|Retired device tool)/.test(reason))
    return t('deviceMismatch');
  if (reason.startsWith('Device request stopped')) return t('deviceStopped');
  if (/^Device task ended\b/.test(reason)) return t('deviceTaskEnded');
  if (/^Approval request too large\b/.test(reason)) return t('approvalTooLarge');
  if (/^(Tool approval|Work operation) denied by user\b/.test(reason)) return t('requestDenied');
  if (/^(Tool approval did not complete|Invalid Desktop approval response)\b/.test(reason))
    return t('approvalIncomplete');
  if (/^Command revoked\. The local process exited\./.test(reason)) return t('commandStopped');
  if (/^Command (input )?revoked\./.test(reason)) return t('commandUnconfirmed');
  if (/^Sandbox overlaps a protected resource\./.test(reason)) return t('sandboxProtected');
  if (/^Windows sandbox failed\b/.test(reason)) return t('sandboxSetupFailed');
  if (
    /^(Tool denied by permission mode|Website blocked|Device access disabled)\b/.test(reason) ||
    /^(File access|File operation|Folder access|Workspace|Copy destination|Destination is) prohibited\b/.test(
      reason,
    ) ||
    /^(Execution tools|File tools|Kits?|Custom tool|Search|Web fetch|App|Browser|portal_screenshot) (?:is |are )?disabled\b/.test(
      reason,
    )
  )
    return t('policyBlocked');
  if (
    /^(?:\w+ )*(?:permissions?|access|authorization|access mode|approval group) (?:changed|revoked)\b/i.test(
      reason,
    )
  )
    return t('permissionChanged');
  if (
    /^(?:Approval expired or consumed|Separate approval required|Managed device permissions required|An active chat submission is required)\b/.test(
      reason,
    )
  )
    return t('approvalRequired');
}
