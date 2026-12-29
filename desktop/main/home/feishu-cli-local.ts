import { app, safeStorage } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  personalTools,
  type PersonalChange,
  type PersonalView,
} from '../../shared/home/feishu-cli';
import {
  AccessExpired,
  InvalidPersonalScope,
  expire,
  identify,
  begin,
  createApplication,
  needsLogin,
  execute,
  now,
  renew,
  type LocalGrant,
} from './feishu-cli-runtime';

const running = new Set<string>();
const digest = (values: string[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');

async function binary() {
  const paths = process.env.FEISHU_CLI_BIN
    ? [process.env.FEISHU_CLI_BIN]
    : process.platform === 'win32'
      ? [
          join(
            app.getPath('appData'),
            'npm',
            'node_modules',
            '@larksuite',
            'cli',
            'bin',
            'lark-cli.exe',
          ),
        ]
      : [
          '/usr/local/bin/lark-cli',
          '/opt/homebrew/bin/lark-cli',
          '/usr/bin/lark-cli',
          join(homedir(), '.local', 'bin', 'lark-cli'),
        ];
  for (const path of paths) {
    if (isAbsolute(path) && (await stat(path).catch(() => null))?.isFile()) return path;
  }
}

async function readGrant(path: string, owner: string) {
  try {
    const data = await readFile(path);
    const grant: LocalGrant = JSON.parse(safeStorage.decryptString(data));
    if (grant.owner !== owner) return;
    if (!grant.fullDefaults) {
      grant.enabled = [...personalTools];
      grant.fullDefaults = true;
    }
    if (!grant.catalogDefaults) {
      if (!grant.enabled.includes('cli')) grant.enabled.push('cli');
      grant.catalogDefaults = true;
    }
    return grant;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

async function save(directory: string, path: string, grant: LocalGrant, check: () => void) {
  const sealed = safeStorage.encryptString(JSON.stringify(grant));
  const temp = join(directory, randomUUID() + '.tmp');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(temp, sealed, { flag: 'wx', mode: 0o600 });
    check();
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export async function localPersonal(
  endpoint: string,
  account: string,
  home: PersonalView,
  change: PersonalChange | undefined,
  signal: AbortSignal,
  current: () => void,
  verify: () => Promise<void>,
  turnClaimed = false,
): Promise<Response> {
  const error = (code: string, status = 409) => Response.json({ error: code }, { status });
  const check = () => {
    signal.throwIfAborted();
    current();
  };
  const { binding, being_id } = home;
  if (
    !endpoint ||
    !account ||
    !being_id ||
    !/^[a-f0-9]{64}$/.test(binding) ||
    (change && (change.binding !== binding || change.expected_being_id !== being_id))
  )
    return error('feishu_cli_changed');
  const directory = join(app.getPath('userData'), 'feishu-personal');
  const key = digest([endpoint, account, being_id]);
  const owner = digest([key, binding]);
  const path = join(directory, key + '.enc');
  // GET reads the last atomically saved grant. It must not block card offers.
  if (change && running.has(key)) return error('feishu_cli_busy');
  if (change) running.add(key);
  try {
    const secure =
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
    const bin = secure ? await binary() : undefined;
    let g = secure ? await readGrant(path, owner) : undefined;
    const action = change?.action;
    let result: unknown = null;
    check();
    if (action && 'disconnect' in action) {
      if (!g || g.id !== action.disconnect.connection_id) return error('feishu_cli_changed');
      await unlink(path);
      g = undefined;
    } else if (action) {
      if (!bin) return error('feishu_cli_unavailable', 503);
      if ('begin' in action || 'create' in action) {
        if (g) return error('feishu_cli_changed');
        g =
          'create' in action
            ? await createApplication(owner, signal)
            : await begin(owner, action.begin.app_id, action.begin.app_secret, signal);
      } else if ('authorize' in action) {
        if (!g || !needsLogin(g) || g.id !== action.authorize.connection_id || g.expires <= now())
          return error('feishu_cli_changed');
        g = { ...(await begin(owner, g.app, g.secret, signal)), id: g.id };
      } else {
        if (!g) return error('feishu_cli_changed');
        if ('toggle' in action) {
          const { tool, enabled, connection_id } = action.toggle;
          if (connection_id !== g.id || !g.account || g.device || g.expires <= now())
            return error('feishu_cli_changed');
          g.enabled = g.enabled.filter((t) => t !== tool);
          if (enabled) g.enabled.push(tool);
        } else if ('poll' in action || 'run' in action) {
          if ('poll' in action) {
            if (g.account || needsLogin(g) || action.poll.connection_id !== g.id)
              return error('feishu_cli_changed');
          } else if (
            !g.account ||
            g.device ||
            action.run.connection_id !== g.id ||
            !g.enabled.includes(action.run.arguments.tool)
          )
            return error('access_denied', 403);
          try {
            g = (await renew(g, signal)) ?? expire(g);
          } catch (error) {
            if (!(error instanceof AccessExpired)) throw error;
            g = expire(g);
          }
        } else return error('invalid_request', 400);
      }
      check();
      await save(directory, path, g, check);
      if (!g.device && !g.account && !needsLogin(g) && g.expires > now()) {
        try {
          g = await identify(g, signal);
        } catch (error) {
          if (!(error instanceof AccessExpired)) throw error;
          g = expire(g);
        }
        check();
        await save(directory, path, g, check);
      }
      if ('run' in action && g.expires > now()) {
        await verify();
        check();
        try {
          result = await execute(
            bin,
            g,
            action.run.arguments,
            action.run.operation_id,
            signal,
            async () => {
              await verify();
              check();
            },
            turnClaimed,
          );
        } catch (error) {
          if (!(error instanceof AccessExpired)) throw error;
          g = expire(g);
          await save(directory, path, g, check);
        }
      }
    }
    if (change) await verify();
    check();
    const state = !bin
      ? 'unavailable'
      : !g
        ? 'not_connected'
        : g.expires <= now()
          ? 'expired'
          : g.registering
            ? 'creating'
            : needsLogin(g)
              ? 'app_ready'
              : g.device || !g.account
                ? 'pending'
                : 'connected';
    const view: PersonalView = {
      binding,
      being_id,
      state,
      connection_id: g?.id ?? null,
      app_id: g?.app || null,
      account: state === 'connected' && g ? g.account : null,
      enabled: state === 'connected' && g ? g.enabled : [],
      interval: (state === 'pending' || state === 'creating') && g ? g.interval : null,
      verification_url:
        (state === 'pending' || state === 'creating') && g && action ? g.url || null : null,
      pending: home.pending,
      result,
    };
    return Response.json(view, { headers: { 'Cache-Control': 'no-store' } });
  } catch (reason) {
    check();
    if (reason instanceof InvalidPersonalScope) return error('feishu_cli_invalid_scope', 400);
    return error('feishu_cli_upstream', 502);
  } finally {
    if (change) running.delete(key);
  }
}
