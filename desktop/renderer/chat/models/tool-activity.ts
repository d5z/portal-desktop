import { isPersonalId } from '../../../shared/home/feishu-cli';
import { documentHint } from './document-failure';
import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat-runtime';
import { connectorImport, isConnectorImportId } from '../../../shared/home/connectors';
import {
  CHAT_HOME_PLACE,
  DEV_TOOL_CONFIRMATION_MS,
  chatConnectorAction,
  connectorToolResults,
} from '../../../shared/chat/connectors';
import type { ActivityEntry } from '../../shared/models/chat-activity';
import { localFileReference } from '../../../shared/files/local';

// Concurrent status checks may end after the action, even within the same run.
export function personalReceipt(entries: readonly ActivityEntry[]) {
  return (
    entries.findLast((entry) => entry.personalReference && !entry.personalStatusOnly) ??
    entries.findLast((entry) => entry.personalReference)
  );
}

const DETAIL_LIMIT = 20_000;
type Payload = Record<string, unknown>;
const object = (value: unknown): Payload =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Payload) : {};
const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const nonnegative = (value: unknown) => {
  const n = finite(value);
  return n !== undefined && n >= 0 ? n : undefined;
};
const callId = (data: Payload) =>
  [data.tool_call_id, data.tool_use_id, data.call_id, data.toolCallId, data.id].find(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
const homeActSuccess = /^\[being-home(?:-dev)?\] \[act ✓ 1step completed\]\s+/;
const homeResult =
  /^\[(being-home(?:-dev)?)\]\s+(?:\[act [^\]\r\n]+\]\s+)?(?:act \d+步:\s*[\w.]+\s*→\s*)?(?=\{)/;

const actSuccessPlace = (text: string) =>
  /^\[(being-home(?:-dev)?)\] \[act ✓ [1-9]\d*\s*step completed\](?:\s|$)/.exec(text)?.[1];

function devFeishuLookups(commands: string[], started: number) {
  const candidates = new Map<
    string,
    Extract<ReturnType<typeof chatConnectorAction>, { kind: 'dev_feishu_tool_lookup' }>
  >();
  const ambiguous = new Set<string>();
  for (const line of commands) {
    const [name] = line.split(/\s/, 1);
    const targetKey =
      name === 'kit_prepare_tool_enablement'
        ? 'export'
        : name === 'kit_list_installed'
          ? 'tool'
          : name === 'kit_search_tools'
            ? 'query'
            : undefined;
    if (!targetKey) continue;
    const params = new Map<string, string>();
    const argumentsText = line.slice(name.length).trim();
    let end = 0;
    for (const match of argumentsText.matchAll(
      /(?:^|\s+)([a-z_]+)=(?:"([\w.:-]+)"|'([\w.:-]+)'|([\w.:-]+))(?=\s|$)/g,
    )) {
      if (match.index !== end || params.has(match[1])) break;
      params.set(match[1], match[2] ?? match[3] ?? match[4]);
      end += match[0].length;
    }
    if (
      end !== argumentsText.length ||
      (params.has('place') && params.get('place') !== CHAT_HOME_PLACE) ||
      (name === 'kit_search_tools' && params.get('effect') !== 'write') ||
      (name === 'kit_prepare_tool_enablement' &&
        !(params.get('component_id') && params.get('connection_id')))
    )
      continue;
    const action = chatConnectorAction({
      kind: 'dev_feishu_tool_lookup',
      installation_id: params.get('installation_id'),
      export: params.get(targetKey)?.replace(/^feishu\./, ''),
      component_id: params.get('component_id'),
      connection_id: params.get('connection_id'),
      request_id: crypto.randomUUID(),
      expires_at: new Date(started + DEV_TOOL_CONFIRMATION_MS).toISOString(),
    });
    if (action?.kind !== 'dev_feishu_tool_lookup') continue;
    const key = action.installation_id + '/' + action.export;
    const previous = candidates.get(key);
    if (
      previous?.component_id &&
      action.component_id &&
      (previous.component_id !== action.component_id ||
        previous.connection_id !== action.connection_id)
    )
      ambiguous.add(key);
    if (!previous || action.component_id) candidates.set(key, action);
  }
  return [...candidates].filter(([key]) => !ambiguous.has(key)).map(([, action]) => action);
}

function jsonObject(text: string): Payload {
  if (!text.trimStart().startsWith('{')) return {};
  try {
    return object(JSON.parse(text));
  } catch {
    return {};
  }
}

function bounded(text: string): string {
  if (text.length <= DETAIL_LIMIT) return text;
  // V8 slices can keep the entire tool payload alive through a saved activity.
  return structuredClone(
    text.slice(0, DETAIL_LIMIT / 2) + t('truncated') + text.slice(-DETAIL_LIMIT / 2),
  );
}
function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .flatMap((part) => {
      const block = object(part);
      return block.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
    })
    .join('\n');
}

