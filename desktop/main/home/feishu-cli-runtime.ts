import { catalogCommand, entry } from '../../shared/home/feishu-cli-catalog';
import { execFile } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  readdir,
  lstat,
  rename,
  open,
  unlink,
} from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { scanAttachment } from './feishu-download';
import { t } from '../locales/home';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  configuredDownloadLimit,
  downloadExtensions,
  personalFileExtensions,
  personalUploadLimit,
  personalTools,
  safePersonalURL,
  validOperation,
  type PersonalTool,
  type PersonalOperation,
} from '../../shared/home/feishu-cli';
import { personalPermissions, personalScopes } from '../../shared/home/feishu-cli-scopes';

export class InvalidPersonalScope extends Error {}

export interface LocalGrant {
  owner: string;
  registering?: boolean;
  id: string;
  app: string;
  secret: string;
  account: string;
  device: string;
  url: string;
  interval: number;
  next: number;
  access: string;
  refresh: string;
  validUntil: number;
  expires: number;
  fullDefaults?: boolean;
  catalogDefaults?: boolean;
  openId?: string;
  enabled: PersonalTool[];
}
export const now = () => Math.floor(Date.now() / 1000);
// A large scope set can produce longer OAuth tokens than ordinary response fields.
const tokenLimit = 24 * 1024;
function field(value: unknown, limit = 8192) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /\p{Cc}/u.test(value))
    throw new Error();
  return value;
}
function duration(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > 315360000)
    throw new Error();
  return value;
}
async function authRequest(url: string, init: RequestInit, signal: AbortSignal) {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  const value = (await response.json()) as Record<string, unknown>;
  if (response.status < 500 && [99991677, 99991668, 99991663].includes(Number(value?.code)))
    throw new AccessExpired();
  if (
    !value ||
    typeof value !== 'object' ||
    (!response.ok && (response.status >= 500 || !value.error))
  )
    throw new Error();
  return value;
}
const registrationURL = 'https://accounts.feishu.cn/oauth/v1/app/registration';

export async function createApplication(owner: string, signal: AbortSignal): Promise<LocalGrant> {
  const reply = await authRequest(
    registrationURL,
    {
      method: 'POST',
      body: new URLSearchParams({
        action: 'begin',
        archetype: 'PersonalAgent',
        auth_method: 'client_secret',
        request_user_info: 'open_id tenant_brand',
      }),
    },
    signal,
  );
  if (reply.error) throw new Error();
  const url = new URL('https://open.feishu.cn/page/launcher');
  // Use only the user code. No redirect target, tenant scopes or bot subscriptions.
  const addons = gzipSync(JSON.stringify({ preset: false, ...personalPermissions }));
  url.search = new URLSearchParams({
    user_code: field(reply.user_code),
    from: 'sdk',
    source: 'node-sdk',
    tp: 'sdk',
    addons: addons.toString('base64url'),
    createOnly: 'true',
  }).toString();
  return challenge(owner, '', '', reply, url.href, true);
}

async function registrationStatus(g: LocalGrant, signal: AbortSignal): Promise<LocalGrant | null> {
  const data = await authRequest(
    registrationURL,
    {
      method: 'POST',
      body: new URLSearchParams({ action: 'poll', device_code: g.device }),
    },
    signal,
  );
  if (data.error === 'authorization_pending' || data.error === 'slow_down') {
    const interval = Math.min(60, g.interval + (data.error === 'slow_down' ? 5 : 0));
    return { ...g, next: now() + interval, interval };
  }
  if (
    ['invalid_grant', 'expired_token', 'access_denied', 'invalid_client'].includes(
      String(data.error),
    )
  )
    return null;
  if (data.error) throw new Error();
  const brand = (data.user_info as { tenant_brand?: string } | undefined)?.tenant_brand;
  if (brand && brand !== 'feishu') return null;
  const app = field(data.client_id);
  const secret = field(data.client_secret);
  if (!/^cli_[a-z0-9_]{2,76}$/i.test(app) || !/^[!-~]{8,512}$/.test(secret)) throw new Error();
  return { ...g, app, secret, registering: false, url: '', device: '', expires: now() + 3600 };
}

export function needsLogin(g: LocalGrant) {
  return !g.registering && !g.device && !!g.secret && !g.account && !g.access;
}

