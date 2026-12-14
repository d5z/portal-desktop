import { t } from '../../locales/plugins';
import { type Context, Service, resolveConfig, type Fiber } from '@deepseek-ai/cordis';
import TimerService from '@deepseek-ai/cordis-plugin-timer';
import { isVolatile } from '@deepseek-ai/cosmokit';
import { redactSecrets } from '@deepseek-ai/dsh-settings';
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DshConfigView } from '../../../shared/plugins/dsh';
import { LocalCommands } from './commands';
import { isChatSceneActivityMap, type ChatSceneActivity } from '../../../shared/chat/activity';

type ConfigSchema = Parameters<typeof redactSecrets>[0];
type Fields = Record<string, unknown>;
declare module '@deepseek-ai/cordis' {
  interface Events {
    'settings/document-updated'(ns: string, revision: number): void;
    'town/activity'(activity: Record<string, ChatSceneActivity>): void;
    'session/event'(
      session: { header: { id: string; origin: 'town' } },
      event: { type: 'turn/end'; seq: number; data: { reason: { kind: 'completed' | 'error' } } },
    ): void;
  }
}

type Row = {
  owner: string;
  fiber: Fiber;
  schema?: ConfigSchema;
  base: unknown;
  revision: number;
  autoGenerate: boolean;
};
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const object = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
function merge(base: unknown, user: unknown): unknown {
  if (user === undefined) return base;
  if (!object(base) || !object(user)) return user;
  return Object.fromEntries(
    [...new Set([...Object.keys(base), ...Object.keys(user)])]
      .filter((key) => !forbidden.has(key))
      .map((key) => [key, merge(base[key], Object.hasOwn(user, key) ? user[key] : undefined)]),
  );
}
export async function installLocalServices(ctx: Context) {
  new TimerService(ctx);
  const commands = new LocalCommands(ctx);
  let activity: Record<string, ChatSceneActivity> = {},
    activitySeq = 0;
  ctx.provide('townActivity', { getSnapshot: () => ({ ...activity }) });
  const file = path.join(process.env.DSH_HOME!, 'config-forms.json');
  await mkdir(path.dirname(file), { recursive: true });
  const persisted: Record<string, { value: Fields; revision: number }> = await readFile(
    file,
    'utf8',
  )
    .then(JSON.parse)
    .catch((error) => {
      if (error.code === 'ENOENT') return {};
      throw error;
    });
  const rows = new Map<string, Row>();
  const presentationByFiber = new WeakMap<Fiber, boolean>();
  let pending: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = pending.then(fn);
    pending = result.catch(() => {});
    return result;
  };
  const unwrap = (input: unknown): unknown => {
    if (isVolatile(input)) return unwrap(input.get());
    if (Array.isArray(input)) return input.map(unwrap);
    if (!object(input)) return input;
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, unwrap(value)]));
  };
  const plainSchema = (schema?: ConfigSchema): unknown => {
    const data = schema?.toJSON?.() ?? { type: 'object', dict: {} };
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      if (object(node) && object(node.meta)) {
        delete node.meta.volatile;
        if (node.meta.role === 'secret') delete node.meta.default;
      }
      Object.values(node).forEach(walk);
    };
    walk(data);
    return data;
  };
  const view = (ns: string, row: Row): DshConfigView => {
    const safe = (value: unknown) =>
      row.schema ? redactSecrets(row.schema, unwrap(value)) : { value: unwrap(value), secrets: [] };
    const effective = safe(row.fiber.config);
    return {
      ns,
      owner: row.owner,
      autoGenerate: row.autoGenerate,
      schema: plainSchema(row.schema),
      value: effective.value,
      base: safe(row.base).value,
      user: safe(persisted[ns]?.value).value,
      revision: row.revision,
      applies: 'live',
      secrets: effective.secrets,
    };
  };
  const mutate = (ns: string, ops: unknown, expected?: number) =>
    serial(async () => {
      const row = rows.get(ns);
      if (!row) throw new Error(t('unknownNamespace', { ns }));
      if (expected !== undefined && expected !== row.revision) throw new Error('SETTINGS_CONFLICT');
      if (!Array.isArray(ops) || ops.length > 1000) throw new Error(t('invalidConfigAction'));
      let user = structuredClone(persisted[ns]?.value ?? {});
      for (const op of ops) {
        if (
          !object(op) ||
          (op.op !== 'set' && op.op !== 'unset') ||
          !Array.isArray(op.path) ||
          op.path.some((key: unknown) => typeof key !== 'string' || forbidden.has(key))
        )
          throw new Error(t('invalidConfigPath'));
        if (!op.path.length) {
          const root = op.op === 'set' ? op.value : {};
          if (!object(root)) throw new Error(t('invalidConfigRoot'));
          user = root;
          continue;
        }
        let target = user;
        for (const key of op.path.slice(0, -1)) {
          const child = target[key];
          target = child && typeof child === 'object' ? (child as Fields) : (target[key] = {});
        }
        const key = op.path.at(-1);
        if (op.op === 'set') target[key] = op.value;
        else if (Array.isArray(target) && /^(0|[1-9][0-9]*)$/.test(key))
          target.splice(Number(key), 1);
        else delete target[key];
      }
      const config = merge(row.base, user);
      resolveConfig(row.fiber.runtime!, config);
      const previous = persisted[ns];
      persisted[ns] = { value: user, revision: row.revision + 1 };
      try {
        await writeFile(file + '.tmp', JSON.stringify(persisted), { mode: 0o600 });
        await rename(file + '.tmp', file);
      } catch (error) {
        if (previous) persisted[ns] = previous;
        else delete persisted[ns];
        throw error;
      }
      row.revision++;
      row.fiber.update(config);
      await row.fiber.await();
      ctx.emit('settings/document-updated', ns, row.revision);
      return view(ns, row);
    });
  class Settings extends Service {
    constructor() {
      super(ctx, 'settings');
    }
    get writable() {
      return true;
    }
    get documentPath() {
      return file;
    }
    async prepareDocument() {
      return file;
    }
    describe() {
      return [...rows].map(([ns, row]) => view(ns, row));
    }
    configure(presentation: { auto?: boolean }, owner = this.ctx.fiber) {
      const row = [...rows.values()].find((r) => r.fiber === owner);
      if (!row) {
        presentationByFiber.set(owner, presentation.auto ?? true);
        return () => {
          presentationByFiber.delete(owner);
        };
      }
      const previous = row.autoGenerate;
      row.autoGenerate = presentation.auto ?? true;
      return () => {
        row.autoGenerate = previous;
      };
    }
    update(ns: string, patch: object, expected?: number) {
      return mutate(
        ns,
        Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value })),
        expected,
      );
    }
    replace(ns: string, value: object, expected?: number) {
      return mutate(ns, [{ op: 'set', path: [], value }], expected);
    }
    mutate = mutate;
  }
  const settings = new Settings();
  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> {
    if (pathname === '/@town-dsh/events') {
      const event = new URL(req.url!, 'http://localhost').searchParams.get('event');
      if (!event || event.length > 200) {
        res.writeHead(400).end();
        return true;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': ready\n\n');
      const off: () => void = ctx.events.on(event, (...args: unknown[]) =>
        res.write(`data: ${JSON.stringify(args)}\n\n`),
      );
      const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
      res.on('close', () => {
        clearInterval(heartbeat);
        off();
      });
      return true;
    }
    if (pathname !== '/@town-dsh/rpc') return false;
    res.setHeader('content-type', 'application/json');
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return true;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > 1024 * 1024) throw new Error(t('rpcLimit'));
        chunks.push(bytes);
      }
      // Decode once: an HTTP chunk may end in the middle of a UTF-8 character.
      const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!object(payload)) throw new Error(t('invalidRpc'));
      const { service: key, method, args: params = [] } = payload;
      if (
        typeof key !== 'string' ||
        typeof method !== 'string' ||
        forbidden.has(key) ||
        forbidden.has(method) ||
        !Array.isArray(params)
      )
        throw new Error(t('invalidRpc'));
      const args: unknown[] = params;
      let value: unknown;
      if (key === 'settings' && method === 'describe')
        value = { writable: true, hasDocument: true, namespaces: settings.describe() };
      else if (key === 'commands' && method === 'list') value = commands.list();
      else if (key === 'commands' && method === 'execute')
        value = await commands.execute(args[0], args[1], args[2]);
      else if (key === 'townActivity' && method === 'update') {
        const next = args[0];
        if (!isChatSceneActivityMap(next)) throw new Error(t('invalidScene'));
        for (const [id, status] of Object.entries(next)) {
          if (!activity[id] || activity[id] === status) continue;
          const kind =
            status === 'done'
              ? 'completed'
              : status === 'error' || status === 'timeout'
                ? 'error'
                : undefined;
          if (kind)
            ctx.emit(
              'session/event',
              { header: { id, origin: 'town' } },
              { type: 'turn/end', seq: ++activitySeq, data: { reason: { kind } } },
            );
        }
        activity = next;
        ctx.emit('town/activity', { ...activity });
        value = true;
      } else if (key === 'settings' && method === 'mutate') {
        const [ns, ops, expected] = args;
        if (typeof ns !== 'string' || (expected !== undefined && typeof expected !== 'number'))
          throw new Error(t('invalidRpc'));
        value = await mutate(ns, ops, expected);
      } else {
        const service: unknown = ctx.get(key);
        const marker =
          object(service) &&
          remoteMethods(service).find((m) => (m.exportName ?? m.method) === method);
        const invoke = marker && marker.invocation.kind === 'direct' && service[marker.method];
        if (!marker || typeof invoke !== 'function')
          throw new Error(t('remoteMethodMissing', { key, method }));
        value = await invoke.apply(service, args);
        if (marker.mode === 'stream') {
          res.setHeader('content-type', 'application/x-ndjson');
          const iterator = (value as AsyncIterable<unknown>)[Symbol.asyncIterator]();
          res.on('close', () => {
            void iterator.return?.();
          });
          for (;;) {
            const item = await iterator.next();
            if (item.done || res.destroyed) break;
            res.write(JSON.stringify({ ok: true, value: item.value }) + '\n');
          }
          res.end();
          return true;
        }
      }
      res.end(JSON.stringify({ ok: true, value }));
    } catch (error) {
      res.end(
        JSON.stringify({ ok: false, error: { code: 'TOWN_PLUGIN_RPC', message: String(error) } }),
      );
    }
    return true;
  }
  return {
    handle,
    config: (ns: string, base: unknown) => merge(base, persisted[ns]?.value),
    register(
      ns: string,
      fiber: Fiber,
      schema: NonNullable<Fiber['runtime']>['Config'],
      base: unknown,
      owner: string,
    ) {
      if (rows.has(ns)) throw new Error(t('namespaceConflict', { ns }));
      rows.set(ns, {
        owner,
        fiber,
        schema: schema as ConfigSchema | undefined,
        base,
        revision: persisted[ns]?.revision ?? 0,
        autoGenerate: presentationByFiber.get(fiber) ?? true,
      });
    },
  };
}
