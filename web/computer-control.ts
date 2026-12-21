import type WebSocket from 'ws';
import type { BrowserState } from '../desktop/shared/home/viewer';
import { validateBrowserInput } from '../desktop/shared/home/browser-input';

// Control and input are scoped to this viewer's private Home cookie.
export function computerControl(
  client: WebSocket,
  base: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
) {
  let state: BrowserState | undefined;
  let until = 0;
  let pending = 0;
  let version = 0;
  let queue = Promise.resolve();
  let claimed = false;
  async function post(route: 'control' | 'action', body: unknown) {
    const response = await fetch(new URL('browser/' + route, base), {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error();
    return (await response.json()) as BrowserState;
  }
  async function release() {
    if (!claimed) return;
    await post('control', { action: 'release' });
    claimed = false;
  }
  signal.addEventListener(
    'abort',
    () => {
      version++;
      void queue.then(release).catch(() => {});
    },
    { once: true },
  );
  client.on('message', (raw, binary) => {
    if (binary) return;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return client.terminate();
    }
    const action = msg?.action;
    if (!['claim', 'renew', 'release', 'input'].includes(action) || pending >= 64)
      return client.terminate();
    if (action === 'release') version++;
    const current = version;
    pending++;
    queue = queue
      .then(async () => {
        if (signal.aborted || current !== version) return;
        if (action === 'release') {
          await release();
          state = undefined;
        } else if (action === 'input') {
          if (state?.can_control !== true || Date.now() >= until) throw Error();
          if (
            state.view_mode === 'native' &&
            (!Number.isSafeInteger(state.frame_width) || !Number.isSafeInteger(state.frame_height))
          )
            throw Error();
          const input = validateBrowserInput(msg.input, state, (k) => k);
          state = await post('action', input);
        } else {
          if (action === 'renew' && (!state?.can_control || Date.now() >= until)) throw Error();
          state = await post('control', { action });
          claimed = state.can_control === true;
          until = Date.now() + Math.min(120, Number(state.lease_remaining_seconds) || 0) * 1000;
        }
        if (signal.aborted || current !== version) return;
        const active = state?.can_control === true && Date.now() < until;
        if (action !== 'release' && !active) throw Error();
        client.send(
          JSON.stringify({
            action,
            active,
            view_mode: state?.view_mode,
            frame_width: state?.frame_width,
            frame_height: state?.frame_height,
          }),
        );
      })
      .catch(async () => {
        state = undefined;
        await release().catch(() => {});
        if (!signal.aborted) client.send(JSON.stringify({ action, active: false, error: true }));
      })
      .finally(() => {
        pending--;
      });
  });
}