export async function begin(
  owner: string,
  app: string,
  secret: string,
  signal: AbortSignal,
): Promise<LocalGrant> {
  const reply = await authRequest(
    'https://accounts.feishu.cn/oauth/v1/device_authorization',
    {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(app + ':' + secret).toString('base64') },
      body: new URLSearchParams({ client_id: app, scope: personalScopes }),
    },
    signal,
  );
  if (reply.error === 'invalid_scope') throw new InvalidPersonalScope();
  const url = safePersonalURL(field(reply.verification_uri_complete));
  if (!url || reply.error) throw new Error();
  return challenge(owner, app, secret, reply, url, false);
}

function challenge(
  owner: string,
  app: string,
  secret: string,
  reply: Record<string, unknown>,
  url: string,
  registering: boolean,
): LocalGrant {
  const interval = Math.min(60, Math.max(2, duration(reply.interval ?? 5)));
  return {
    owner,
    id: randomUUID(),
    registering,
    app,
    secret,
    account: '',
    device: field(reply.device_code),
    url,
    interval,
    next: now() + interval,
    access: '',
    refresh: '',
    validUntil: 0,
    expires:
      now() +
      Math.min(
        duration(registering ? (reply.expire_in ?? reply.expires_in) : reply.expires_in),
        1800,
      ),
    fullDefaults: true,
    catalogDefaults: true,
    enabled: [...personalTools],
  };
}

// Null is a permanent rejection. A transport failure leaves the sealed grant untouched.
export async function renew(g: LocalGrant, signal: AbortSignal): Promise<LocalGrant | null> {
  const time = now();
  if (time >= g.expires) return null;
  if (g.device ? time < g.next : time + 60 < g.validUntil || (!g.refresh && time < g.validUntil))
    return g;
  if (g.registering) return registrationStatus(g, signal);
  if (!g.device && !g.refresh) return null;
  const form = new URLSearchParams({ client_id: g.app, client_secret: g.secret });
  form.set(
    'grant_type',
    g.device ? 'urn:ietf:params:oauth:grant-type:device_code' : 'refresh_token',
  );
  form.set(g.device ? 'device_code' : 'refresh_token', g.device || g.refresh);
  const response = await authRequest(
    'https://open.feishu.cn/open-apis/authen/v2/oauth/token',
    { method: 'POST', body: form },
    signal,
  );
  if (response.error) {
    if (
      g.device &&
      (response.error === 'authorization_pending' || response.error === 'slow_down')
    ) {
      const interval = Math.min(60, g.interval + (response.error === 'slow_down' ? 5 : 0));
      return { ...g, next: time + interval, interval };
    }
    if (
      ['invalid_client', 'invalid_grant', 'expired_token', 'access_denied'].includes(
        String(response.error),
      )
    )
      return null;
    throw new Error();
  }
  if (response.token_type && String(response.token_type).toLowerCase() !== 'bearer')
    throw new Error();
  const access = field(response.access_token, tokenLimit);
  const validUntil = time + duration(response.expires_in);
  const expires = response.refresh_token
    ? time +
      duration(
        response.refresh_token_expires_in ?? response.refresh_expires_in ?? response.expires_in,
      )
    : g.device
      ? validUntil
      : g.expires;
  return {
    ...g,
    device: '',
    url: '',
    access,
    validUntil,
    expires: Math.max(validUntil, expires),
    refresh: response.refresh_token ? field(response.refresh_token, tokenLimit) : g.refresh,
  };
}

export async function identify(g: LocalGrant, signal: AbortSignal): Promise<LocalGrant> {
  const { data } = await authRequest(
    'https://open.feishu.cn/open-apis/authen/v1/user_info',
    { headers: { Authorization: 'Bearer ' + g.access } },
    signal,
  );
  if (!data || typeof data !== 'object' || !('open_id' in data)) throw new Error();
  const id = field(data.open_id);
  return { ...g, openId: id, account: 'name' in data && data.name ? field(data.name) : id };
}

export class AccessExpired extends Error {}

export function expire(grant: LocalGrant): LocalGrant {
  return {
    ...grant,
    secret: '',
    device: '',
    access: '',
    refresh: '',
    url: '',
    account: '',
    expires: 0,
    validUntil: 0,
  };
}

function invalidToken(raw: string): boolean {
  try {
    const value = JSON.parse(raw);
    const code = value?.error?.code ?? value?.code;
    return [99991677, 99991668, 99991663].includes(Number(code));
  } catch {
    // Diagnostics may include private details. Never forward them to the renderer.
    return false;
  }
}

