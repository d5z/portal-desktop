export const systemApps = ['calendar', 'contacts', 'mail', 'reminders', 'notes', 'photos'] as const;
export const deviceCapabilities = [
  'screenCapture',
  'inputControl',
  'microphone',
  'camera',
  ...systemApps,
] as const;
export type SystemApp = (typeof systemApps)[number];
export type SystemFileSource = SystemApp | 'screenCapture';
export type MediaSource = 'microphone' | 'camera';
export type MediaStatus =
  'waiting' | 'granted' | 'denied' | 'restricted' | 'unknown' | 'unavailable';
export const recordingTypes = { microphone: 'audio/webm', camera: 'video/webm' } as const;
export const desktopActions = {
  captureWindow: 'screenCapture',
  captureDesktop: 'screenCapture',
  captureRegion: 'screenCapture',
  scrollUp: 'inputControl',
  scrollDown: 'inputControl',
  pageUp: 'inputControl',
  pageDown: 'inputControl',
  clickEditor: 'inputControl',
  typeText: 'inputControl',
  calendarDay: 'calendar',
  remindersDay: 'reminders',
  contactEmail: 'contacts',
  selectedMail: 'mail',
  selectedNote: 'notes',
  pickPhoto: 'photos',
} as const;
export type DesktopAction = keyof typeof desktopActions;
export type DesktopProposal =
  | { action: 'clickEditor'; xPercent: number; yPercent: number }
  | { action: 'typeText'; text: string }
  | { action: Exclude<DesktopAction, 'clickEditor' | 'typeText'> };
export interface AppGrant {
  key: string;
  source: SystemApp;
  operation: 'copy' | 'read' | 'picker';
  label: string;
  day?: string;
  zone?: string;
  rule: Exclude<SiteRule, 'ask'>;
}
export type AppScope = Omit<AppGrant, 'rule'>;
export type NativeView = (DesktopProposal | { action: 'systemCopy'; source: SystemApp }) & {
  appName: string;
  grants?: boolean;
  permissionOnly?: boolean;
  savedRule?: AppGrant['rule'];
  being?: string;
};
export type NativeStep =
  | { kind: 'review'; key?: string; date?: string }
  | { kind: 'confirm' | 'back'; token: string }
  | { kind: 'configure'; rule: SiteRule }
  | { kind: 'list' | 'settings' | 'check' | 'pause' | 'waitForFocus' }
  | { kind: 'apply'; key: string; date?: string };
export type NativeResult =
  | { state: 'review'; token: string; scope: AppScope; failed?: boolean }
  | { state: 'initial'; failed?: boolean }
  | { state: 'blocked' }
  | { state: 'noWindows' | 'manual' }
  | {
      state: 'ready';
      targets: { key: string; label: string; rules?: { day?: string; rule: AppGrant['rule'] }[] }[];
      zone?: string;
    }
  | { state: 'waiting' | 'denied' | 'unknown' | 'restricted' | 'unavailable' | 'paused' | 'done' };
export type DraftContent =
  { text: string } | { name: string; mime: string; bytes: Uint8Array<ArrayBuffer> };
export interface DeviceDraft {
  id: string;
  endpoint: string;
  scene: string;
  content: DraftContent;
}
export type DeviceCapability = (typeof deviceCapabilities)[number];

// Local display correlation only. Never authorizes an action or goes upstream.
export const deviceMessageHeader = 'X-Portal-Device-Message';
export type DeviceNotice =
  | { kind: 'message' | 'task'; id: string; scene: string; disabled: DeviceCapability[] }
  | { kind: 'enabled'; capability: DeviceCapability };
export const siteRules = ['ask', 'allow', 'deny'] as const;
export type SiteRule = (typeof siteRules)[number];
export type CalendarStatus = 'granted' | 'denied' | 'restricted' | 'unknown';
export interface DevicePermissions {
  appGrants?: AppGrant[];
  being?: string;
  mailStatus?: CalendarStatus;
  notesStatus?: CalendarStatus;
  calendarStatus?: CalendarStatus;
  remindersStatus?: CalendarStatus;
  scope: string;
  revision: number;
  enabled: DeviceCapability[];
  sites: Record<string, SiteRule>;
}
export type DeviceChange =
  | { kind: 'appRule'; key: string; rule: SiteRule }
  | { kind: 'switch'; capability: DeviceCapability; enabled: boolean }
  | { kind: 'site'; original?: string; origin: string; rule: SiteRule }
  | { kind: 'remove'; origin: string };

// Check the original spelling first. URL parsing alone collapses /a/.. and backslashes.
export function websiteOrigin(input: string) {
  const value = input.trim();
  if (!/^https?:\/\/[^/\\@?#\s]+\/?$/i.test(value) || /:\/?$/.test(value)) return;
  const url = URL.parse(value);
  if (url && !url.username && !url.password && url.hostname) return url.origin;
}
