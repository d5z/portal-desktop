import { describe, expect, it } from 'vitest';
import { newToolActivity, completeToolActivity } from '../desktop/renderer/chat/models/tool-activity';
import type { ActivityEntry, ChatItem } from '../desktop/renderer/chat/models/chat';
import { connectorCards } from '../desktop/renderer/chat/models/connector-cards';
import { CHAT_HOME_PLACE } from '../desktop/shared/chat-connectors';

const start = (id?: string, name = 'portal_exec') => newToolActivity([], { call_id: id, name, input: { command: 'echo hello' } }, `row-${id}`, 1)!;

const enablementAction = (request: number, binding: number) => {
  const bytes = Buffer.alloc(56);
  bytes[31] = request;
  bytes.writeBigUInt64BE(1_900_000_000n, 32);
  bytes[55] = binding;
  return { kind: 'enable_tool', reference: bytes.toString('base64url') };
};

describe('structured Connector tool events', () => {
  const act = (body: string) => newToolActivity([], { call_id: 'act-1', name: 'act', input: { body } }, 'row-act', 1)!;
  const summary = (steps: number, place = CHAT_HOME_PLACE) => `[${place}] [act ✓ ${steps}step completed] 截短的展示摘要`;

  it('renders a single exact installation lookup from the unified field', () => {
    const entry = act('kit_list_installed tool="feishu.create_calendar_event"');
    const action = enablementAction(1, 1);
    completeToolActivity([entry], { call_id: 'act-1', summary: summary(1), structuredContent: { _connector_action_v1: action } });
    expect(entry.connectorActions).toMatchObject([{ kind: 'connector_tool_enablement_ref', reference: action.reference }]);
  });

  it('preserves distinct receipts from a multi-step act and keeps the latest receipt for each tool', () => {
    const entry = act('kit_list_installed tool="feishu.create_calendar_event"\nkit_prepare_tool_enablement export="create_document"');
    const first = enablementAction(1, 1);
    const latest = enablementAction(2, 1);
    const other = enablementAction(3, 2);
    completeToolActivity([entry], { call_id: 'act-1', summary: '展示摘要不参与卡片校验', result: {
      structuredContent: { place: CHAT_HOME_PLACE, _connector_action_v1: [first, latest, other] },
    } });
    expect(entry.connectorActions).toMatchObject([{ reference: latest.reference }, { reference: other.reference }]);
    const items: ChatItem[] = [
      { kind: 'run', id: 'run', entries: [entry], start: 1, end: 2, label: '', hint: '', arg: '' },
      { kind: 'message', id: 'reply', role: 'being', text: '等你确认。', streaming: false, timestamp: '', label: '', consecutive: false },
    ];
    expect([...connectorCards(items, {}).get('reply')!.values()]).toMatchObject([
      { action: { reference: latest.reference } },
      { action: { reference: other.reference } },
    ]);
  });

  it('rejects legacy or incomplete references, failed calls and receipts from another Home', () => {
    const action = enablementAction(1, 1);
    const otherHome = CHAT_HOME_PLACE === 'being-home' ? 'being-home-dev' : 'being-home';
    const receipt = { _connector_action_v1: action };
    for (const event of [
      { summary: summary(1), structuredContent: { _enablement_v1: action.reference } },
      { summary: summary(2), structuredContent: { _connector_action_v1: { ...action, reference: action.reference.slice(0, 31) } } },
      { summary: summary(2), structuredContent: receipt, is_error: true },
      { summary: summary(2, otherHome), structuredContent: receipt },
    ]) {
      const entry = act('kit_list_installed tool="feishu.create_calendar_event"');
      completeToolActivity([entry], { call_id: 'act-1', ...event });
      expect(entry.connectorActions ?? []).toEqual([]);
    }
  });
});

