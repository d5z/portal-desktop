import catalog from './feishu-cli-catalog.json';

type Fields = Record<string, unknown>;
type Entry = {
  label: string;
  write: boolean;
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
    new TextEncoder().encode(JSON.stringify([params, data])).length <= 12288
  );
}

export function catalogCommand(op: CatalogOperation, id: string, openId?: string) {
  if (!validCatalogOperation(op)) throw new Error();
  const { command, params = {}, data = {} } = op;
  const first = command.indexOf('.');
  const domain = command.slice(0, first);
  const action = command.slice(first + 1);
  let body: string | undefined;
  if (action.startsWith('+')) {
    const args = [domain, action, '--as', 'user'];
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
