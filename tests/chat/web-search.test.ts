import { expect, it } from 'vitest';
import { ConversationSearch } from '../../desktop/renderer/chat/history/conversation-search';
import { searchView, type WebSearchResult } from '../../web/search';

const query = '计划';
const page = (seq: number, content: string) =>
  Response.json({ messages: [{ seq, role: 'user', content }] });

function pagedSearch(pages: Response[]) {
  const paths: string[] = [];
  const search = new ConversationSearch(async (path) => {
    paths.push(path);
    return pages.shift()!;
  });
  const views = [searchView(query)];
  const publish = (loading: boolean, error = '') =>
    views.push(searchView(query, { query, entries: search.entries(query), loading, error }));
  async function run() {
    await search
      .sync(new AbortController().signal, () => publish(true), query)
      .then(
        () => publish(false),
        () => publish(false, '历史读取未完成'),
      );
  }
  return { paths, views, run };
}

it('keeps searching past a nonmatching page and shows a later match during pagination', async () => {
  const { run, views, paths } = pagedSearch([
    page(1, '今天'),
    page(2, '明天的计划'),
    Response.json({ messages: [] }),
  ]);
  await run();
  expect(paths.map((path) => path.split('after=')[1])).toEqual(['0', '1', '2']);
  expect(views.map((view) => view.status)).toEqual(['loading', 'loading', 'loading', 'matches']);
  expect(views[2].entries).toMatchObject([{ id: 'history-2', text: '明天的计划' }]);
});

it('allows an empty result only after the terminal page', async () => {
  const { run, views } = pagedSearch([
    page(1, '今天'),
    page(2, '明天'),
    new Response(null, { status: 204 }),
  ]);
  await run();
  expect(views.map((view) => view.status)).toEqual(['loading', 'loading', 'loading', 'empty']);
});

it('offers retry on interruption and resumes from the last page', async () => {
  const { run, views, paths } = pagedSearch([
    page(1, '今天'),
    new Response(null, { status: 503 }),
    page(2, '计划'),
    Response.json({ messages: [] }),
  ]);
  await run();
  expect(views.at(-1)).toMatchObject({ status: 'partial', entries: [] });
  await run();
  expect(paths[2]).toBe('/api/history?limit=500&after=1');
  expect(views.at(-1)?.status).toBe('matches');
});

it('ignores a previous query and keeps the blank prompt separate', () => {
  const result: WebSearchResult = { query, loading: false, entries: [], error: '' };
  expect(searchView('明天', result).status).toBe('loading');
  expect(searchView('  ', result).status).toBe('prompt');
});

it('keeps matches visible when a subsequent page fails', async () => {
  const { run, views } = pagedSearch([page(1, '周末计划'), new Response(null, { status: 503 })]);
  await run();
  expect(views.at(-1)).toMatchObject({
    status: 'partial',
    error: '历史读取未完成',
    entries: [{ id: 'history-1', text: '周末计划' }],
  });
});

it('retries the first unread page without ever reporting a false empty result', async () => {
  const { paths, views, run } = pagedSearch([
    new Response(null, { status: 503 }),
    page(1, '周末计划'),
    Response.json({ messages: [] }),
  ]);
  await run();
  expect(views.at(-1)).toMatchObject({ status: 'partial', entries: [] });
  await run();
  expect(paths[1]).toBe(paths[0]);
  expect(views.some((view) => view.status === 'empty')).toBe(false);
  expect(views.at(-1)).toMatchObject({ status: 'matches', entries: [{ id: 'history-1' }] });
});