describe('tool activity identity and details', () => {
  it('shows the recovery action returned by Portal for a failed execution', () => {
    const entries=[start('timeout')];
    completeToolActivity(entries,{call_id:'timeout',result:{isError:true,content:[{type:'text',text:'partial output\nCommand timed out'}],next_action:'长任务使用 background=true'}});
    expect(entries[0]).toMatchObject({error:true,resultDetail:'partial output\nCommand timed out',nextAction:'长任务使用 background=true'});
  });
  it('pairs concurrent calls by identity, ignoring duplicates and unknown result ids', () => {
    const entries = [start('a'), start('b')];
    completeToolActivity(entries, { tool_use_id: 'a', content: 'first', is_error: false });
    expect(entries[0]).toMatchObject({ done: true, resultDetail: 'first' });
    expect(entries[1].done).toBeUndefined();
    expect(newToolActivity(entries, { id: 'a' }, 'duplicate', 2)).toBeUndefined();
    expect(completeToolActivity(entries, { call_id: 'a', content: 'duplicate', is_error: true })).toBeUndefined();
    expect(completeToolActivity(entries, { call_id: 'unknown', name: 'portal_exec', content: 'wrong' })).toBeUndefined();
    expect(entries[0].error).toBe(false);
    expect(entries[1].done).toBeUndefined();
  });

  it('matches legacy events only when the pending call is unambiguous', () => {
    const entries = [start(undefined, 'read'), start(undefined, 'write')];
    expect(completeToolActivity(entries, { content: 'ambiguous' })).toBeUndefined();
    completeToolActivity(entries, { name: 'read', content: 'read result' });
    expect(entries[0].resultDetail).toBe('read result');
    expect(entries[1].done).toBeUndefined();
    completeToolActivity(entries, { content: 'only remaining result' });
    expect(entries[1].resultDetail).toBe('only remaining result');
    expect(completeToolActivity([start(), start()], { name: 'portal_exec' })).toBeUndefined();
  });

  it('correlates Portal camel-case identities with snake-case events', () => {
    const entry = newToolActivity([], { toolCallId: 'a', name: 'portal_exec' }, 'row-a', 1)!;
    expect(completeToolActivity([entry, start('b')], { tool_use_id: 'a', content: 'ok' })).toBe(entry);
    expect(completeToolActivity([start('c'), start('d')], { toolCallId: 'd', isError: true })).toMatchObject({ toolCallId: 'd', error: true });
  });

  it('links an identified result to a unique call whose start omitted its identity', () => {
    const namelessId = start(undefined, 'read');
    const entries = [namelessId, start('write-id', 'write')];
    const result = { tool_call_id: 'read-id', name: 'read', content: 'ok' };
    expect(completeToolActivity(entries, result)).toMatchObject({ toolCallId: 'read-id', done: true });
    expect(completeToolActivity(entries, result)).toBeUndefined();
    expect(completeToolActivity([start(), start('other')], { tool_call_id: 'unknown' })).toBeUndefined();
  });

  it('preserves structured MCP errors and bounds long details without losing the final error', () => {
    const entries = [start('a')];
    completeToolActivity(entries, { call_id: 'a', summary: 'Build failed', result: {
      content: [{ type: 'text', text: 'begin\n' + 'x'.repeat(40_000) + '\nfinal compiler error' }, { type: 'image', data: 'not text' }],
      isError: true, exit_code: 2, duration_ms: 1234, total_output_bytes: 50000,
    } });
    expect(entries[0]).toMatchObject({ error: true, result: 'Build failed', exitCode: 2, durationMs: 1234, totalOutputBytes: 50000, outputTruncated: true });
    expect(entries[0].resultDetail).toMatch(/^begin/);
    expect(entries[0].resultDetail).toMatch(/final compiler error$/);
    expect(entries[0].resultDetail!.length).toBeLessThan(20100);
    expect(entries[0].resultDetail).not.toContain('not text');
  });

  it('respects explicit success with stderr and rejects invalid execution metadata', () => {
    const entries = [start('a')];
    completeToolActivity(entries, { call_id: 'a', stdout: 'ok', stderr: 'PowerShell progress', is_error: false, exit_code: '0', duration_ms: -1, total_output_bytes: NaN });
    expect(entries[0]).toMatchObject({ error: false, resultDetail: 'ok\nPowerShell progress' });
    expect(entries[0].exitCode).toBeUndefined();
    expect(entries[0].durationMs).toBeUndefined();
    expect(entries[0].totalOutputBytes).toBeUndefined();
  });

  it.each([
    ['portal_file_write', false, '/tmp/report.html', '/tmp/report.html'],
    ['portal_file_edit', false, '/tmp/report.html', '/tmp/report.html'],
    ['portal_file_write', true, '/tmp/report.html', undefined],
    ['portal_file_read', false, '/tmp/report.html', undefined],
    ['portal_file_write', false, 'https://example.com/report.html', undefined],
  ])('produces a file reference only for a successful mutation (%s, error=%s, %s)', (name, error, path, expected) => {
    const entries: ActivityEntry[] = [start('a', name as string)];
    completeToolActivity(entries, { call_id: 'a', is_error: error, path });
    expect(entries[0].artifactPath).toBe(expected);
  });
});