const toolLabels = localized((): Record<string, string> => ({
  thinking: t('thinking'),
  remember: t('recalling'),
  learn: t('reflecting'),
  search_web: t('searching'),
  browse_web: t('browsing'),
  read_file: t('reading'),
  write_file: t('writing'),
  run_command: t('running'),
  list_files: t('inspecting'),
  portal_exec: t('running'),
  act: t('takingAction'),
}));

function preview(text: string, limit: number) {
  return text.length > limit ? structuredClone(text.slice(0, limit - 1) + '…') : text;
}

function toolArgument(raw: unknown): string {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return '';
    }
  }
  if (!raw || typeof raw !== 'object') return '';
  const input = raw as Payload;
  if (typeof input.query === 'string') return preview(input.query, 60);
  const path = typeof input.path === 'string' ? input.path : input.file_path;
  if (typeof path === 'string')
    return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  if (typeof input.command === 'string') return preview(input.command, 50);
  if (typeof input.url === 'string') {
    try {
      return new URL(input.url).hostname;
    } catch {
      return preview(input.url, 40);
    }
  }
  if (typeof input.topic === 'string') return preview(input.topic, 40);
  if (typeof input.content === 'string') return preview(input.content, 40);
  for (const value of Object.values(input)) {
    if (typeof value === 'string' && value) return preview(value, 40);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  }
  return '';
}

export function newToolActivity(
  entries: ActivityEntry[],
  data: Payload,
  id: string,
  now: number,
): ActivityEntry | undefined {
  const toolCallId = callId(data);
  if (
    toolCallId &&
    entries.some((entry) => entry.type === 'tool' && entry.toolCallId === toolCallId)
  )
    return;
  const inputDetail =
    typeof data.input === 'string'
      ? data.input
      : data.input == null
        ? ''
        : JSON.stringify(data.input, null, 2);
  const name = typeof data.name === 'string' ? data.name : 'tool';
  return {
    type: 'tool',
    id,
    toolCallId,
    name,
    label: toolLabels()[name] || t('takingAction'),
    arg: toolArgument(data.input),
    ts: now,
    inputDetail: bounded(inputDetail),
  };
}

