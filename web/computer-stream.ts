import { computerControl } from './computer-control';
import type { Server, IncomingMessage } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { browserBlocked } from '../desktop/shared/home/privacy';
import { desktopURL } from './desktop-ticket';
import type { webSettings } from './portal-server';

const maxFrame = 16 * 1024 * 1024;

// One upstream desktop session per authenticated tab. Never send the ticket,
// desktop cookie or arbitrary upstream URLs through the browser channel.
export function attachComputerStream(
  server: Server,
  { sites, accountBase }: ReturnType<typeof webSettings>,
) {
  if (!sites.length) return;
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 65536,
    perMessageDeflate: false,
  });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.endsWith('/api/v1/me/computer/preview')) return;
    const site = sites.find(
      (s) => s.host === req.headers.host && req.url === s.pathname + 'api/v1/me/computer/preview',
    );
    if (
      !site ||
      req.headers.origin !== site.origin ||
      !req.headers.cookie ||
      req.headers['sec-websocket-protocol']
    )
      return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (client) => {
      const controller = new AbortController();
      const timer = setTimeout(() => client.terminate(), 30000);
      client.on('error', () => client.terminate());
      client.once('close', () => {
        clearTimeout(timer);
        controller.abort();
      });
      client.once('message', (data, binary) => {
        if (binary) return client.terminate();
        void preview(req, site, accountBase, client, data.toString(), controller.signal, () =>
          clearTimeout(timer),
        ).catch(() => client.terminate());
      });
    });
  });
}

async function preview(
  req: IncomingMessage,
  site: URL,
  home: string,
  client: WebSocket,
  message: string,
  signal: AbortSignal,
  ready: () => void,
) {
  const { id, generation, profile, user } = JSON.parse(message);
  if (
    typeof id !== 'string' ||
    !/^[-\w]{1,128}$/.test(id) ||
    !Number.isSafeInteger(generation) ||
    typeof profile !== 'string' ||
    !profile ||
    typeof user !== 'string' ||
    !user ||
    /[\s,]/.test(user)
  )
    throw Error();
  const timeout = () => AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const headers = {
    'X-Being-Portal': site.href,
    'X-Being-Expected-User': user,
    Cookie: req.headers.cookie!,
    Origin: site.origin,
  };
  const endpoint = new URL('portal/api/v1/me/computer', home).href;
  async function verify() {
    const response = await fetch(endpoint, { headers, redirect: 'error', signal: timeout() });
    if (!response.ok) throw Error();
    const vm = await response.json();
    if (
      vm.id !== id ||
      vm.being_profile_id !== profile ||
      vm.generation !== generation ||
      vm.status !== 'running' ||
      browserBlocked(vm)
    )
      throw Error();
  }
  await verify();
  const ticket = await fetch(endpoint + '/desktop-ticket', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: '{}',
    redirect: 'error',
    signal: timeout(),
  });
  if (!ticket.ok) throw Error();
  const url = desktopURL(home, await ticket.json());
  if (!url) throw Error();
  await verify();
  const exchange = await fetch(url, { redirect: 'manual', signal: timeout() });
  await exchange.body?.cancel();
  const base = new URL('desktop/' + id + '/', home);
  const location = exchange.headers.get('location');
  if (
    ![302, 303].includes(exchange.status) ||
    !location ||
    new URL(location, base.origin).href !== base.href
  )
    throw Error();
  const cookie = exchange.headers.getSetCookie().find((v) => v.startsWith('bh_desktop='));
  const age = cookie?.match(/;\s*Max-Age=([^;]+)/i)?.[1];
  const expires =
    age === undefined
      ? Date.parse(cookie?.match(/;\s*Expires=([^;]+)/i)?.[1] ?? '')
      : Date.now() + Number(age) * 1000;
  if (
    !cookie ||
    !(expires > Date.now()) ||
    !/(?:^|;)\s*Secure(?:;|$)/i.test(cookie) ||
    !/(?:^|;)\s*HttpOnly(?:;|$)/i.test(cookie) ||
    !/;\s*SameSite=Strict(?:;|$)/i.test(cookie)
  )
    throw Error();
  const viewerHeaders = {
    Cookie: cookie.split(';')[0],
    Origin: base.origin,
    'Sec-Fetch-Site': 'same-origin',
  };
  async function read(route: 'state' | 'frame') {
    const response = await fetch(new URL('browser/' + route, base), {
      headers: { ...viewerHeaders, 'Sec-Fetch-Mode': 'cors' },
      redirect: 'error',
      signal: timeout(),
    });
    if (!response.ok) throw Error();
    return response;
  }
  // The VM can be ready before the desktop display starts producing frames.
  // Keep the same session while it warms up, bounded by the handshake timer.
  let state = await (await read('state')).json();
  while (state.ready === false || state.live_view?.available === false) {
    await delay(1000, undefined, { signal });
    if (Date.now() >= expires) throw Error();
    state = await (await read('state')).json();
  }
  if (state.ready !== true) throw Error();
  computerControl(client, base, viewerHeaders, signal);
  if (state.live_view === undefined) {
    client.on('message', (_, binary) => {
      if (binary) client.terminate();
    });
    while (!signal.aborted) {
      if (Date.now() >= expires) throw Error();
      const frame = await read('frame');
      if (!frame.headers.get('content-type')?.startsWith('image/jpeg')) throw Error();
      const bytes = await frame.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > maxFrame) throw Error();
      ready();
      if (!client.bufferedAmount) client.send(bytes);
      await delay(1000, undefined, { signal });
    }
    return;
  }
  if (state.live_view?.available !== true || state.live_view.protocol !== 'rfb') throw Error();
  signal.throwIfAborted();
  const stream = new URL('browser/stream', base);
  stream.protocol = stream.protocol === 'https:' ? 'wss:' : 'ws:';
  const upstream = new WebSocket(stream, {
    headers: viewerHeaders,
    perMessageDeflate: false,
    maxPayload: maxFrame,
    handshakeTimeout: 15000,
  });
  signal.addEventListener('abort', () => upstream.terminate(), { once: true });
  upstream.on('error', () => client.terminate());
  upstream.on('close', () => client.close());
  upstream.on('open', () => {
    ready();
    client.send('rfb');
    client.on('message', (data, binary) => {
      if (!binary) return;
      if (upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > 262144)
        return client.terminate();
      upstream.send(data);
    });
  });
  upstream.on('message', (data, binary) => {
    if (!binary || client.bufferedAmount > maxFrame) return client.terminate();
    client.send(data);
  });
}
