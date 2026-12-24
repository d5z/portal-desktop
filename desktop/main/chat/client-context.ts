import { BrowserWindow } from 'electron';
import { t } from '../locales/chat';
import type { ClientCommandRequest } from '../../shared/capabilities/types';

export class ClientContextReader {
  private window?: BrowserWindow;
  private ready?: Promise<void>;

  constructor(
    private shellURL: string,
    private cacheScope: (endpoint: string) => string,
  ) {}

  private async frame() {
    if (!this.window || this.window.isDestroyed()) {
      const window = new BrowserWindow({
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          backgroundThrottling: false,
        },
      });
      this.window = window;
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event) => event.preventDefault());
      // The desktop conversation now owns its history in the shell origin.
      this.ready = window
        .loadURL(new URL('client-context-host.html', this.shellURL).href)
        .catch((error) => {
          window.destroy();
          throw error;
        });
    }
    const window = this.window;
    await this.ready;
    return window.webContents.mainFrame;
  }

  async hasSceneSends(scope: string, id: string): Promise<boolean> {
    const frame = await this.frame();
    const pending = await frame.executeJavaScript(
      `window.hasSceneSends(${JSON.stringify(scope)},${JSON.stringify(id)})`,
    );
    return pending !== false;
  }

  async execute(
    request: ClientCommandRequest & { scenes?: import('../../shared/chat/scenes').ChatScene[] },
  ): Promise<string> {
    const scope = this.cacheScope(request.endpoint);
    const frame = await this.frame();
    const result = await frame.executeJavaScript(
      `window.clientCommand(${[scope, request.verb, request.args, request.sceneId, request.scenes]
        .map((value) => JSON.stringify(value ?? null))
        .join(',')})`,
    );
    if (scope !== this.cacheScope(request.endpoint)) throw new Error(t('connectionChanged'));
    if (typeof result !== 'string') throw new Error('Invalid client history response');
    return result;
  }

  close() {
    this.window?.destroy();
    this.window = undefined;
    this.ready = undefined;
  }
}