/** Prefer exact identities. A missing identity on either side requires a unique pending match. */
export function completeToolActivity(
  entries: ActivityEntry[],
  data: Payload,
): ActivityEntry | undefined {
  const id = callId(data);
  const exact = id && entries.find((entry) => entry.type === 'tool' && entry.toolCallId === id);
  const candidates = exact
    ? [exact]
    : entries.filter(
        (entry) => entry.type === 'tool' && !entry.done && (!data.name || entry.name === data.name),
      );
  if (candidates.length !== 1 || candidates[0].done) return;
  const entry = candidates[0];
  if (id && entry.toolCallId && entry.toolCallId !== id) return;
  if (id) entry.toolCallId = id;
  const result = object(data.result);
  const displaySummary = contentText(data.summary) || contentText(result.summary);
  const fullDetail =
    contentText(data.content) ||
    contentText(result.content) ||
    (typeof data.result === 'string' ? data.result : '') ||
    [data.stdout ?? result.stdout, data.stderr ?? result.stderr]
      .filter((value) => typeof value === 'string' && value)
      .join('\n');
  let detail = fullDetail || displaySummary;
  const metadata = { ...result, ...data };
  const structured = object(data.structuredContent || result.structuredContent);
  const name = entry.name?.split('.').at(-1);
  const input = jsonObject(entry.inputDetail || '');
  const actInput = name === 'act' ? input.body : undefined;
  const actCommand = typeof actInput === 'string' ? actInput.trim() : '';
  const statusCommand = actCommand.match(
    /^connector_workspace_import_status\s+import_id="([a-zA-Z0-9_-]+)"$/,
  );
  const statusCall = name === 'connector_workspace_import_status' || statusCommand !== null;
  const homeAct = !!actCommand && homeActSuccess.test(detail);
  const raw = detail.replace(homeResult, '');
  const output = jsonObject(raw);
  const workspaceError =
    metadata.workspace_error ?? structured.workspace_error ?? output.workspace_error;
  const workspaceCode =
    typeof workspaceError === 'string'
      ? workspaceError
      : object(workspaceError).error_code || object(workspaceError).code;
  if (workspaceError)
    entry.workspaceError =
      typeof workspaceCode === 'string' && /^[a-zA-Z0-9_.-]{1,160}$/.test(workspaceCode)
        ? workspaceCode
        : t('registrationIncomplete');
  const downloadReference =
    name === 'workspace_file_download_reference' ||
    /^workspace_file_download_reference(?:\s|$)/.test(actCommand);
  if (downloadReference) detail = t('temporaryLinksHidden');
  entry.done = true;
  entry.exitCode = finite(metadata.exit_code);
  // Explicit flags win; stderr alone is not failure (e.g. PowerShell progress).
  entry.error =
    typeof metadata.is_error === 'boolean'
      ? metadata.is_error
      : typeof metadata.isError === 'boolean'
        ? metadata.isError
        : entry.exitCode !== undefined && entry.exitCode !== 0;
  entry.resultDetail = bounded(detail);
  entry.nextAction = entry.error
    ? typeof metadata.next_action === 'string'
      ? bounded(metadata.next_action)
      : t('retryCommandHint')
    : undefined;
  const errorCode =
    metadata.error_code ||
    object(metadata.error).code ||
    structured.error_code ||
    object(structured.error).code ||
    output.error_code ||
    object(output.error).code;
  if (errorCode === 'weixin_cursor_reset_required') {
    entry.error = true;
    entry.nextAction = t('wechatUpdated');
  }
  if (
    [errorCode, metadata.error, structured.error, output.error].includes(
      'weixin_auto_receive_enabled',
    )
  ) {
    entry.error = true;
    entry.nextAction = t('wechatManaged');
  }
  if (errorCode === 'connection_reauth_required') {
    entry.error = true;
    entry.nextAction = t('wechatExpired');
  }
  const commands = actCommand
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const connectorNames =
    name === 'act' ? commands.map((line) => line.split(/\s/, 1)[0]) : name ? [name] : [];
  // Only accept a complete receipt paired with one specific Home invocation.
  const personal = (s: unknown) =>
    s === 'feishu_personal_request' || s === 'feishu_cli_read' || s === 'feishu_cli_status';
  const request =
    name === 'act'
      ? commands.length === 1 &&
        (personal(connectorNames[0]) ||
          /^kit_call_tool\s+(?:name|tool)="?(?:feishu_personal_request|feishu_cli_read|feishu_cli_status)"?(?:\s|$)/.test(
            actCommand,
          ))
      : personal(name) || (name === 'kit_call_tool' && personal(input.name ?? input.tool));
  if (request && !entry.error && !errorCode && !actCommand.endsWith('?')) {
    const items = Array.isArray(data.structured) ? data.structured : undefined;
    const row = object(items?.[0]);
    const origin = /^\[([^\]]+)\]/.exec(detail)?.[1];
    const evidence = [
      row,
      object(row.result),
      object(row.structuredContent),
      object(data.structuredContent),
      object(result.structuredContent),
      result,
    ];
    if (name !== 'act' || (homeAct && actSuccessPlace(detail) === CHAT_HOME_PLACE)) {
      evidence.push(output);
    }
    const places = [origin, input.place, data.place, ...evidence.map((v) => v.place)].filter(
      (p) => p !== undefined,
    );
    const trusted = places.length > 0 && places.every((p) => p === CHAT_HOME_PLACE);
    const failedResult = [data, ...evidence].some(
      (v) =>
        v.is_error || v.isError || v.error || v.error_code || v.ok === false || v.success === false,
    );
    if (trusted && !failedResult && (!items || (items.length === 1 && (row.step ?? 1) === 1))) {
      const receipts = evidence.filter(
        (v) => v.status === 'submitted' || 'feishu_cli_request' in v || 'fs_req' in v,
      );
      const id = receipts[0]?.feishu_cli_request ?? receipts[0]?.fs_req;
      if (
        isPersonalId(id) &&
        receipts.every(
          (v) =>
            v.status === 'submitted' &&
            'feishu_cli_request' in v !== 'fs_req' in v &&
            (v.feishu_cli_request ?? v.fs_req) === id,
        )
      ) {
        entry.personalReference = id;
        const op = name === 'act' ? connectorNames[0] : name;
        if (
          op === 'feishu_cli_status' ||
          (op === 'kit_call_tool' &&
            (name === 'act'
              ? /^kit_call_tool\s+(?:name|tool)="?feishu_cli_status"?(?:\s|$)/.test(actCommand)
              : (input.name ?? input.tool) === 'feishu_cli_status'))
        )
          entry.personalStatusOnly = true;
      }
    }
  }
  if (
    errorCode === 'feishu_app_scope_required' ||
    [metadata.error, structured.error, output.error].includes('feishu_app_scope_required')
  ) {
    entry.error = true;
    entry.nextAction = t('feishuAppPermissions');
  } else if (connectorNames.length) {
    // Heart's structured events carry complete receipts independently of the display summary.
    const receipts = Array.isArray(data.structured) ? data.structured : undefined;
    const resultPlace = /^\[(being-home(?:-dev)?)\]/.exec(fullDetail)?.[1];
    const sources =
      fullDetail && (name !== 'act' || resultPlace === CHAT_HOME_PLACE)
        ? [fullDetail.replace(homeResult, '')]
        : [];
    const origins = [resultPlace, structured.place];
    const foreignPlace = origins.some(
      (origin) => typeof origin === 'string' && origin !== CHAT_HOME_PLACE,
    );
    const successfulAct = actSuccessPlace(fullDetail) === CHAT_HOME_PLACE;
    const boundResult =
      name !== 'act' ||
      receipts !== undefined ||
      sources.length > 0 ||
      structured.place === CHAT_HOME_PLACE;
    if (!foreignPlace && boundResult) {
      const payloads = [structured, ...sources.map(jsonObject), result, data];
      const failed =
        !!entry.error ||
        (name === 'act' &&
          receipts === undefined &&
          !successfulAct &&
          structured.place !== CHAT_HOME_PLACE);
      const actions =
        receipts === undefined
          ? connectorToolResults(connectorNames, payloads, sources, failed)
          : connectorToolResults(connectorNames, receipts, [], failed);
      const resultHasError = payloads.some(
        (payload) =>
          payload.error_code ||
          payload.error ||
          payload.is_error === true ||
          payload.isError === true ||
          payload.ok === false ||
          payload.success === false,
      );
      if (
        !failed &&
        !errorCode &&
        !resultHasError &&
        name === 'act' &&
        successfulAct &&
        CHAT_HOME_PLACE === 'being-home-dev'
      ) {
        const candidates = devFeishuLookups(commands, Math.min(entry.ts ?? Date.now(), Date.now()));
        const receiptCount = actions.filter(
          (action) =>
            action.kind === 'connector_tool_enablement_ref' ||
            action.kind === 'connector_tool_enablement',
        ).length;
        if (
          receiptCount < candidates.length &&
          !actions.some((action) => action.kind === 'reauthorize')
        )
          actions.push(...candidates);
      }
      entry.connectorAction = actions[0];
      if (actions.length > 1) entry.connectorActions = actions;
    }
    if (
      entry.connectorAction?.kind === 'reauthorize' ||
      entry.connectorActions?.some((action) => action.kind === 'reauthorize')
    ) {
      entry.error = true;
      entry.nextAction = t('connectorReauthorizationRequired');
    }
  }
  const readsFile = connectorNames.some((tool) => /^(?:portal_file_read|read_file)$/.test(tool));
  const readsDocument = connectorNames.some((tool) =>
    /(?:^|[._-])(?:fetch_document|read_document|document_read|docx_read|docx_get)$/.test(tool),
  );
  // File contents may themselves be valid JSON with an "error" field.
  const hideFailure =
    (readsFile || readsDocument) &&
    (entry.error ||
      [metadata, structured, ...(readsDocument ? [output] : [])].some(
        (value) =>
          value.error ||
          value.error_code ||
          value.ok === false ||
          value.success === false ||
          value.isError === true ||
          value.is_error === true ||
          (typeof value.code === 'number' && value.code !== 0) ||
          (typeof value.code === 'string' &&
            /failed|denied|not_found|forbidden|^[45]\d\d$/i.test(value.code)),
      ));
  if (hideFailure) {
    const reason = [
      errorCode,
      metadata.error,
      structured.error,
      metadata.code,
      structured.code,
      output.code,
      detail,
    ]
      .filter((value) => typeof value === 'string' || typeof value === 'number')
      .join(' ');
    detail = documentHint(reason, 'tool');
    entry.error = true;
    entry.resultDetail = detail;
    entry.nextAction = undefined;
    entry.workspaceError = undefined;
  }
  if (!entry.error) {
    const workspaceFile = connectorImport(
      metadata.workspace_file ?? structured.workspace_file ?? output.workspace_file,
    );
    if (statusCall) {
      const status =
        workspaceFile ??
        connectorImport(structured) ??
        connectorImport(metadata) ??
        connectorImport(output);
      const requestedId = statusCommand?.[1] ?? input.import_id;
      if (status && status.import_id === requestedId) entry.workspaceFile = status;
      // Older Heart streams send only a truncated act summary. The successful
      // status call still identifies its task. Home confirms ownership and state.
      else if (!status && homeAct && isConnectorImportId(requestedId))
        entry.workspaceFile = { import_id: requestedId };
    } else entry.workspaceFile = workspaceFile;
  }
  const summary = (downloadReference || hideFailure ? detail : displaySummary || detail)
    .trim()
    .replace(/\s+/g, ' ');
  entry.result = preview(summary, 120) || (entry.error ? t('toolFailedTheServerProvidedNo') : '');
  entry.durationMs = nonnegative(metadata.duration_ms);
  entry.totalOutputBytes = nonnegative(metadata.total_output_bytes);
  entry.outputTruncated = metadata.truncated === true || detail.length > DETAIL_LIMIT;
  // Only successful file mutations with explicit result paths produce artifacts.
  // LocalFileLink still verifies existence and preview support in the desktop host.
  if (
    !entry.error &&
    ['portal_file_write', 'portal_file_edit'].includes(entry.name || '') &&
    typeof metadata.path === 'string'
  ) {
    entry.artifactPath = localFileReference(metadata.path) || undefined;
  }
  return entry;
}
