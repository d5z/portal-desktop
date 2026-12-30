import { HOME_CHAT_PATH, HOME_CHAT_SCENE_HEADER } from '../../shared/home/api';
import { HOME_CHAT_PROXY_ENABLED } from '../../shared/environment';
import { homeChatMethods as sharedChatMethods } from '../../shared/home/onboarding';
import { queuedMessageRef } from '../../shared/chat/content';
import { fitsInlineGuide } from '../../shared/chat/guide';
import { HomeError } from './protocol';
import { HomeSessionExpired, type HomeClient } from './client';

// Desktop preflight and dispatch share this table. Web uses its own deployment policy.
export const homeChatMethods: Record<string, string> = HOME_CHAT_PROXY_ENABLED
  ? sharedChatMethods
  : {};
export class HomeChat {
  private readonly requests = new Set<AbortController>();
  constructor(
    private readonly client: HomeClient,
    private readonly identityChanged: () => void,
    private readonly active: () => boolean,
    private readonly profileId: () => string,
  ) {}

  abortAll() {
    for (const request of this.requests) request.abort();
    this.requests.clear();
  }

  async handle(request: Request, shellOrigin = 'beings://desktop'): Promise<Response> {
    const url = new URL(request.url);
    const route = url.pathname.slice(HOME_CHAT_PATH.length);
    const method = homeChatMethods[route];
    if (!method || method !== request.method)
      return new Response(null, { status: method ? 405 : 404 });
    const origin = request.headers.get('Origin');
    if (origin && origin !== 'beings://chat' && origin !== shellOrigin)
      return new Response(null, { status: 403 });
    const session = this.client.sessionVersion;
    if (!this.active()) return new Response(null, { status: 401 });
    if (request.headers.get('X-Home-Session') !== String(session)) {
      return Response.json({ error: 'home_session_changed' }, { status: 409 });
    }

    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, request.signal]);
    const current = () => session === this.client.sessionVersion;
    this.requests.add(controller);
    const cleanup = () => this.requests.delete(controller);
    try {
      const chat = route === '/api/chat/stream';
      const sceneId =
        chat || route === '/api/history' ? `being-home-${this.profileId()}` : undefined;
      const input = chat ? await request.json().catch(() => null) : undefined;
      let body = !chat && method === 'POST' ? await request.text() : undefined;
      if (!current()) {
        cleanup();
        return Response.json({ error: 'home_session_changed' }, { status: 409 });
      }
      if (chat) {
        const guide = input?.scene_meta?.guide;
        const ref = input?.scene_meta?.client_ref;
        if (
          typeof input?.message !== 'string' ||
          (guide !== undefined && (typeof guide !== 'string' || !fitsInlineGuide(guide)))
        ) {
          cleanup();
          return Response.json({ error: 'invalid_chat_request' }, { status: 400 });
        }
        body = JSON.stringify({
          ...input,
          scene_id: sceneId,
          scene_meta: {
            client: 'being-home/0.1.0',
            scene_label: 'Being Home',
            guide,
            ...(typeof ref === 'string' && queuedMessageRef.test(ref) && { client_ref: ref }),
          },
        });
      }
      const response = await this.client.request<Response>(
        url.pathname + url.search,
        {
          method,
          signal,
          body,
          headers: {
            Accept: request.headers.get('Accept') || '*/*',
            ...(body === undefined
              ? {}
              : { 'Content-Type': request.headers.get('Content-Type') || 'application/json' }),
          },
        },
        async (upstream) => {
          const headers = new Headers({ 'Cache-Control': 'no-store' });
          if (!chat && sceneId) headers.set(HOME_CHAT_SCENE_HEADER, encodeURIComponent(sceneId));
          const contentType = upstream.headers.get('Content-Type');
          if (contentType) headers.set('Content-Type', contentType);
          if (!upstream.body) {
            cleanup();
            return new Response(null, { status: upstream.status, headers });
          }

          const reader = upstream.body.getReader();
          const cancel = () => {
            void reader.cancel().catch(() => {});
            cleanup();
          };
          signal.addEventListener('abort', cancel, { once: true });
          const finish = () => {
            signal.removeEventListener('abort', cancel);
            cleanup();
          };
          return new Response(
            new ReadableStream({
              async pull(stream) {
                try {
                  const next = await reader.read();
                  signal.throwIfAborted();
                  if (!current()) {
                    cancel();
                    stream.error(new DOMException('Home session changed', 'AbortError'));
                    return;
                  }
                  if (next.done) {
                    finish();
                    stream.close();
                  } else stream.enqueue(next.value);
                } catch (error) {
                  finish();
                  stream.error(error);
                }
              },
              async cancel() {
                finish();
                controller.abort();
                await reader.cancel().catch(() => {});
              },
            }),
            { status: upstream.status, headers },
          );
        },
      );
      if (!response) cleanup();
      return response ?? new Response(null, { status: 204 });
    } catch (error) {
      const wasAborted = signal.aborted;
      controller.abort();
      cleanup();
      if (!current() || (error instanceof HomeError && [401, 403, 409].includes(error.status)))
        this.identityChanged();
      const expired =
        error instanceof HomeSessionExpired &&
        error.session === session &&
        this.client.sessionVersion === session + 1;
      if (error instanceof HomeError && error.response && (current() || expired)) {
        const contentType = error.response.headers.get('Content-Type');
        return new Response(error.response.body, {
          status: error.status,
          headers: contentType ? { 'Content-Type': contentType } : {},
        });
      }
      if (expired) return Response.json({ error: error.code }, { status: error.status });
      if (wasAborted || !current())
        return Response.json({ error: 'home_session_changed' }, { status: 409 });
      return Response.json(
        { error: 'home_chat_unavailable' },
        { status: error instanceof HomeError && error.status >= 400 ? error.status : 502 },
      );
    }
  }
}
