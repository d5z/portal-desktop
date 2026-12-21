import { app } from 'electron';
import { nativeResource } from './resources';

export { productName as CLIENT_NAME } from '../../../package.json';

export function clientVersion() {
  return app.getVersion() + (process.env.PORTAL_DESKTOP_RELEASE_SUFFIX || '');
}

export function brandingPath(file: string) {
  return nativeResource('branding', file);
}

export function systemIcon(dark = true) {
  return brandingPath(
    process.platform === 'win32'
      ? dark
        ? 'logo-white.png'
        : 'logo.png'
      : process.platform === 'darwin'
        ? 'app-mac.png'
        : 'app.png',
  );
}

export function notificationIcon(dark = true) {
  return process.platform === 'win32'
    ? brandingPath(`notification-${dark ? 'white' : 'black'}.png`)
    : systemIcon(dark);
}
