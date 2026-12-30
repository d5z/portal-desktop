import { afterEach, expect, it, vi } from 'vitest';
import { readFile } from '../../web/home';
import { portalConnection } from '../../web/portal';

const api = 'https://home.example.test/';
const connection = portalConnection(
  { api, base: api, home: api, issuer: api, clientId: 'fixture' },
  'user',
  { stage: 'ready', being: 'chat', name: 'example', version: '1', readAt: null },
  vi.fn(),
);
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['files', { files_enabled: false }],
  ['storage', { storage_enabled: false }],
  ['unavailable storage', { storage: { status: 'pending' } }],
  ['closed filesystem', { lifecycle: { filesystem: 'closed' } }],
  ['profile', { being: { id: 'other', being_id: 'chat' } }],
  ['Being', { being: { id: 'profile', being_id: 'other' } }],
  ['account', { user: { id: 'other' } }],
] as const)('refuses a change of %s before or during delivery reads', async (_name, patch) => {
  let revoked = false;
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const path = url.pathname + url.search;
    calls.push(path);
    expect(new Headers(init.headers).get('X-Being-Expected-User')).toBe('user');
    if (path === '/v1/me')
      return Response.json({
        user: { id: 'user' },
        being: { id: 'profile', being_id: 'chat' },
        files_enabled: true,
        storage_enabled: true,
        storage: { status: 'ready' },
        lifecycle: { filesystem: 'enabled' },
        ...(revoked && patch),
      });
    revoked = true;
    return new Response('private synthetic file');
  });
  const session = {};
  const open = () =>
    readFile(connection, 'north/note.txt', AbortSignal.timeout(3000), undefined, session);
  await expect(open()).rejects.toThrow();
  expect(calls).toEqual(['/v1/me', '/v1/me/files/content?path=north%2Fnote.txt', '/v1/me']);
  calls.length = 0;
  await expect(open()).rejects.toThrow();
  expect(calls).toEqual(['/v1/me']);
});
