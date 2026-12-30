import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  newToolActivity,
  personalReceipt,
  completeToolActivity,
} from '../../desktop/renderer/chat/models/tool-activity';
import { CHAT_HOME_PLACE, connectorGuide } from '../../desktop/shared/chat/connectors';
import { t } from '../../desktop/renderer/locales/home';
import {
  checkPersonal,
  selectLocal,
  personalSummary,
  processLocalCards,
  type ReviewCard,
  turnResult,
  decidePersonal,
  withPersonalConnection,
} from '../../desktop/renderer/connectors/services/feishu-chat';
import {
  localPersonalPath,
  personalPath,
  personalTools,
  validPersonalView,
  type PersonalView,
} from '../../desktop/shared/home/feishu-cli';
type Home = Parameters<typeof checkPersonal>[0];
const view = (): PersonalView => ({
  binding: 'c'.repeat(64),
  being_id: 'owner',
  state: 'connected',
  connection_id: randomUUID(),
  app_id: 'cli_dummy',
  account: 'Fixture',
  enabled: [...personalTools],
  verification_url: null,
  interval: null,
  pending: [],
  result: null,
  bot_channel_id: randomUUID(),
});
const op = { tool: 'create_document' as const, title: 'A' };
const makeHome = (request: ReturnType<typeof vi.fn>) =>
  ({
    resources: { request, localFeishu: true },
    context: {},
    beingId: 'owner',
  }) as unknown as Home;
