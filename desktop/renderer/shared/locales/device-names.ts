import { translator } from '../../../shared/i18n';
import type { DeviceCapability } from '../../../shared/devices';

export const messages = {
  screenCapture: { en: 'Screen capture', zh: '屏幕捕获' },
  inputControl: { en: 'Mouse and keyboard control', zh: '鼠标与键盘控制' },
  microphone: { en: 'Microphone', zh: '麦克风' },
  camera: { en: 'Camera', zh: '摄像头' },
  calendar: { en: 'Calendar', zh: '日历' },
  contacts: { en: 'Contacts', zh: '通讯录' },
  mail: { en: 'Mail', zh: '邮件' },
  reminders: { en: 'Reminders', zh: '提醒事项' },
  notes: { en: 'Notes', zh: '备忘录' },
  photos: { en: 'Photos', zh: '照片' },
} as const satisfies { [key in DeviceCapability]: { en: string; zh: string } };

declare module '../../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.shared.device-names': typeof messages;
  }
}

export const t = translator(messages, 'renderer.shared.device-names');
