import { entry, catalogResult } from '../../../shared/home/feishu-cli-catalog';
import { collectDownload } from './feishu-download';
import {
  isPersonalId,
  localPersonalPath,
  personalPath,
  validOperation,
  validPersonalChange,
  validPersonalView,
  type PersonalView,
  type PersonalAction,
  type PersonalOperation,
  type Proposal,
} from '../../../shared/home/feishu-cli';
import { t } from '../../locales/home';
import type { chatConnectorHome } from './chat-connectors';

type Home = NonNullable<Awaited<ReturnType<typeof chatConnectorHome>>>;
export type RequestCard = {
  req: Proposal;
  owner: PersonalView;
  route?: PersonalView;
  local: boolean;
};
export const opNames = {
  cli: () => 'Feishu CLI',
  list_chats: () => t('fcListChats'),
  list_messages: () => t('fcMessages'),
  read_document: () => t('fcDocument'),
  create_document: () => t('fcCreateDocument'),
  list_calendars: () => t('fcCalendars'),
  list_events: () => t('fcEvents'),
  create_event: () => t('fcCreate'),
} as const;

export function selectLocal(mode: Proposal['mode'], cloud: PersonalView) {
  return mode === 'local' || ((mode ?? 'auto') === 'auto' && cloud.state !== 'connected');
}
export function describePersonal(op: PersonalOperation) {
  const time = (value: number) => new Date(value * 1000).toLocaleString();
  if (op.tool === 'cli') return entry(op.command)?.label ?? op.command;
  if (op.tool === 'create_document') return op.title;
  if (op.tool === 'read_document') return op.document_id;
  if (op.tool === 'list_messages') return op.chat_id;
  if (op.tool === 'list_events' || op.tool === 'create_event') {
    const calendar = op.calendar_id === 'primary' ? t('fcPrimary') : op.calendar_id;
    return op.tool === 'create_event'
      ? [op.title, calendar, time(op.start) + ' – ' + time(op.end)].join('\n')
      : calendar;
  }
  return '';
}

function field(obj: unknown, key: string): unknown {
  return obj && typeof obj === 'object' ? (obj as Record<string, unknown>)[key] : undefined;
}
function plain(value: unknown) {
  return typeof value === 'string' ? value : '';
}
export function personalSummary(op: PersonalOperation, data: unknown, limit = 16000) {
  let text = '';
  if (op.tool === 'cli') {
    const tool = entry(op.command);
    text = catalogResult(data) || (tool?.write ? tool.label + ' · ' + t('fcActionComplete') : '');
  } else if (op.tool === 'create_document') {
    const id = plain(field(field(data, 'document'), 'document_id'));
    text = /^[a-zA-Z0-9_-]{1,160}$/.test(id)
      ? t('fcDocCreated') + '\nhttps://www.feishu.cn/docx/' + id
      : t('fcUnknown');
  } else if (op.tool === 'create_event') {
    text = t('fcComplete') + '\n' + describePersonal(op);
  } else if (op.tool === 'read_document') {
    text = plain(field(data, 'content'));
  } else {
    const list = field(data, op.tool === 'list_calendars' ? 'calendar_list' : 'items');
    if (Array.isArray(list))
      text = list
        .slice(0, 20)
        .map((item) => {
          if (op.tool === 'list_messages') {
            try {
              return plain(field(JSON.parse(plain(field(field(item, 'body'), 'content'))), 'text'));
            } catch {
              return '';
            }
          }
          const timestamp = Number(field(field(item, 'start_time'), 'timestamp'));
          const start = Number.isFinite(timestamp)
            ? new Date(timestamp * 1000).toLocaleString() + '  '
            : '';
          return start + (plain(field(item, 'summary')) || plain(field(item, 'name')));
        })
        .filter(Boolean)
        .join('\n');
  }
  const chars = Array.from(text.trim());
  return chars.length > limit
    ? chars.slice(0, limit - 1).join('') + '…'
    : text.trim() || t('fcEmpty');
}