const signal = () => new AbortController().signal;
it('requires a usable identity and connection before showing an active personal account', () => {
  const active = view();
  expect(validPersonalView(active)).toBe(true);
  expect(validPersonalView({ ...active, binding: '' })).toBe(false);
  expect(validPersonalView({ ...active, connection_id: null })).toBe(false);
  expect(validPersonalView({ ...active, connection_id: null, state: 'not_connected' })).toBe(true);
});
it('does not report an event creation when a different CLI write succeeds', () => {
  expect(personalSummary({ tool: 'cli', command: 'task.tasks.create' }, {})).toContain(
    t('fcActionComplete'),
  );
});
it('reviews only current cloud transfers and skips dismissed files on the next poll', async () => {
  const cloud = view();
  const request = vi.fn().mockResolvedValue(cloud);
  const home = makeHome(request);
  home.resources.localFeishu = false;
  const file = { stage: 'turn_file' as const, request_id: randomUUID(), arguments: null };
  const upload = {
    stage: 'turn_review' as const,
    mode: 'cloud' as const,
    request_id: randomUUID(),
    connection_id: cloud.connection_id,
    arguments: { tool: 'cli' as const, command: 'drive.+upload' },
  };
  cloud.pending = [
    { ...file, connection_id: randomUUID(), request_id: randomUUID() },
    file,
    upload,
  ];
  const review = { dismissed: new Set<string>(), show: vi.fn<(card?: ReviewCard) => void>() };
  const poll = () => processLocalCards(home, signal(), new Set(), undefined, review);
  await poll();
  const first = review.show.mock.calls[0][0]!;
  expect(first.id).toContain(file.request_id);
  review.dismissed.add(first.id);
  await poll();
  const next = review.show.mock.calls[1][0]!;
  expect(next.args).toEqual(upload.arguments);
  expect(request).toHaveBeenCalledTimes(2);
  await next.respond(true, { extension: 'txt', content: 'YQ==' });
  expect(request.mock.calls[2][3].action.turn_review).toMatchObject({
    request_id: upload.request_id,
    connection_id: cloud.connection_id,
    approve: true,
  });
});
it('shows only a successful personal receipt from the intended Home and step', () => {
  const reference = randomUUID();
  const get = (place: string, step = 1, failed = false) => {
    const input = { place, body: 'feishu_personal_request {"tool":"create_document","title":"A"}' };
    const entry = newToolActivity([], { call_id: 'one', name: 'act', input }, 'row', 1)!;
    completeToolActivity([entry], {
      call_id: 'one',
      is_error: failed,
      structured: [{ step, place, status: 'submitted', feishu_cli_request: reference }],
    });
    return entry.personalReference;
  };
  expect(get(CHAT_HOME_PLACE)).toBe(reference);
  expect(get('somewhere-else')).toBeUndefined();
  expect(get(CHAT_HOME_PLACE, 2)).toBeUndefined();
  expect(get(CHAT_HOME_PLACE, 1, true)).toBeUndefined();
  expect(connectorGuide).not.toContain('create_document');
});
it('matches compact live Home replies but never help, errors, other calls, partial or foreign replies', () => {
  const reference = randomUUID();
  const command = 'feishu_personal_request tool=read_document document_id=abc';
  const done = (body: string, place: string = CHAT_HOME_PLACE, steps = 1, clip = false) => {
    const entry = newToolActivity([], { name: 'act', input: { body }, call_id: 'c' }, 'row', 3)!;
    const text =
      '[' +
      place +
      '] [act ✓ ' +
      steps +
      'step completed] ' +
      JSON.stringify({ feishu_cli_request: reference, status: 'submitted' });
    completeToolActivity([entry], { call_id: 'c', summary: clip ? text.slice(0, -1) : text });
    return entry.personalReference;
  };
  expect(done(command)).toBe(reference);
  expect(done('feishu_cli_read tool=list_calendars')).toBe(reference);
  expect(done(command, 'another-home')).toBeUndefined();
  expect(done('feishu_personal_request ?')).toBeUndefined();
  expect(done(command, CHAT_HOME_PLACE, 0)).toBeUndefined();
  expect(done(command, CHAT_HOME_PLACE, 1, true)).toBeUndefined();
  expect(done('unrelated')).toBeUndefined();
  expect(done('other\n' + command)).toBeUndefined();
});
it('runs once on the selected connection only after matching the submitted job', async () => {
  const cloud = view();
  const local = view();
  const request_id = randomUUID();
  const reference = request_id;
  cloud.pending = [
    {
      request_id,
      connection_id: cloud.connection_id,
      arguments: op,
      mode: 'cloud',
      stage: 'being',
    },
  ];
  const request = vi.fn(async (_ctx, path, _method, body) => {
    if (path === localPersonalPath) return local;
    expect(path).toBe(personalPath);
    if (body?.action.run)
      return { ...cloud, result: { document: { document_id: 'doc123', secret: 'unrelated' } } };
    return cloud;
  });
  const home = makeHome(request);
  const { card } = await checkPersonal(home, signal(), reference);
  expect(card?.local).toBe(false);
  expect(request.mock.calls.map((c) => c[3]?.action)).toEqual([
    undefined,
    { present: { reference } },
  ]);
  const result = await decidePersonal(home, signal(), card!, true);
  expect(result).toContain('https://www.feishu.cn/docx/doc123');
  expect(result).not.toContain('unrelated');
  expect(request.mock.calls.filter((c) => c[3]?.action.run)).toHaveLength(1);
  expect(selectLocal('local', cloud)).toBe(true);
  expect(selectLocal('auto', { ...cloud, state: 'not_connected' })).toBe(true);
  expect(selectLocal('cloud', { ...cloud, state: 'not_connected' })).toBe(false);
  expect(personalSummary(op, { document: { document_id: '../bad' } })).not.toContain('https:');
  const switched = { ...cloud, connection_id: randomUUID() };
  request.mockResolvedValueOnce(switched);
  await expect(decidePersonal(home, signal(), card!, true)).rejects.toThrow();
  expect(request.mock.calls.filter((c) => c[3]?.action.run)).toHaveLength(1);
});
it('finishes a busy local card without execution or replay and ignores a foreign channel', async () => {
  const cloud = view(),
    desktop = view();
  const id = randomUUID();
  const job = {
    mode: 'local' as const,
    stage: 'bot_run' as const,
    arguments: op,
    channel_id: cloud.bot_channel_id,
    connection_id: desktop.connection_id,
    request_id: id,
  };
  cloud.pending = [job, { ...job, channel_id: randomUUID(), request_id: randomUUID() }];
  const request = vi.fn(async (_ctx, path, _method, body) => {
    if (path === localPersonalPath) return desktop;
    if (body?.action.local_claim) return { ...cloud, result: { accepted: true, deadline: 12345 } };
    return cloud;
  });
  const seen = new Set<string>();
  await withPersonalConnection(
    desktop.connection_id!,
    async () => {
      await processLocalCards(makeHome(request), signal(), seen);
      await vi.waitFor(() =>
        expect(request.mock.calls.some((c) => !!c[3]?.action.local_finish)).toBe(true),
      );
    },
    async () => {
      throw Error();
    },
  );
  const actions = request.mock.calls.map((c) => c[3]?.action).filter(Boolean);
  expect(actions).toHaveLength(2);
  expect(actions[0].local_claim.request_id).toBe(id);
  expect(actions[1].local_finish.summary).toMatch(/busy|本机正忙/i);
});

