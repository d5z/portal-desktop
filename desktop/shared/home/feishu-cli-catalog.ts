import catalog from './feishu-cli-catalog.json';

type Fields = Record<string, unknown>;
type Entry = {
  label: string;
  write: boolean;
  yes?: boolean;
  transfer?: 'upload' | 'download';
  file_arg?: string;
  params: Record<string, string>;
  data?: Record<string, string>;
};
export type CatalogOperation = { tool: 'cli'; command: string; params?: Fields; data?: Fields };

export function entry(name: string): Entry | undefined {
  return Object.hasOwn(catalog, name) ? (catalog as Record<string, Entry>)[name] : undefined;
}

function object(v: unknown): v is Fields {
  return (
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype
  );
}

function safeValue(v: unknown, depth = 0): boolean {
  if (depth > 6) return false;
  if (typeof v === 'string')
    return (
      new TextEncoder().encode(v).length <= 8192 &&
      !v.includes('\0') &&
      !/<file|<video|<audio|<media|<attachment|<iframe|src=|src =|\\u0040|\\u002f/i.test(v) &&
      !/^\s*[@-]|file:|<source|path=|data:|localhost|127\.0\.0\.1|<img|<image|!\[|\\\\|\.\.[/\\]/i.test(
        v,
      )
    );
  if (Array.isArray(v)) return v.length <= 50 && v.every((x) => safeValue(x, depth + 1));
  if (object(v))
    return (
      Object.keys(v).length <= 64 &&
      Object.entries(v).every(
        ([k, val]) =>
          ![
            '__proto__',
            'prototype',
            'constructor',
            'access_token',
            'app_secret',
            'user_access_token',
            'tenant_access_token',
            'file_path',
            'local_path',
            'permissions',
            'members',
            'webhook',
            'assignee',
          ].includes(k) && safeValue(val, depth + 1),
      )
    );
  return typeof v === 'boolean' || v === null || Number.isSafeInteger(v);
}

function validFields(values: unknown, schema: Record<string, string>, path: boolean): boolean {
  if (
    !object(values) ||
    Object.entries(schema).some(([k, t]) => t.endsWith('!') && !Object.hasOwn(values, k))
  )
    return false;
  return Object.entries(values).every(([k, v]) => {
    if (!Object.hasOwn(schema, k) || !safeValue(v)) return false;
    switch (schema[k].replace(/!$/, '')) {
      case 'string':
        return (
          typeof v === 'string' &&
          !!v.trim() &&
          (!path || (!/[/\\?#%]/.test(v) && v !== '.' && v !== '..'))
        );
      case 'integer':
        return (
          typeof v === 'number' &&
          Number.isSafeInteger(v) &&
          (!['limit', 'page-size', 'page_size'].includes(k) || (v >= 1 && v <= 100))
        );
      case 'boolean':
        return typeof v === 'boolean';
      case 'object':
        return object(v);
      case 'array':
        return Array.isArray(v);
      case 'json':
        return object(v) || Array.isArray(v);
      default:
        return false;
    }
  });
}

function validAction(name: string, p: Fields, d: Fields) {
  for (const [k, v] of Object.entries(p)) {
    if (typeof v !== 'string') continue;
    if (k === 'url' || ((k === 'doc' || k === 'presentation') && v.includes('://'))) {
      try {
        const u = new URL(v);
        if (
          u.protocol !== 'https:' ||
          u.username ||
          u.password ||
          u.port ||
          !(
            u.hostname === 'feishu.cn' ||
            u.hostname.endsWith('.feishu.cn') ||
            u.hostname.endsWith('.larksuite.com')
          )
        )
          return false;
      } catch {
        return false;
      }
    }
  }
  switch (name) {
    case 'im.+messages-send':
      return (
        (String(p['chat-id']).startsWith('oc_') && !Object.hasOwn(p, 'user-id')) ||
        (String(p['user-id']).startsWith('ou_') && !Object.hasOwn(p, 'chat-id'))
      );
    case 'im.messages.forward':
    case 'im.threads.forward':
      return ['open_id', 'chat_id'].includes(String(p.receive_id_type));
    case 'task.tasks.patch': {
      const fields = d.update_fields;
      const keys = object(d.task) ? Object.keys(d.task) : [];
      return (
        Array.isArray(fields) &&
        fields.length > 0 &&
        keys.length === fields.length &&
        keys.every(
          (k) =>
            [
              'summary',
              'description',
              'start',
              'due',
              'completed_at',
              'extra',
              'repeat_rule',
            ].includes(k) && fields.includes(k),
        )
      );
    }
    case 'base.+record-remove-attachment':
      return typeof p['file-token'] === 'string' && /^[a-zA-Z0-9_-]+$/.test(p['file-token']);
    case 'sheets.+cells-clear':
      return (
        typeof p.range === 'string' &&
        /^[a-zA-Z]{1,3}[1-9][0-9]{0,7}$/.test(p.range) &&
        p.range.length <= 11
      );
    case 'sheets.+dropdown-delete':
      return (
        Array.isArray(p.ranges) &&
        p.ranges.length === 1 &&
        typeof p.ranges[0] === 'string' &&
        /^[^,:!]+![a-zA-Z]{1,3}[1-9][0-9]{0,7}$/.test(p.ranges[0])
      );
    case 'minutes.+todo':
      return (
        ['add', 'update', 'delete'].includes(String(p.operation)) &&
        (p.operation === 'add' || !!p['todo-id'])
      );
    case 'base.+record-delete':
      return /^[a-zA-Z0-9_]+$/.test(String(p['record-id']));
    case 'docs.+update':
      return [
        'append',
        'insert_before',
        'insert_after',
        'str_replace',
        'block_replace',
        'block_insert_before',
        'block_insert_after',
        'overwrite',
      ].includes(String(p.command));
    case 'docs.+create':
    case 'slides.+create':
    case 'slides.+add-slide':
    case 'slides.+replace-slide':
    case 'slides.+update-slide':
    case 'slides.+replace-pages':
      return Object.values(p).every((v) => typeof v !== 'string' || !/href=|:\/\//i.test(v));
    case 'drive.+delete':
      return ['doc', 'docx', 'sheet', 'bitable', 'file', 'mindnote', 'slides'].includes(
        String(p.type),
      );
    case 'sheets.+cells-set':
      return Object.hasOwn(p, 'cells') !== Object.hasOwn(p, 'writes');
    default:
      return true;
  }
}

export function validCatalogOperation(op: Fields): boolean {
  if (
    op.tool !== 'cli' ||
    typeof op.command !== 'string' ||
    !Object.keys(op).every((k) => ['tool', 'command', 'params', 'data'].includes(k))
  )
    return false;
  const item = entry(op.command);
  const { params = {}, data = {} } = op;
  return (
    !!item &&
    validFields(params, item.params, !op.command.includes('.+')) &&
    validFields(data, item.data ?? {}, false) &&
    object(params) &&
    object(data) &&
    validAction(op.command, params, data) &&
    new TextEncoder().encode(JSON.stringify([params, data])).length <= 12288
  );
}

export function catalogCommand(
  op: CatalogOperation,
  id: string,
  openId?: string,
  transferClaimed = false,
) {
  const policy = entry(op.command);
  if (!policy || !!policy.transfer !== transferClaimed) throw new Error();
  if (!validCatalogOperation(op)) throw new Error();
  const { command, params = {}, data = {} } = op;
  const first = command.indexOf('.');
  const domain = command.slice(0, first);
  const action = command.slice(first + 1);
  let body: string | undefined;
  if (action.startsWith('+')) {
    const args = [domain, action, '--as', 'user'];
    if (policy.yes) args.push('--yes');
    if (['im.+messages-send', 'im.+messages-reply'].includes(command))
      args.push('--idempotency-key=' + id.replaceAll('-', ''));
    for (const [k, v] of Object.entries(params)) {
      const value = typeof v === 'string' ? v : JSON.stringify(v);
      if (k === 'json') {
        if (body !== undefined) throw new Error();
        args.push('--' + k + '=-');
        body = value;
      } else args.push('--' + k + '=' + value);
    }
    return { args, body };
  }
  const last = action.lastIndexOf('.');
  const args = [domain, action.slice(0, last), action.slice(last + 1), '--as', 'user', '--json'];
  if (policy.yes) args.push('--yes');
  if (Object.keys(params).length) args.push('--params', JSON.stringify(params));
  if (entry(command)?.data) {
    const payload = { ...data };
    if (command === 'task.tasks.create') {
      if (!openId?.startsWith('ou_') || openId.length < 4) throw new Error();
      payload.members = [{ id: openId, type: 'user', role: 'assignee' }];
      payload.client_token = id.replaceAll('-', '');
    }
    args.push('--data', '-');
    body = JSON.stringify(payload);
  }
  return { args, body };
}

export function catalogResult(data: unknown): string {
  const lines: string[] = [];
  function visit(v: unknown, depth = 0) {
    if (depth > 5 || lines.length >= 20) return;
    if (Array.isArray(v)) {
      v.slice(0, 20).forEach((x) => visit(x, depth + 1));
      return;
    }
    if (object(v)) {
      const line = [
        'summary',
        'title',
        'name',
        'text',
        'content',
        'description',
        'display_name',
        'value',
        'guid',
        'task_id',
        'message_id',
        'chat_id',
        'open_id',
        'node_token',
        'url',
        'link',
        'csv',
        'markdown',
        'record_id',
        'document_id',
        'event_id',
        'calendar_id',
        'spreadsheet_token',
        'file_token',
        'folder_token',
      ]
        .map((k) => v[k])
        .filter((x) => typeof x === 'string' && x)
        .slice(0, 3)
        .join(' · ');
      if (line) lines.push(Array.from(line).slice(0, 480).join(''));
      for (const [key, value] of Object.entries(v)) {
        if (
          !/token|secret/.test(key) &&
          !['owner', 'creator', 'members', 'assignees', 'user', 'credentials', 'headers'].includes(
            key,
          ) &&
          typeof value === 'object'
        )
          visit(value, depth + 1);
      }
    } else if (depth > 0 && typeof v === 'string') lines.push(Array.from(v).slice(0, 240).join(''));
  }
  visit(data);
  return lines.join('\n');
}