function transport(home: Home, signal: AbortSignal) {
  return async (local: boolean, owner?: PersonalView, action?: PersonalAction) => {
    const path = local ? localPersonalPath : personalPath;
    const body = action
      ? { action, expected_being_id: owner?.being_id, binding: owner?.binding }
      : undefined;
    if ((local && !home.resources.localFeishu) || (body && !validPersonalChange(body, local)))
      throw new Error();
    signal.throwIfAborted();
    const view = await home.resources.request<PersonalView>(
      home.context,
      path,
      body ? 'PUT' : 'GET',
      body,
      signal,
    );
    signal.throwIfAborted();
    if (
      !validPersonalView(view) ||
      (home.beingId && home.beingId !== view.being_id) ||
      (owner && (owner.binding !== view.binding || owner.being_id !== view.being_id))
    )
      throw new Error();
    return view;
  };
}

export function isWrite(op?: PersonalOperation | null) {
  if (op?.tool === 'cli') return entry(op.command)?.write ?? true;
  return op?.tool === 'create_event' || op?.tool === 'create_document';
}

export async function currentBinding(home: Home, signal: AbortSignal) {
  return (await transport(home, signal)(false)).binding;
}

// A busy device must report that nothing ran, without queuing a later write.
const running = new Set<string>();
export async function withPersonalConnection<T>(
  key: string,
  work: () => Promise<T>,
  busy: () => Promise<T>,
) {
  if (running.has(key)) return busy();
  running.add(key);
  try {
    return await work();
  } finally {
    running.delete(key);
  }
}

export async function checkPersonal(home: Home, signal: AbortSignal, reference: string) {
  const call = transport(home, signal);
  const owner = await call(false);
  const cloud = await call(false, owner, { present: { reference } });
  const req = cloud.pending.find((p) => p.request_id === reference && p.stage === 'being');
  if (req && field(req.arguments, 'tool') === 'connection_status') {
    const native = home.resources.localFeishu
      ? await call(true, cloud).catch(() => undefined)
      : undefined;
    await call(false, cloud, { claim: { request_id: reference } });
    const status = [
      t('fcCloud'),
      t(cloud.state === 'connected' ? 'fcStatusOn' : 'fcStatusOff'),
      '·',
      t('fcLocal'),
      t(!native ? 'fcStatusUnknown' : native.state === 'connected' ? 'fcStatusOn' : 'fcStatusOff'),
    ].join(' ');
    return { binding: cloud.binding, card: undefined, status };
  }
  if (!req || !validOperation(req.arguments)) return { binding: cloud.binding, card: undefined };
  const local = selectLocal(req.mode, cloud);
  const route = local ? (home.resources.localFeishu ? await call(true, cloud) : undefined) : cloud;
  if (
    !req.connection_id ||
    req.connection_id !== route?.connection_id ||
    (!local && req.connection_id !== owner.connection_id)
  ) {
    await call(false, cloud, { reject: { request_id: reference } });
    return { binding: cloud.binding, card: undefined };
  }
  return { binding: cloud.binding, card: { req, owner: cloud, route, local } };
}

// Never forward the raw CLI envelope, account or local credentials.
export function turnResult(op: PersonalOperation, data: unknown): Record<string, unknown> {
  if (op.tool === 'cli' && entry(op.command)?.transfer === 'download') {
    if (field(data, 'download_error') === 'limit') return { download_error: 'limit' };
    const attachment = field(data, 'attachment');
    if (!attachment || typeof attachment !== 'object') throw new Error();
    return { attachment };
  }
  if (op.tool === 'read_document') {
    const text = field(data, 'content');
    if (typeof text !== 'string') throw new Error();
    const chars = Array.from(text);
    return {
      content: chars.slice(0, 24000).join(''),
      truncated: chars.length > 24000 || field(data, 'truncated') === true,
    };
  }
  if (op.tool === 'cli' && op.command === 'wiki.spaces.get_node') {
    const node = field(data, 'node') ?? data;
    return {
      obj_token: plain(field(node, 'obj_token')),
      obj_type: plain(field(node, 'obj_type')),
      title: plain(field(node, 'title')).slice(0, 512),
    };
  }
  if (op.tool === 'cli' && op.command === 'task.tasks.create') {
    const task = field(data, 'task') ?? data;
    return {
      guid: plain(field(task, 'guid')) || plain(field(task, 'task_id')),
      summary: plain(field(task, 'summary')).slice(0, 512),
    };
  }
  return { summary: personalSummary(op, data, 12000) };
}