it('refuses local account changes before the first check and before a bot offer', async () => {
  const cloud = view(),
    original = view(),
    newLocal = view(),
    id = randomUUID();
  const proposal = {
    request_id: id,
    mode: 'local' as const,
    arguments: op,
    connection_id: original.connection_id,
    channel_id: cloud.bot_channel_id,
  };
  cloud.pending = [{ ...proposal, stage: 'being' }];
  const request = vi.fn(async (_ctx, path, _method, _body) =>
    path === localPersonalPath ? newLocal : cloud,
  );
  const home = makeHome(request);
  expect((await checkPersonal(home, signal(), id)).card).toBeUndefined();
  cloud.pending = [{ ...proposal, stage: 'bot_offer' }];
  await processLocalCards(home, signal(), new Set());
  const actions = request.mock.calls.map((c) => c[3]?.action).filter(Boolean);
  expect(actions).toEqual([{ present: { reference: id } }, { reject: { request_id: id } }]);
});

it('keeps catalog reads and writes separate and renders only safe summary fields', async () => {
  const { isWrite, personalSummary } =
    await import('../../desktop/renderer/connectors/services/feishu-chat');
  const read = { tool: 'cli' as const, command: 'task.tasks.list' };
  expect(isWrite(read)).toBe(false);
  expect(isWrite({ ...read, command: 'task.tasks.create' })).toBe(true);
  expect(
    personalSummary(read, {
      items: [{ summary: 'Task A', members: [{ name: 'private' }] }],
      secret: 'sensitive',
    }),
  ).toBe('Task A');
});

it('displays status only for the active owner receipt without invoking a CLI command', async () => {
  const owner = view();
  const ref = randomUUID();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce({
      ...owner,
      pending: [{ request_id: ref, stage: 'being', arguments: { tool: 'connection_status' } }],
    })
    .mockResolvedValueOnce(view())
    .mockResolvedValueOnce(owner);
  const result = await checkPersonal(makeHome(fetch), signal(), ref);
  expect(result.status).toBeTruthy();
  expect(result.card).toBeUndefined();
  expect(fetch.mock.calls.at(-1)?.[3].action).toEqual({ claim: { request_id: ref } });
  expect(JSON.stringify(fetch.mock.calls)).not.toContain('"run"');
});

it('parses a complete short DEV act receipt and rejects clipped or ambiguous results', () => {
  const ref = randomUUID();
  const receipt = { fs_req: ref, status: 'submitted' };
  const prefix = '[' + CHAT_HOME_PLACE + '] [act ✓ 1step completed] ';
  const read = (
    value: object,
    command: string = 'feishu_cli_read',
    clip = false,
    metadata: object = {},
  ) => {
    const entry = newToolActivity(
      [],
      { name: 'act', input: { body: command }, call_id: 'short' },
      'row',
      3,
    )!;
    const summary = prefix + JSON.stringify(value);
    completeToolActivity([entry], {
      call_id: 'short',
      ...metadata,
      summary: clip ? summary.slice(0, -1) : summary,
    });
    return entry;
  };
  expect((prefix + JSON.stringify(receipt)).length).toBeLessThanOrEqual(120);
  const action = read(receipt);
  const status = read({ fs_req: randomUUID(), status: 'submitted' }, 'feishu_cli_status');
  expect(action.personalReference).toBe(ref);
  expect(personalReceipt([status, action])).toBe(action);
  expect(personalReceipt([action, status])).toBe(action);
  expect(personalReceipt([status])).toBe(status);
  for (const conflict of [
    { fs_req: randomUUID(), status: 'submitted' },
    { feishu_cli_request: randomUUID() },
    { fs_req: ref, status: 'failed' },
    { error_code: 'connection_reauth_required' },
    { place: 'another-home' },
    { isError: true },
  ]) {
    for (const [outer, inner] of [
      [{}, conflict],
      [conflict, {}],
    ]) {
      expect(
        read(receipt, 'feishu_cli_read', false, {
          structuredContent: outer,
          result: { structuredContent: inner },
        }).personalReference,
      ).toBeUndefined();
    }
  }
  expect(read(receipt, 'feishu_cli_status source=being').personalStatusOnly).toBe(true);
  expect(read(receipt, 'feishu_personal_request').personalStatusOnly).toBeUndefined();
  expect(read(receipt, 'feishu_cli_read', true).personalReference).toBeUndefined();
  expect(read({ ...receipt, feishu_cli_request: ref }).personalReference).toBeUndefined();
  expect(read(receipt, 'kit_search_tools').personalReference).toBeUndefined();
});