export function readResult(output: string): unknown {
  const value = JSON.parse(output);
  if (value?.ok === false && invalidToken(output)) throw new AccessExpired();
  if (value?.ok !== true || value.identity !== 'user' || value.data == null) throw new Error();
  // Feishu's calendar endpoints require 50 per page. The client exposes at most 20.
  for (const key of ['calendar_list', 'items']) {
    const list = value.data[key];
    if (!Array.isArray(list) || list.length <= 20) continue;
    list.length = 20;
    value.data.has_more = true;
    for (const cursor of ['page_token', 'next_page_token', 'sync_token', 'next_sync_token']) {
      delete value.data[cursor];
    }
  }
  return value.data;
}

export function command(
  op: PersonalOperation,
  id: string,
  openId?: string,
  transferClaimed = false,
) {
  if (!validOperation(op) || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error();
  let path: string;
  let params: object = { page_size: 20 };
  let body: string | undefined;
  switch (op.tool) {
    case 'cli':
      return catalogCommand(op, id, openId, transferClaimed);
    case 'list_chats':
      path = 'im/v1/chats';
      break;
    case 'list_messages':
      path = 'im/v1/messages';
      params = {
        container_id_type: 'chat',
        container_id: op.chat_id,
        page_size: 20,
        sort_type: 'ByCreateTimeDesc',
      };
      break;
    case 'create_document':
      path = 'docx/v1/documents';
      params = {};
      body = JSON.stringify({ title: op.title });
      break;
    case 'read_document':
      path = 'docx/v1/documents/' + op.document_id + '/raw_content';
      params = {};
      break;
    case 'list_calendars':
      path = 'calendar/v4/calendars';
      params = { page_size: 50 };
      break;
    case 'list_events':
    case 'create_event':
      path = 'calendar/v4/calendars/' + op.calendar_id + '/events';
      params = { page_size: 50 };
      if (op.tool === 'create_event') {
        params = { idempotency_key: id.replaceAll('-', '') };
        body = JSON.stringify({
          summary: op.title,
          start_time: { timestamp: String(op.start) },
          end_time: { timestamp: String(op.end) },
        });
      }
      break;
  }
  const args = [
    'api',
    body ? 'POST' : 'GET',
    '/open-apis/' + path,
    '--as',
    'user',
    '--json',
    '--params',
    JSON.stringify(params),
  ];
  if (body) args.push('--data', '-');
  return { args, body };
}
// File paths come exclusively from native owner dialogs. Neither the model
// nor the renderer can choose input paths, output directories or overwrite.

async function selectUpload(cwd: string, account: string, label: string) {
  const { dialog } = await import('electron');
  const picked = await dialog.showOpenDialog({
    title: ['Feishu', account, label]
      .join(' · ')
      .replace(/[\r\n\u202a-\u202e\u2066-\u2069]/g, ' ')
      .slice(0, 150),
    properties: ['openFile'],
    filters: [{ name: 'Feishu', extensions: personalFileExtensions }],
  });
  const path = picked.filePaths[0];
  if (picked.canceled || !path) throw new Error();
  const ext = extname(path).toLowerCase();
  const stat = await lstat(path);
  if (
    !personalFileExtensions.includes(ext.slice(1)) ||
    !stat.isFile() ||
    !stat.size ||
    stat.size > personalUploadLimit
  )
    throw new Error();
  const name = 'upload' + ext;
  const data = await readFile(path);
  if (data.length > personalUploadLimit) throw new Error();
  await writeFile(join(cwd, name), data, { flag: 'wx', mode: 0o600 });
  return name;
}
async function saveDownload(
  cwd: string,
  signal: AbortSignal,
  verify?: (saving?: boolean) => Promise<void>,
) {
  const { dialog } = await import('electron');
  const files = (await readdir(cwd, { withFileTypes: true })).filter((f) =>
    /^download(?:\.|$)/.test(f.name),
  );
  if (files.length !== 1 || !files[0].isFile()) throw new Error();
  const source = join(cwd, files[0].name);
  const stat = await lstat(source);
  if (!stat.isFile() || !stat.size || stat.nlink !== 1) throw new Error();
  const limit = configuredDownloadLimit(process.env.FEISHU_CLI_MAX_DOWNLOAD_MIB);
  if (stat.size > limit) return { download_error: 'limit' };
  const attachment = await scanAttachment(source, stat.size, signal);
  await verify?.();
  signal.throwIfAborted();
  const ext = extname(source).toLowerCase();
  // Keep only the verified original, never the CLI home. Returning the scan
  // must not depend on the user's save dialog or a successful filesystem copy.
  const destination = await mkdtemp(join(tmpdir(), 'being-feishu-save-'));
  const staging = join(destination, 'attachment');
  const cleanup = () =>
    rm(destination, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
  try {
    await rename(source, staging);
  } catch {
    await cleanup();
    return { attachment };
  }
  const expires = Date.now() + 150_000;
  const timeout = setTimeout(() => void cleanup(), 150_000);
  timeout.unref();
  void (async () => {
    const picked = await dialog.showSaveDialog({
      defaultPath: 'download' + (downloadExtensions.includes(ext.slice(1)) ? ext : '.bin'),
    });
    if (picked.canceled || !picked.filePath) return;
    // A staged copy has its own lifetime. Recheck the account, channel and
    // local authorization even if the original tool call has already ended.
    if (Date.now() >= expires) throw new Error();
    await verify?.(true);
    if (Date.now() >= expires) throw new Error();
    signal.throwIfAborted();
    const current = await lstat(staging);
    if (!current.isFile() || current.size !== stat.size || current.ino !== stat.ino)
      throw new Error();
    const output = await open(picked.filePath, 'wx', 0o600);
    try {
      const sourceStream = createReadStream(staging, { end: stat.size - 1 });
      const destStream = output.createWriteStream();
      await pipeline(sourceStream, destStream, { signal });
      if (destStream.bytesWritten !== stat.size) throw new Error();
    } catch (error) {
      await output.close().catch(() => undefined);
      await unlink(picked.filePath).catch(() => undefined);
      throw error;
    }
  })()
    .catch(() => {
      if (!signal.aborted) dialog.showErrorBox('Feishu', t('feishuAttachmentSaveFailed'));
    })
    .finally(() => {
      clearTimeout(timeout);
      void cleanup();
    });
  return { attachment };
}

export async function execute(
  bin: string,
  g: LocalGrant,
  op: PersonalOperation,
  id: string,
  signal: AbortSignal,
  verify?: (saving?: boolean) => Promise<void>,
  turnClaimed = false,
) {
  const policy = op.tool === 'cli' ? entry(op.command) : undefined;
  if (policy?.write && !turnClaimed) throw new Error();
  if (!g.enabled.includes(op.tool) || !g.access || g.device || !g.account || now() >= g.validUntil)
    throw new Error();
  if ((op.tool === 'list_events' || op.tool === 'create_event') && op.calendar_id === 'primary') {
    const data: unknown = await execute(bin, g, { tool: 'list_calendars' }, id, signal, verify);
    const items = (
      data as { calendar_list?: Array<{ role: string; type: string; calendar_id: string }> }
    )?.calendar_list;
    const calendars = items?.filter((c) => c.type === 'primary' && c.role === 'owner');
    if (calendars?.length !== 1 || !/^[-a-zA-Z0-9_@.]{1,160}$/.test(calendars[0].calendar_id))
      throw new Error();
    op = { ...op, calendar_id: calendars[0].calendar_id };
  }
  const grant =
    op.tool === 'cli' && op.command === 'task.tasks.create' && !g.openId
      ? await identify(g, signal)
      : g;
  const { args, body } = command(op, id, grant.openId, turnClaimed && !!policy?.transfer);
  const cwd = await mkdtemp(join(tmpdir(), 'being-feishu-'));
  try {
    if (policy?.transfer) {
      if (!turnClaimed || !policy.file_arg) throw new Error();
      const name =
        policy.transfer === 'upload'
          ? await selectUpload(cwd, g.account, policy.label)
          : 'download';
      args.push('--' + policy.file_arg + '=' + name);
    }
    await verify?.();
    signal.throwIfAborted();
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        bin,
        args,
        {
          cwd,
          signal,
          shell: false,
          windowsHide: true,
          timeout: policy?.transfer === 'download' ? 45000 : 25000,
          maxBuffer: 524288,
          encoding: 'utf8',
          env: {
            SystemRoot: process.env.SystemRoot,
            HOME: cwd,
            USERPROFILE: cwd,
            APPDATA: cwd,
            LOCALAPPDATA: cwd,
            TMP: cwd,
            TEMP: cwd,
            TMPDIR: cwd,
            LARKSUITE_CLI_CONFIG_DIR: cwd,
            LARKSUITE_CLI_APP_ID: g.app,
            LARKSUITE_CLI_USER_ACCESS_TOKEN: g.access,
            LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
            LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
          },
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve(stdout);
            return;
          }
          reject(invalidToken(stdout) || invalidToken(stderr) ? new AccessExpired() : new Error());
        },
      );
      child.stdin?.on('error', () => reject(new Error()));
      child.stdin?.end(body);
    });
    const data = readResult(output);
    if (policy?.transfer === 'download') {
      await verify?.();
      signal.throwIfAborted();
      return await saveDownload(cwd, signal, verify);
    }
    return data;
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 2 });
  }
}
