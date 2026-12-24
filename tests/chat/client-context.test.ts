import { deliveryScope } from '../../desktop/main/portal/service-record';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { parseConnection } from '../../desktop/main/chat/connection';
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
      mainFrame: { executeJavaScript },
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

it('separates direct delivery scopes and rejects stale frames before forwarding', async () => {
  const first = parseConnection(endpoint + '?token=first-credential');
  const other = parseConnection(endpoint + '?token=replacement-credential');
  const before = deliveryScope(first);
  expect(before).not.toContain(first.token);
  expect(before).not.toBe(endpoint);
  expect(before).not.toBe(deliveryScope(other));
  expect(before).not.toBe(deliveryScope({...first,relaySecret:'different'}));
  const homeAccountId = 'linked/account';
  expect(deliveryScope({...first,homeAccountId})).toBe(deliveryScope({...other,homeAccountId}));
  expect(deliveryScope({...first,homeAccountId})).not.toBe(deliveryScope({...first,homeAccountId:'another'}));
  const forward = vi.fn(async () => Response.json({}));
  const proxy = new ChatProxy(() => other, forward);
  for (const path of ['/api/chat/stream', '/api/attachment-messages']) {
    const response = await proxy.handle(new Request('beings://chat' + path, {
      method:'POST', headers:{'X-Portal-Delivery-Scope':before,'X-Portal-Being-Endpoint':endpoint}
    }));
    expect(response.status).toBe(409);
  }
  expect(forward).not.toHaveBeenCalled();
});