export type ReviewCard = {
  id: string;
  account: string;
  args?: Extract<PersonalOperation, { tool: 'cli' }>;
  signal: AbortSignal;
  respond(approve: boolean, upload?: { extension: string; content: string }): Promise<unknown>;
};

export async function processLocalCards(
  home: Home,
  signal: AbortSignal,
  active: Set<string>,
  presence?: { next: number; local: boolean; polling: boolean },
  review?: { dismissed: Set<string>; show(card?: ReviewCard): void },
) {
  if (!home.resources.localFeishu && !review) return;
  const call = transport(home, signal);
  const cloud = await call(false);
  if (review) {
    const key = (p: Proposal) => [cloud.binding, p.stage, p.request_id].join('/');
    const pending = cloud.pending.filter(
      (p) =>
        (p.stage === 'turn_review' || p.stage === 'turn_file') &&
        isPersonalId(p.request_id) &&
        cloud.state === 'connected' &&
        p.mode !== 'local' &&
        (!p.connection_id || p.connection_id === cloud.connection_id),
    );
    for (const id of review.dismissed) {
      if (!pending.some((p) => key(p) === id)) review.dismissed.delete(id);
    }
    let card: ReviewCard | undefined;
    for (const req of pending) {
      const id = key(req);
      if (review.dismissed.has(id)) continue;
      const args = req.stage === 'turn_review' ? req.arguments : undefined;
      if (
        req.stage === 'turn_review' &&
        (req.mode !== 'cloud' ||
          !req.connection_id ||
          !validOperation(args) ||
          args.tool !== 'cli' ||
          entry(args.command)?.transfer !== 'upload')
      )
        continue;
      const request_id = req.request_id;
      card = {
        id,
        account: cloud.account || cloud.app_id || cloud.being_id,
        signal,
        args: args?.tool === 'cli' ? args : undefined,
        async respond(approve, upload) {
          if (!args && !approve) return;
          if (!args) {
            return collectDownload(
              request_id,
              signal,
              async (id) => (await call(false, cloud, { take_file: { request_id: id } })).result,
            );
          }
          const action: PersonalAction = {
            turn_review: {
              request_id,
              connection_id: req.connection_id!,
              approve,
              ...(upload ? { upload } : {}),
            },
          };
          return (await call(false, cloud, action)).result;
        },
      };
      break;
    }
    review.show(card);
  }
  if (presence) {
    presence.polling = cloud.state === 'connected' || presence.local || active.size > 0;
  }
  if (!home.resources.localFeishu) return;
  const jobs = cloud.pending.filter(
    (p) => p.stage === 'turn_run' || p.stage === 'bot_offer' || p.stage === 'bot_run',
  );
  const report = presence && Date.now() >= presence.next;
  if (!jobs.length && !report) return;
  const desktop = await call(true, cloud);
  if (presence) {
    presence.local = desktop.state === 'connected';
    presence.polling = cloud.state === 'connected' || presence.local || jobs.length > 0;
  }
  if (report) {
    presence.next = Date.now() + 25000;
    if (desktop.state === 'connected' && desktop.connection_id)
      void call(false, cloud, { turn_online: { connection_id: desktop.connection_id } }).catch(
        () => undefined,
      );
  }
  for (const req of jobs) {
    if (!validOperation(req.arguments) || active.has(req.request_id)) continue;
    const local = selectLocal(req.mode, cloud);
    if (
      !local ||
      !desktop ||
      desktop.state !== 'connected' ||
      !desktop.connection_id ||
      req.connection_id !== desktop.connection_id ||
      !desktop.app_id ||
      (req.stage !== 'turn_run' && (!req.channel_id || req.channel_id !== cloud.bot_channel_id)) ||
      !desktop.enabled.includes(req.arguments.tool)
    )
      continue;
    if (req.stage === 'turn_run') {
      const key = { request_id: req.request_id, connection_id: desktop.connection_id };
      const op = req.arguments;
      async function execute(busy = false) {
        const claim = await call(false, cloud, { turn_claim: key });
        const deadline = field(claim.result, 'deadline');
        if (
          field(claim.result, 'accepted') !== true ||
          typeof deadline !== 'number' ||
          !Number.isSafeInteger(deadline)
        )
          return;
        let finish: Extract<PersonalAction, { turn_finish: unknown }>['turn_finish'] = {
          ...key,
          status: 'busy',
        };
        if (!busy && Date.now() < deadline * 1000) {
          try {
            const done = await call(true, cloud, {
              run: {
                connection_id: key.connection_id,
                operation_id: key.request_id,
                arguments: op,
                deadline,
              },
            });
            if (done.result == null) throw new Error();
            finish = { ...key, status: 'completed', result: turnResult(op, done.result) };
          } catch (error) {
            finish = {
              ...key,
              status:
                field(error, 'code') === 'feishu_cli_busy'
                  ? 'busy'
                  : isWrite(op) &&
                      !(op.tool === 'cli' && entry(op.command)?.transfer === 'download')
                    ? 'unknown'
                    : 'failed',
            };
          }
        }
        await call(false, cloud, { turn_finish: finish });
      }
      active.add(req.request_id);
      void withPersonalConnection(key.connection_id, execute, () => execute(true))
        .catch(() => undefined)
        .finally(() => active.delete(req.request_id));
      continue;
    }
    if (!req.channel_id) continue;
    const step = {
      request_id: req.request_id,
      channel_id: req.channel_id,
      connection_id: desktop.connection_id,
    };
    const op = req.arguments;
    async function process(busy = false) {
      if (req.stage === 'bot_offer') {
        await call(false, cloud, { local_offer: { ...step, app_id: desktop.app_id! } });
      } else if (req.stage === 'bot_run' && req.connection_id === desktop.connection_id) {
        // Only the server can publish this phase, after verifying the sender.
        const claim = await call(false, cloud, { local_claim: step });
        const deadline = field(claim.result, 'deadline');
        if (
          field(claim.result, 'accepted') !== true ||
          typeof deadline !== 'number' ||
          !Number.isSafeInteger(deadline)
        )
          return;
        if (busy) {
          await call(false, cloud, { local_finish: { ...step, summary: t('fcBusy') } });
          return;
        }
        let summary = t('fcUnknown');
        try {
          const done = await call(true, cloud, {
            run: {
              connection_id: step.connection_id,
              operation_id: req.request_id,
              arguments: op,
              channel_id: step.channel_id,
              deadline,
            },
          });
          if (done.result != null) summary = personalSummary(op, done.result, 2800);
        } catch (error) {
          if (field(error, 'code') === 'feishu_cli_busy') summary = t('fcBusy');
          else if (!isWrite(op)) summary = t('fcFailed');
        }
        await call(false, cloud, { local_finish: { ...step, summary } });
      }
    }
    active.add(req.request_id);
    // Never retry a claimed operation. Only still-open offers can be fetched again.
    const job =
      req.stage === 'bot_offer'
        ? process()
        : withPersonalConnection(step.connection_id, process, () => process(true));
    void job.catch(() => undefined).finally(() => active.delete(req.request_id));
  }
}

