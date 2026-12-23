import { expect, it, vi } from 'vitest';
import { SceneStore } from '../../desktop/renderer/shared/models/scene';
import { feedMessages, mailReply } from '../../desktop/renderer/town/models/feed';
import { TownModel } from '../../desktop/renderer/town/models/town';
import type { TownLiveState, TownResult, TownServices } from '../../desktop/shared/town/types';

function connected(generation: number): TownLiveState {
  return {
    generation,
    revision: generation,
    sync: 1,
    phase: 'connected',
    beingId: 't_User' + generation,
    versions: { bonfire: 0, mail: 0, firesides: 0 },
    message: '',
  };
}

const success = (data: Record<string, unknown>): TownResult => ({
  ok: true,
  fetchedAt: '2026-12-14T00:00:00Z',
  data,
});

function bonfire(api: Partial<TownServices>) {
  const town = new TownModel(
    { townAuth: async () => ({ configured: true, beingId: 't_User2' }), ...api } as TownServices,
    vi.fn(),
    vi.fn(),
    new SceneStore(),
    vi.fn(),
    vi.fn(),
  );
  town.live = connected(1);
  town.view = town.tab = 'bonfire';
  return town;
}

it('refreshes a visible feed once after a new identity connects and discards old notices', async () => {
  let finish!: (value: TownResult) => void;
  const notices = new Promise<TownResult>((resolve) => {
    finish = resolve;
  });
  const query = vi
    .fn<TownServices['town']>()
    .mockReturnValueOnce(notices)
    .mockImplementation(async ({ kind }) =>
      kind === 'announcements' ? success({ items: [{ id: 'new' }] }) : success({ messages: [] }),
    );
  const town = bonfire({ town: query });
  const first = town.loadBonfireAnnouncements();
  town.receiveLive(connected(2));
  finish(success({ items: [{ id: 'old' }] }));
  await first;
  await vi.waitFor(() => expect(town.loading).toBe(false));
  expect(town.bonfireAnnouncements).toEqual([{ id: 'new' }]);
  expect(query.mock.calls.filter(([input]) => input.kind === 'bonfire')).toHaveLength(1);
});

it('keeps searches within the same identity and clears them when the reader changes', async () => {
  const town = bonfire({ town: async () => success({ messages: [] }) });
  town.view = 'mail';
  town.tab = 'inbox';
  town.me = 't_User1';
  town.setSearch('private subject');
  town.ringSearch = 'old room';
  town.receiveLive({ ...connected(1), revision: 2 });
  expect(town.search).toBe('private subject');
  expect(town.ringSearch).toBe('old room');

  town.receiveLive({ ...connected(2), revision: 3 });
  await vi.waitFor(() => expect(town.loading).toBe(false));
  expect(town.search).toBe('');
  expect(town.ringSearch).toBe('');
  expect(town.view).toBe('mail');
  expect(town.tab).toBe('inbox');
});

it('resets seed filters and pagination before loading the new identity', async () => {
  const query = vi.fn<TownServices['town']>(async () => success({ seeds: [] }));
  const town = bonfire({ town: query });
  town.view = town.tab = 'seeds';
  town.seedFilters = { q: 'old', domain: 'domain', tag: 'tag', kit: 'kit', lifecycle: 'stale' };
  town.offset = 24;
  town.receiveLive(connected(2));
  await vi.waitFor(() => expect(town.loading).toBe(false));
  expect(town.offset).toBe(0);
  expect(query).toHaveBeenCalledExactlyOnceWith({
    kind: 'seeds',
    offset: 0,
    q: '',
    domain: '',
    tag: '',
    kit: '',
    lifecycle: '',
  });
});

it('keeps the second sender busy with their own draft when an earlier send settles', async () => {
  const requests: ((value: TownResult) => void)[] = [];
  const sendTown = vi.fn<TownServices['sendTown']>(
    () => new Promise((resolve) => requests.push(resolve)),
  );
  const town = bonfire({
    sendTown,
    town: async ({ kind }) => success(kind === 'announcements' ? { items: [] } : { messages: [] }),
  });
  town.compose();
  town.content = 'first';
  const first = town.send();
  town.receiveLive(connected(2));
  town.compose();
  expect(town.content).toBe('');
  town.content = 'second';
  const second = town.send();
  expect(sendTown).toHaveBeenCalledTimes(2);
  requests[0](success({}));
  await first;
  expect(town.sendBusy).toBe(true);
  expect(town.content).toBe('second');
  await town.send();
  expect(sendTown).toHaveBeenCalledTimes(2);
  requests[1](success({}));
  await second;
  expect(town.sendBusy).toBe(false);
  expect(town.content).toBe('');
});

it('does not upgrade a display name formatted like a Town ID into a desktop reply address', async () => {
  const sendTown = vi.fn();
  const town = bonfire({ townSendReview: true, sendTown });
  town.view = 'mail';
  town.tab = 'inbox';
  const [message] = feedMessages(
    [{ id: 'legacy', sender_display_name: 't_Unrelated', content: 'hello' }],
    { me: town.live!.beingId!, mail: 'inbox' },
  );
  const reply = mailReply(message);
  expect(reply?.recipientIsName).toBe(true);
  town.compose(reply);
  town.content = 'private';
  expect(town.recipient).toBe('');
  expect(town.canSend).toBe(false);
  await town.send();
  expect(sendTown).not.toHaveBeenCalled();
  expect(town.content).toBe('private');
});
