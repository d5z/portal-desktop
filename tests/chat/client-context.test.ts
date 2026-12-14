import { expect, it, vi } from 'vitest';
import { ClientContextReader } from '../../desktop/main/chat/client-context';
import { chatCacheScope } from '../../desktop/shared/chat/history';
import { t } from '../../desktop/main/locales/chat';

const executeJavaScript = vi.fn();
vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = {
      setWindowOpenHandler() {},
      on() {},
      mainFrame: { frames: [{ url: 'beings://chat/client-context.html', executeJavaScript }] },
    };
    async loadURL() {}
  },
}));

const endpoint = 'https://fixture.test/being';

it('keeps the legacy cache until Home links this Being to an account', () => {
  expect(chatCacheScope(endpoint)).toBe(endpoint);
  expect(chatCacheScope(endpoint, { desktopAccess: 'legacy', accountId: 'a:b' })).toBe(endpoint);
  expect(chatCacheScope(endpoint, { desktopAccess: 'linked', accountId: 'a:b' })).toBe(
    'loom:a%3Ab:' + encodeURIComponent(endpoint),
  );
});

it.each(['context', 'scenes'])(
  'discards @%s if accounts switch during a read at the same endpoint',
  async (verb) => {
    let accountId = 'alice';
    const reader = new ClientContextReader('beings://desktop/', (id) =>
      chatCacheScope(id, { desktopAccess: 'linked', accountId }),
    );
    executeJavaScript.mockImplementationOnce(async (script: string) => {
      expect(script).toContain(JSON.stringify('loom:alice:' + encodeURIComponent(endpoint)));
      accountId = 'bob';
      return 'Alice 的历史';
    });
    await expect(reader.execute({ endpoint, verb, args: '' })).rejects.toThrow(
      t('connectionChanged'),
    );
  },
);
