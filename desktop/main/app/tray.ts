import { t } from '../locales/app';
import { app, Menu, nativeImage, Tray } from 'electron';
import { CLIENT_NAME, brandingPath } from './branding';
import { watchSystemTheme } from './system-theme';

export function createApplicationTray(showWindow: () => void) {
  const image = (dark = true) => {
    if (process.platform === 'darwin') {
      const icon = nativeImage.createFromPath(brandingPath('trayTemplate.png'));
      icon.setTemplateImage(true);
      return icon;
    }
    return nativeImage.createFromPath(brandingPath(`tray-${dark ? 'white' : 'black'}.png`));
  };
  const tray = new Tray(image());
  if (process.platform !== 'darwin') {
    const stopWatching = watchSystemTheme((dark) => {
      if (!tray.isDestroyed()) tray.setImage(image(dark));
    });
    app.once('will-quit', stopWatching);
  }
  tray.setToolTip(CLIENT_NAME);
  updateTrayMenu(tray, showWindow);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  return tray;
}

export function updateTrayMenu(
  tray: Tray,
  showWindow: () => void,
  control?: { target: string; pause(): void; stop(): void },
) {
  tray.setToolTip(control ? t('controllingWindow', { target: control.target }) : CLIENT_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(control
        ? [
            {
              label: t('controllingWindow', { target: control.target.replaceAll('&', '&&') }),
              enabled: false,
            },
            { label: t('pauseControl'), click: control.pause },
            { label: t('stopControl'), click: control.stop },
            { type: 'separator' as const },
          ]
        : []),
      { label: t('showMainWindow'), click: showWindow },
      { type: 'separator' },
      { label: t('quitApp'), click: () => app.quit() },
    ]),
  );
}

export function installApplicationMenu(showWindow: () => void, showUpdates: () => void) {
  const applicationMenu = Menu.buildFromTemplate([
    ...(process.platform === 'darwin'
      ? [
          {
            label: CLIENT_NAME,
            submenu: [
              { role: 'about' as const, label: t('aboutClientName', { CLIENT_NAME }) },
              { type: 'separator' as const },
              { role: 'services' as const, label: t('services') },
              { type: 'separator' as const },
              { role: 'hide' as const, label: t('hideClientName', { CLIENT_NAME }) },
              { role: 'hideOthers' as const, label: t('hideOthers') },
              { role: 'unhide' as const, label: t('showAll') },
              { type: 'separator' as const },
              { role: 'quit' as const, label: t('quitClientName', { CLIENT_NAME }) },
            ],
          },
        ]
      : []),
    {
      label: t('client'),
      submenu: [
        { label: t('showMainWindow'), click: showWindow },
        { label: t('quitApp'), click: () => app.quit() },
      ],
    },
    {
      role: 'editMenu',
      label: t('edit'),
      submenu: [
        { role: 'undo', label: t('undo') },
        { role: 'redo', label: t('redo') },
        { type: 'separator' },
        { role: 'cut', label: t('cut') },
        { role: 'copy', label: t('copy') },
        { role: 'paste', label: t('paste') },
        ...(process.platform === 'darwin'
          ? [
              { role: 'pasteAndMatchStyle' as const, label: t('pasteAndMatchStyle') },
              { role: 'delete' as const, label: t('delete') },
              { role: 'selectAll' as const, label: t('selectAll') },
              { type: 'separator' as const },
              {
                label: t('substitutions'),
                submenu: [
                  { role: 'showSubstitutions' as const, label: t('showSubstitutions') },
                  { type: 'separator' as const },
                  { role: 'toggleSmartQuotes' as const, label: t('smartQuotes') },
                  { role: 'toggleSmartDashes' as const, label: t('smartDashes') },
                  { role: 'toggleTextReplacement' as const, label: t('textReplacement') },
                ],
              },
              {
                label: t('speech'),
                submenu: [
                  { role: 'startSpeaking' as const, label: t('startSpeaking') },
                  { role: 'stopSpeaking' as const, label: t('stopSpeaking') },
                ],
              },
            ]
          : [
              { role: 'delete' as const, label: t('delete') },
              { type: 'separator' as const },
              { role: 'selectAll' as const, label: t('selectAll') },
            ]),
      ],
    },
    {
      label: t('view'),
      submenu: [
        { role: 'reload', label: t('reload') },
        { role: 'toggleDevTools', label: t('toggleDevTools') },
        { role: 'resetZoom', label: t('resetZoom') },
        { role: 'zoomIn', label: t('zoomIn') },
        { role: 'zoomOut', label: t('zoomOut') },
        { role: 'togglefullscreen', label: t('toggleFullscreen') },
      ],
    },
    {
      role: 'windowMenu',
      label: t('window'),
      submenu: [
        { role: 'minimize', label: t('minimize') },
        ...(process.platform === 'darwin'
          ? [
              { role: 'zoom' as const, label: t('zoom') },
              { type: 'separator' as const },
              { role: 'front' as const, label: t('front') },
            ]
          : [{ role: 'close' as const, label: t('close') }]),
      ],
    },
    {
      label: t('help'),
      submenu: [
        {
          label: t('checkForUpdates'),
          click: showUpdates,
        },
      ],
    },
  ]);
  // Windows keeps every command in the in-app options or tray. Removing the
  // native application menu avoids a second, visually unrelated top bar.
  Menu.setApplicationMenu(process.platform === 'win32' ? null : applicationMenu);
}
