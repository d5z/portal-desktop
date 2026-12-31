import { validCatalogOperation, type CatalogOperation } from './feishu-cli-catalog';
export const personalPath = '/v1/me/feishu-cli';
// Desktop-only resource. This path is never sent to Home.
export const localPersonalPath = '/v1/me/feishu-cli-local';
export const personalFileExtensions = [
  'csv',
  'txt',
  'md',
  'docx',
  'xlsx',
  'pptx',
  'pdf',
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
];
export const personalUploadLimit = 384 * 1024;
export const personalDownloadLimit = 128 * 1024 * 1024;
export function configuredDownloadLimit(value = '32') {
  const mib = Number(value);
  if (!/^[1-9][0-9]{0,2}$/.test(value) || mib * 1024 * 1024 > personalDownloadLimit)
    throw new Error('Invalid FEISHU_CLI_MAX_DOWNLOAD_MIB');
  return mib * 1024 * 1024;
}

export const downloadExtensions = [...personalFileExtensions, 'log', 'json', 'jsonl', 'tsv'];
export const personalTools = [
  'list_chats',
  'list_messages',
  'read_document',
  'list_calendars',
  'list_events',
  'create_event',
  'create_document',
  'cli',
] as const;
export type PersonalTool = (typeof personalTools)[number];
export type PersonalOperation =
  | CatalogOperation
  | { tool: 'list_chats' | 'list_calendars' }
  | { tool: 'list_messages'; chat_id: string }
  | { tool: 'create_document'; title: string }
  | { tool: 'read_document'; document_id: string }
  | { tool: 'list_events'; calendar_id: string }
  | { tool: 'create_event'; calendar_id: string; title: string; start: number; end: number };
export type Proposal = {
  request_id: string;
  arguments: PersonalOperation | null;
  mode?: 'auto' | 'cloud' | 'local';
  stage?: 'being' | 'bot_run' | 'bot_offer' | 'turn_run' | 'turn_review' | 'turn_file';
  channel_id?: string | null;
  connection_id?: string | null;
};
type LocalStep = { request_id: string; channel_id: string; connection_id: string };
const personalStates = [
  'not_connected',
  'unavailable',
  'creating',
  'app_ready',
  'pending',
  'connected',
  'expired',
] as const;
export interface PersonalView {
  being_id: string;
  binding: string;
  local_cli?: 'missing' | 'storage' | 'path' | 'unsupported';
  state: (typeof personalStates)[number];
  bot_app_id?: string | null;
  bot_channel_id?: string | null;
  connection_id: string | null;
  app_id: string | null;
  account: string | null;
  enabled: PersonalTool[];
  verification_url: string | null;
  interval: number | null;
  pending: Proposal[];
  result: unknown;
}
type Connection = { connection_id: string };
export type PersonalAction =
  | { install: Record<string, never> }
  | { create: Record<string, never> }
  | { authorize: Connection }
  | { reuse_bot: { app_id: string; channel_id: string } }
  | { begin: { app_id: string; app_secret: string } }
  | { poll: Connection }
  | { disconnect: Connection }
  | { toggle: Connection & { tool: PersonalTool; enabled: boolean } }
  | {
      run: Connection & {
        operation_id: string;
        arguments: PersonalOperation;
        channel_id?: string;
        deadline?: number;
      };
    }
  | { present: { reference: string } }
  | { turn_online: Connection }
  | { local_offline: Connection }
  | {
      turn_review: Connection & {
        request_id: string;
        approve: boolean;
        upload?: { extension: string; content: string };
      };
    }
  | { take_file: { request_id: string } }
  | { turn_claim: { request_id: string; connection_id: string } }
  | {
      turn_finish: { request_id: string; connection_id: string } & (
        | { status: 'completed'; result: Record<string, unknown> }
        | { status: 'busy' | 'failed' | 'unknown' }
      );
    }
  | { local_offer: LocalStep & { app_id: string } }
  | { local_claim: LocalStep }
  | { local_finish: LocalStep & { summary: string } }
  | { claim: { request_id: string } }
  | { reject: { request_id: string } }
  | { share: { request_id: string; result: unknown } };
export type PersonalChange = { binding: string; expected_being_id: string; action: PersonalAction };

