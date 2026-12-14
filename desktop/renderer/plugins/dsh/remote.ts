import { t } from '../../locales/plugins';
import { Service, type Context } from '@deepseek-ai/cordis';
import type {
  InvocationDescriptor,
  TypertCodec,
  TypertRemoteContribution,
} from '@deepseek-ai/dsh-typert-protocol';
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings';
import type { DshCommand, DshConfigView } from '../../../shared/plugins/dsh';

type Reply<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };
type RemoteFace = Record<
  string,
  (...args: unknown[]) => Promise<Reply<unknown>> | ReturnType<LocalRemote['stream']>
>;

declare module '@deepseek-ai/cordis' {
  interface Context {
    remote: LocalRemote;
    'remote.commands': LocalRemote['commands'];
    'remote.settings': LocalRemote['settings'];
  }
}

/** Local authenticated Town transport for plugin-owned, explicitly decorated Remote methods. */
export class LocalRemote extends Service {
  readonly settings;
  readonly commands;
  private ownerContext: Context;
  private mounts = new Map<string, { face: RemoteFace; dispose: () => unknown }>();
  constructor(ctx: Context) {
    super(ctx, 'remote');
    this.ownerContext = ctx;
    this.settings = {
      describe: () =>
        this.call<{ namespaces: DshConfigView[]; writable: boolean; hasDocument: boolean }>(
          'settings',
          'describe',
          [],
        ),
      mutate: (...args: [string, readonly SettingsPathOp[], number?]) =>
        this.call<DshConfigView>('settings', 'mutate', args),
    };
    ctx.provide('remote.settings', this.settings);
    this.commands = {
      list: () => this.call<DshCommand[]>('commands', 'list', []),
      execute: (...args: [string, string, unknown[]]) =>
        this.call<{ kind: string; text?: string }>('commands', 'execute', args),
    };
    ctx.provide('remote.commands', this.commands);
  }
  async call<T = unknown>(
    service: string,
    method: string,
    args: unknown[],
    signal?: AbortSignal,
  ): Promise<Reply<T>> {
    const response = await fetch('/@town-dsh/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ service, method, args }),
      signal,
    });
    if (!response.ok) throw new Error(t('pluginRpcHttpStatus', { status: response.status }));
    return response.json();
  }
  stream(
    service: string,
    method: string,
    args: unknown[],
    codec?: TypertCodec,
    signal?: AbortSignal,
  ) {
    const controller = new AbortController();
    let disposed = false;
    const stop = () => {
      disposed = true;
      controller.abort();
      signal?.removeEventListener('abort', stop);
    };
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    const response = fetch('/@town-dsh/rpc', {
      method: 'POST',
      body: JSON.stringify({ service, method, args }),
      signal: controller.signal,
    });
    void response.catch(() => {});
    const decode = (line: string) => {
      const result: Reply<unknown> = JSON.parse(line);
      if (!result.ok) throw new Error(result.error?.message || t('pluginStreamFailed'));
      return codec && 'create' in codec
        ? (codec.create().parse(result.value) ?? result.value)
        : result.value;
    };
    const iterator = (async function* () {
      try {
        const incoming = await response;
        if (!incoming.ok || !incoming.body)
          throw new Error(t('pluginStreamHttpStatus', { status: incoming.status }));
        const reader = incoming.body.getReader(),
          decoder = new TextDecoder();
        let buffered = '';
        try {
          for (;;) {
            const chunk = await reader.read();
            buffered += decoder.decode(chunk.value, { stream: !chunk.done });
            const lines = buffered.split('\n');
            buffered = lines.pop()!;
            for (const line of lines) if (line.trim()) yield decode(line);
            if (chunk.done) {
              if (buffered.trim()) yield decode(buffered);
              break;
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      } catch (error) {
        if (!disposed) throw error;
      } finally {
        controller.abort();
        signal?.removeEventListener('abort', stop);
      }
    })();
    return {
      [Symbol.asyncIterator]: () => iterator,
      dispose: stop,
      end() {},
      send() {
        throw new Error(t('remoteUplinkUnsupported'));
      },
    };
  }
  async $mount(contribution: Pick<TypertRemoteContribution, 'descriptors'>) {
    if (!Array.isArray(contribution.descriptors)) throw new Error(t('missingDescriptors'));
    const releases: (() => void)[] = [];
    try {
      const groups: Record<string, InvocationDescriptor[]> = Object.create(null);
      for (const d of contribution.descriptors) (groups[d.namespace] ??= []).push(d);
      for (const [namespace, descriptors] of Object.entries(groups)) {
        let mounted = this.mounts.get(namespace);
        if (!mounted && (!namespace || namespace in this))
          throw new Error(t('namespaceConflict', { namespace }));
        const face: RemoteFace = mounted?.face ?? Object.create(null);
        const methods = new Set<string>();
        // Validate the entire contribution before publishing any of its methods.
        for (const d of descriptors) {
          if (d.uplink) throw new Error(t('remoteUplinkUnsupported'));
          if (d.invocation?.kind !== 'direct')
            throw new Error(t('remoteScopeUnavailable', { kind: d.invocation?.kind }));
          if (!d.method || methods.has(d.method) || d.method in face)
            throw new Error(t('remoteMethodConflict', { namespace, method: d.method }));
          methods.add(d.method);
        }
        const abort = new AbortController();
        for (const d of descriptors) {
          const check = (args: unknown[]) => {
            if (abort.signal.aborted)
              throw new Error(t('remoteMethodUnloaded', { namespace, method: d.method }));
            for (const [i, { codec }] of d.parameters.entries())
              if (codec && 'create' in codec) codec.create().parse(args[i]);
          };
          face[d.method] =
            d.mode === 'stream'
              ? (...args: unknown[]) => {
                  check(args);
                  return this.stream(d.service, d.method, args, d.result, abort.signal);
                }
              : async (...args: unknown[]) => {
                  check(args);
                  const result = await this.call(d.service, d.method, args, abort.signal);
                  if (result.ok && d.result && 'create' in d.result)
                    d.result.create().parse(result.value);
                  return result;
                };
        }
        if (!mounted) {
          try {
            // The namespace belongs to the transport, not its first caller.
            // Otherwise unloading that caller also removes surviving peers.
            const dispose = this.ownerContext.reflect.provide('remote.' + namespace, face);
            mounted = { face, dispose };
            this.mounts.set(namespace, mounted);
            Object.defineProperty(this, namespace, { value: face, configurable: true });
          } catch (error) {
            abort.abort();
            throw error;
          }
        }
        const handle = mounted;
        releases.push(() => {
          abort.abort();
          for (const method of methods) delete face[method];
          if (!Object.keys(face).length) {
            void handle.dispose();
            this.mounts.delete(namespace);
            Reflect.deleteProperty(this, namespace);
          }
        });
      }
    } catch (error) {
      for (const release of releases.reverse()) release();
      throw error;
    }
    let disposed = false;
    return this.ctx.effect(() => () => {
      if (disposed) return;
      disposed = true;
      for (const release of releases.reverse()) release();
    });
  }
  $on(event: string, listener: (...args: unknown[]) => void) {
    const stream = new EventSource('/@town-dsh/events?event=' + encodeURIComponent(event));
    stream.onmessage = (message) => {
      try {
        listener(...JSON.parse(message.data));
      } catch (error) {
        console.error(error);
      }
    };
    return this.ctx.effect(() => () => stream.close());
  }
}