export async function decidePersonal(
  home: Home,
  signal: AbortSignal,
  card: RequestCard,
  accept: boolean,
) {
  const { req, route, local, owner } = card;
  if ((req.stage ?? 'being') !== 'being') throw new Error();
  const request_id = req.request_id;
  const call = transport(home, signal);
  if (!accept) {
    await call(false, owner, { reject: { request_id } });
    return;
  }
  if (
    !validOperation(req.arguments) ||
    route?.state !== 'connected' ||
    !route.connection_id ||
    !route.enabled.includes(req.arguments.tool)
  )
    throw new Error();
  const connection = route.connection_id;
  const execute = async () => {
    const fresh = await call(local, owner);
    if (
      fresh.state !== 'connected' ||
      fresh.connection_id !== route.connection_id ||
      !req.arguments ||
      !fresh.enabled.includes(req.arguments.tool)
    )
      throw new Error();
    await call(false, owner, { claim: { request_id } });
    const result = await call(local, owner, {
      run: { connection_id: connection, operation_id: request_id, arguments: req.arguments! },
    });
    if (result.result == null) throw new Error();
    return personalSummary(req.arguments, result.result);
  };
  if (!local) return execute();
  return withPersonalConnection(connection, execute, async () => {
    await call(false, owner, { reject: { request_id } });
    return t('fcBusy');
  });
}