export function safePersonalURL(input: string) {
  try {
    const url = new URL(input);
    if (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      ['accounts.feishu.cn', 'passport.feishu.cn', 'open.feishu.cn'].includes(url.hostname)
    )
      return url.href;
  } catch {
    /* Ignore malformed responses. */
  }
  return undefined;
}

export const isPersonalId = (x: unknown): x is string =>
  typeof x === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const uuid = isPersonalId;
// The status endpoint omits some optional fields until authorization starts.
export function validPersonalView(view: PersonalView) {
  return (
    typeof view?.being_id === 'string' &&
    !!view.being_id &&
    typeof view.binding === 'string' &&
    /^[a-f0-9]{64}$/.test(view.binding) &&
    personalStates.includes(view.state) &&
    (view.local_cli === undefined ||
      ['missing', 'storage', 'path', 'unsupported'].includes(view.local_cli)) &&
    (view.state === 'not_connected' || view.state === 'unavailable' || uuid(view.connection_id)) &&
    (view.account == null || typeof view.account === 'string') &&
    (view.app_id == null || typeof view.app_id === 'string') &&
    (view.bot_app_id == null || typeof view.bot_app_id === 'string') &&
    (view.verification_url == null || typeof view.verification_url === 'string') &&
    (view.interval == null || Number.isFinite(view.interval)) &&
    Array.isArray(view.enabled) &&
    Array.isArray(view.pending)
  );
}
function shape(value: unknown, keys: string): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(' ') === keys
  );
}

function validTitle(title: unknown) {
  return (
    typeof title === 'string' &&
    !!title.trim() &&
    new TextEncoder().encode(title).length <= 240 &&
    !/\p{Cc}/u.test(title)
  );
}

