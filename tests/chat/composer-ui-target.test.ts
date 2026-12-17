import { afterEach, expect, it, vi } from 'vitest';
import { initializeLocale } from '../../desktop/shared/i18n';
import { ChatState } from '../../desktop/renderer/chat/models/chat';
import { composerUITarget } from '../../desktop/renderer/chat/models/composer-ui-target';
import { WorkPlanDraft } from '../../desktop/renderer/shared/models/work-plan-draft';

afterEach(() => {
  initializeLocale('zh');
  vi.unstubAllGlobals();
});

function fixture() {
  vi.stubGlobal('location', new URL('https://fixture.test/chat.html?scene_id=room'));
  const state = new ChatState();
  state.intelligentUIEnabled = true;
  state.draft = '保留我的草稿';
  return state;
}

it('retains only edited plans and isolates a late submission from replacement history', () => {
  const state = fixture();
  const key = state.intelligentUIStorageKey('profile', 'room', 12);
  const draft = new WorkPlanDraft(
    { kind: 'goal', title: 'Report', summary: '', questions: [], steps: [] },
    true,
    state.workPlanDrafts,
    key,
  );
  expect(state.workPlanDrafts.size).toBe(0);
  draft.update({ title: 'Edited report', pending: 'create' });
  expect(state.workPlanDrafts.get(key)?.fields.title).toBe('Edited report');
  expect(state.workPlanDrafts.has(state.intelligentUIStorageKey('profile', 'other', 12))).toBe(
    false,
  );
  state.historyEpoch = 'replacement';
  draft.update({ pending: undefined, receipt: 'sent' });
  expect(state.workPlanDrafts.size).toBe(0);
});

const table = (guests: number) =>
  JSON.stringify({
    title: '订位',
    surfaceId: 'table',
    revision: 1,
    document: { body: [{ type: 'stepper', bind: 'guests', label: '人数' }] },
    values: { guests },
  });

it('previews the visible, selected labels and ignores the inactive tab, hidden state and raw IDs', () => {
  const snapshot = JSON.stringify({
    title: '预订',
    document: {
      body: [
        { type: 'input', bind: 'secret', label: '隐藏', when: { state: 'closed' } },
        {
          type: 'tabs',
          bind: 'tab',
          children: [
            {
              id: 'other',
              type: 'section',
              children: [{ type: 'input', bind: 'secret', label: '其他' }],
            },
            {
              id: 'active',
              type: 'section',
              children: [
                { type: 'number', label: '人数', bind: 'guests' },
                { type: 'slider', label: '重复', bind: 'guests' },
                {
                  type: 'choice',
                  label: '时段',
                  bind: 'meal',
                  items: [
                    { id: 'am', label: '早餐' },
                    { id: 'pm', label: '晚餐' },
                  ],
                },
                {
                  type: 'checklist',
                  items: [
                    { label: '靠门', bind: 'closed' },
                    { label: '靠窗', bind: 'windowSeat' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    values: {
      tab: 'active',
      guests: 0,
      secret: 'PRIVATE',
      closed: false,
      meal: 'pm',
      windowSeat: true,
    },
    apps: { running: { values: { hiddenKey: 99 } } },
  });
  expect(composerUITarget(snapshot)).toEqual({
    title: '预订',
    selection: '人数 0 · 时段 晚餐 · 靠窗 已选',
  });
});

it('bounds free text and keeps a title-only target when no live controls are available', () => {
  initializeLocale('en');
  const snapshot = JSON.stringify({
    title: 'Booking',
    document: {
      body: [
        { type: 'toggle', label: 'Window seat', bind: 'windowSeat' },
        { type: 'input', label: 'Note', bind: 'note' },
        { type: 'input', label: 'Empty', bind: 'empty' },
      ],
    },
    values: { windowSeat: true, note: 'Two\n\n  lines ' + 'a'.repeat(200), empty: '   ' },
  });
  const preview = composerUITarget(snapshot)!;
  expect(preview.selection).toMatch(/^Window seat Yes · Note Two lines a+…$/);
  expect(preview.selection.length).toBeLessThan(60);
  expect(composerUITarget('{"title":"Form"}')).toEqual({ title: 'Form', selection: '' });
  expect(composerUITarget('{')).toBeUndefined();
});

it('includes a changed field even when it follows more than three defaults', () => {
  const state = { arrival: 1, hours: 2, tables: 1, guests: 2 };
  const body = Object.keys(state).map((bind) => ({ type: 'number', bind, label: bind }));
  const snapshot = JSON.stringify({
    title: 'Booking',
    document: { state, body },
    values: { ...state, guests: 5 },
  });
  expect(composerUITarget(snapshot)?.selection).toBe('guests 5 · arrival 1 · hours 2');
});

it('mirrors visible directly bound step text without exposing hidden or computed state', () => {
  const snapshot = JSON.stringify({
    title: '步骤',
    document: {
      body: [
        { type: 'text', label: '隐藏', value: { state: 'secret' }, when: false },
        { type: 'text', label: '当前步骤', value: { state: 'step' } },
        { type: 'text', label: '总价', value: { op: 'mul', args: [{ state: 'cost' }, 2] } },
      ],
    },
    values: { step: '核对信息', cost: 3, secret: 'HIDDEN' },
  });
  expect(composerUITarget(snapshot)?.selection).toBe('当前步骤 核对信息');
});

it('refreshes only an active target in this scene without changing the draft or the saved snapshot', () => {
  const state = fixture();
  const notify = vi.fn();
  state.subscribe(notify);
  state.recordIntelligentUISnapshot('room', table(2), true);
  expect(notify).not.toHaveBeenCalled();
  state.setIntelligentUIForMessage(true);
  notify.mockClear();
  state.recordIntelligentUISnapshot('room', table(4));
  state.recordIntelligentUISnapshot('room', table(4));
  state.recordIntelligentUISnapshot(
    'room',
    JSON.stringify({ surfaceId: 'other', revision: 1, title: '其他' }),
  );
  state.recordIntelligentUISnapshot('elsewhere', table(9), true);
  expect(notify).toHaveBeenCalledOnce();
  expect(state.intelligentUITargetSnapshot).toBe(table(4));
  state.setIntelligentUIForMessage(false);
  expect(state.intelligentUITargetSnapshot).toBeUndefined();
  expect(state.intelligentUISnapshots.room).toBe(table(4));
  expect(state.draft).toBe('保留我的草稿');
  state.setIntelligentUIForMessage(true);
  state.currentScene = { sceneId: 'elsewhere' };
  expect(state.intelligentUITargetSnapshot).toBe(table(9));
  state.historyEpoch = 'replacement';
  expect(state.intelligentUITargetSnapshot).toBeUndefined();
});