it('claims inline jobs once for the selected local account and only returns business fields', async () => {
  const cloud = view(),
    desktop = view(),
    request_id = randomUUID();
  const job = {
    mode: 'local' as const,
    stage: 'turn_run' as const,
    arguments: { tool: 'read_document' as const, document_id: 'testDoc123456789' },
    connection_id: desktop.connection_id!,
    request_id,
  };
  cloud.pending = [job, { ...job, request_id: randomUUID(), connection_id: randomUUID() }];
  const request = vi.fn(async (_ctx, path, _method, body) => {
    if (path === localPersonalPath)
      return body?.action.run
        ? { ...desktop, result: { content: '正文', access_token: 'private' } }
        : desktop;
    if (body?.action.turn_claim)
      return { ...cloud, result: { accepted: true, deadline: Math.floor(Date.now() / 1000) + 30 } };
    return cloud;
  });
  const seen = new Set<string>();
  await Promise.all([
    processLocalCards(makeHome(request), signal(), seen),
    processLocalCards(makeHome(request), signal(), seen),
  ]);
  await vi.waitFor(() =>
    expect(request.mock.calls.some((c) => !!c[3]?.action.turn_finish)).toBe(true),
  );
  const actions = request.mock.calls.map((c) => c[3]?.action).filter(Boolean);
  expect(actions.map((row) => Object.keys(row)[0])).toEqual(['turn_claim', 'run', 'turn_finish']);
  expect(actions[2].turn_finish).toEqual({
    connection_id: desktop.connection_id,
    request_id,
    status: 'completed',
    result: { content: '正文', truncated: false },
  });
});

it('does not execute after local binding changes or a refused inline claim', async () => {
  const cloud = view(),
    desktop = view();
  cloud.pending = [
    {
      mode: 'local',
      stage: 'turn_run',
      arguments: op,
      connection_id: desktop.connection_id!,
      request_id: randomUUID(),
    },
  ];
  const request = vi.fn(async (_ctx, path, _method, body) => {
    if (path === localPersonalPath) return desktop;
    if (body?.action.turn_claim)
      return {
        ...cloud,
        binding: 'd'.repeat(64),
        result: { accepted: true, deadline: Date.now() },
      };
    return cloud;
  });
  const seen = new Set<string>();
  await processLocalCards(makeHome(request), signal(), seen);
  await vi.waitFor(() => expect(seen.size).toBe(0));
  expect(
    request.mock.calls
      .map((c) => c[3]?.action)
      .filter(Boolean)
      .map((a) => Object.keys(a)[0]),
  ).toEqual(['turn_claim']);
});

it('projects only the requested wiki node and task identifiers', () => {
  const task = {
    tool: 'cli' as const,
    command: 'task.tasks.create',
    params: {},
    data: { summary: 'test' },
  };
  expect(turnResult(task, { task: { guid: 'abc', summary: 'test', user_id: 'private' } })).toEqual({
    guid: 'abc',
    summary: 'test',
  });
  expect(
    turnResult(
      { ...task, command: 'wiki.spaces.get_node' },
      { node: { obj_token: 'tok', obj_type: 'docx', title: 'Title', access_token: 'private' } },
    ),
  ).toEqual({ obj_token: 'tok', obj_type: 'docx', title: 'Title' });
});
