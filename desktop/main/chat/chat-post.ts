import { net } from 'electron';
import { Readable } from 'node:stream';

// Chromium can replay a buffered POST on a fresh socket when the reused one
// closes before headers. A streaming upload cannot be rewound for that retry.
export function postChatStream(
  url: string,
  body: string,
  { headers, signal }: RequestInit,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const request = net.request({ url, method: 'POST', redirect: 'error', credentials: 'omit' });
    request.chunkedEncoding = true;
    new Headers(headers).forEach((value, key) => request.setHeader(key, value));
    let incoming: Readable | undefined;
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const fail = (error: Error) => {
      cleanup();
      if (incoming) incoming.destroy(error);
      else reject(error);
    };
    const abort = () => {
      fail(signal!.reason);
      request.abort();
    };
    signal?.addEventListener('abort', abort, { once: true });
    request.on('error', fail);
    request.once('response', (response) => {
      // Electron's IncomingMessage is a Node Readable at runtime.
      incoming = response as typeof response & Readable;
      incoming.once('close', cleanup);
      const status = response.statusCode;
      const headers = new Headers();
      for (const [key, values] of Object.entries(response.headers)) {
        for (const value of Array.isArray(values) ? values : [values])
          if (value !== undefined) headers.append(key, value);
      }
      if ([204, 205, 304].includes(status)) {
        incoming.resume();
        resolve(new Response(null, { status, headers }));
        return;
      }
      const stream = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
      resolve(new Response(stream, { status, headers }));
    });
    request.end(body);
  });
}
