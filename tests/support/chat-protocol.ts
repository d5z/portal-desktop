// Only a test Electron process can serve the synthetic standalone chat document.
import { protocol } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createLocalRequestHandler } from '../../desktop/main/app/protocol';

export function registerLocalProtocol(...args: Parameters<typeof createLocalRequestHandler>) {
  const handle = createLocalRequestHandler(...args);
  protocol.handle('beings', async (request) => {
    const url = new URL(request.url);
    if (
      url.hostname === 'chat' &&
      request.method === 'GET' &&
      (url.pathname === '/' || url.pathname === '/chat.js')
    ) {
      const script = url.pathname === '/chat.js';
      return new Response(await readFile(path.join(args[0], script ? 'chat.js' : 'chat.html')), {
        headers: { 'Content-Type': script ? 'text/javascript' : 'text/html; charset=utf-8' },
      });
    }
    return handle(request);
  });
}