export function validOperation(input: unknown): input is PersonalOperation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const op = input as Record<string, unknown>;
  switch (op.tool) {
    case 'cli':
      return validCatalogOperation(op);
    case 'list_chats':
    case 'list_calendars':
      return shape(op, 'tool');
    case 'list_messages':
      return (
        shape(op, 'chat_id tool') &&
        typeof op.chat_id === 'string' &&
        /^oc_[a-z0-9_-]{1,157}$/i.test(op.chat_id)
      );
    case 'create_document':
      return shape(op, 'title tool') && validTitle(op.title);
    case 'read_document':
      return (
        shape(op, 'document_id tool') &&
        typeof op.document_id === 'string' &&
        /^[a-z0-9][a-z0-9_-]{0,159}$/i.test(op.document_id)
      );
    case 'list_events':
    case 'create_event': {
      if (
        !('calendar_id' in op) ||
        typeof op.calendar_id !== 'string' ||
        !/^[a-z0-9][a-z0-9@._-]{0,159}$/i.test(op.calendar_id)
      )
        return false;
      if (op.tool === 'list_events') return shape(op, 'calendar_id tool');
      return (
        shape(op, 'calendar_id end start title tool') &&
        validTitle(op.title) &&
        typeof op.start === 'number' &&
        typeof op.end === 'number' &&
        Number.isSafeInteger(op.start) &&
        Number.isSafeInteger(op.end) &&
        op.start > 0 &&
        op.end > op.start &&
        op.end < 4102444800
      );
    }
    default:
      return false;
  }
}
export function validPersonalChange(value: unknown, local = false): value is PersonalChange {
  if (
    !shape(value, 'action binding expected_being_id') ||
    typeof value.expected_being_id !== 'string' ||
    !value.expected_being_id ||
    typeof value.binding !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.binding)
  )
    return false;
  const a = value.action;
  if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).length !== 1) return false;
  const [key, data] = Object.entries(a)[0];
  switch (key) {
    case 'install':
      return local && shape(data, '');
    case 'create':
      return shape(data, '');
    case 'reuse_bot':
      return (
        !local &&
        shape(data, 'app_id channel_id') &&
        uuid(data.channel_id) &&
        typeof data.app_id === 'string' &&
        /^cli_[a-z0-9_]{2,76}$/i.test(data.app_id)
      );
    case 'begin':
      return (
        shape(data, 'app_id app_secret') &&
        typeof data.app_id === 'string' &&
        /^cli_[a-z0-9_]{2,76}$/i.test(data.app_id) &&
        typeof data.app_secret === 'string' &&
        /^[!-~]{8,512}$/.test(data.app_secret)
      );
    case 'authorize':
    case 'disconnect':
    case 'poll':
      return shape(data, 'connection_id') && uuid(data.connection_id);
    case 'toggle':
      return (
        shape(data, 'connection_id enabled tool') &&
        uuid(data.connection_id) &&
        personalTools.includes(data.tool as PersonalTool) &&
        typeof data.enabled === 'boolean'
      );
    case 'present':
      return (
        !local &&
        shape(data, 'reference') &&
        (isPersonalId(data.reference) || validPersonalReference(data.reference))
      );
    case 'run':
      return (
        (shape(data, 'arguments connection_id operation_id') ||
          (local &&
            shape(data, 'arguments connection_id deadline operation_id') &&
            Number.isSafeInteger(data.deadline)) ||
          (local &&
            shape(data, 'arguments channel_id connection_id deadline operation_id') &&
            uuid(data.channel_id) &&
            Number.isSafeInteger(data.deadline))) &&
        uuid(data.connection_id) &&
        uuid(data.operation_id) &&
        validOperation(data.arguments)
      );
    case 'local_offline':
    case 'turn_online':
      return !local && shape(data, 'connection_id') && uuid(data.connection_id);
    case 'turn_review':
      return (
        !local &&
        ((shape(data, 'approve connection_id request_id') && data.approve === false) ||
          (shape(data, 'approve connection_id request_id upload') &&
            data.approve === true &&
            shape(data.upload, 'content extension') &&
            typeof data.upload.content === 'string' &&
            /^[a-zA-Z0-9+/]+={0,2}$/.test(data.upload.content) &&
            data.upload.content.length <= Math.ceil(personalUploadLimit / 3) * 4 &&
            typeof data.upload.extension === 'string' &&
            personalFileExtensions.includes(data.upload.extension))) &&
        typeof data.approve === 'boolean' &&
        uuid(data.connection_id) &&
        uuid(data.request_id)
      );
    case 'take_file':
      return !local && shape(data, 'request_id') && uuid(data.request_id);
    case 'turn_claim':
      return (
        !local &&
        shape(data, 'connection_id request_id') &&
        uuid(data.connection_id) &&
        uuid(data.request_id)
      );
    case 'turn_finish':
      if (local) return false;
      if (shape(data, 'connection_id request_id result status')) {
        return (
          uuid(data.connection_id) &&
          uuid(data.request_id) &&
          data.status === 'completed' &&
          !!data.result &&
          typeof data.result === 'object' &&
          !Array.isArray(data.result) &&
          new TextEncoder().encode(JSON.stringify(data.result)).length <= 131072
        );
      }
      return (
        shape(data, 'connection_id request_id status') &&
        uuid(data.connection_id) &&
        uuid(data.request_id) &&
        ['busy', 'unknown', 'failed'].includes(String(data.status))
      );
    case 'local_offer':
    case 'local_claim':
    case 'local_finish': {
      const fields = 'channel_id connection_id request_id';
      if (
        local ||
        !shape(
          data,
          key === 'local_offer'
            ? 'app_id ' + fields
            : key === 'local_finish'
              ? fields + ' summary'
              : fields,
        ) ||
        !uuid(data.request_id) ||
        !uuid(data.connection_id) ||
        !uuid(data.channel_id)
      )
        return false;
      if (key === 'local_offer')
        return typeof data.app_id === 'string' && /^cli_[a-z0-9_]{2,76}$/i.test(data.app_id);
      if (key === 'local_finish')
        return (
          typeof data.summary === 'string' &&
          data.summary.length > 0 &&
          Array.from(data.summary).length <= 3000
        );
      return true;
    }
    case 'claim':
    case 'reject':
      return !local && shape(data, 'request_id') && uuid(data.request_id);
    case 'share':
      return (
        !local && shape(data, 'request_id result') && uuid(data.request_id) && data.result != null
      );
    default:
      return false;
  }
}

export function validPersonalReference(input: unknown): input is string {
  return (
    typeof input === 'string' &&
    input.length <= 2048 &&
    uuid(input.slice(0, 36)) &&
    /^\.[a-z0-9_-]{32,}$/i.test(input.slice(36))
  );
}
