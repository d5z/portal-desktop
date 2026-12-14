import { t } from '../../locales/town';
import type { TownAPI, TownQuery, TownResult } from '../../../shared/town/types';
import { shareTownData, str, type Data } from './data';
import type { TownModel } from './town';
import { toolEntries } from './tool-library';
import { groveEntryKind } from '../../../shared/plugins/manifest';

export const PAGE_SIZE = 24;
export const paginatedViews = new Set(['kits', 'embers', 'scrolls', 'announcements', 'seeds']);
const array = (data: Data | null, key: string): Data[] =>
  Array.isArray(data?.[key]) ? (data[key] as Data[]) : [];

export function paginate<T>(entries: T[], offset: number) {
  const total = entries.length;
  const start = Math.min(
    Math.max(0, Math.floor((offset || 0) / PAGE_SIZE) * PAGE_SIZE),
    Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE,
  );
  return {
    items: entries.slice(start, start + PAGE_SIZE),
    total,
    offset: start,
    pages: Math.ceil(total / PAGE_SIZE),
    page: total ? start / PAGE_SIZE + 1 : 0,
  };
}

export function toolPage(town: TownModel, revealKey?: string) {
  const entries = toolEntries(
    array(town.data, 'kits'),
    town.tools.library?.kits || [],
    town.plugins?.library.plugins || [],
    town.tools.apps || [],
    town.plugins?.library.official,
  );
  const filtered = entries.filter(
    (entry) =>
      (!town.groveKind || town.groveKind === entry.kind) &&
      (!town.localOnly || entry.local) &&
      town.matches(
        entry.name,
        entry.description,
        entry.kind,
        entry.plugin?.manifest.author,
        entry.official?.author,
        entry.remote?.name,
        entry.remote?.title,
        entry.remote?.description,
        entry.remote?.display_name,
        entry.remote?.being_id,
        entry.remote?.kind,
        entry.remote?.status,
        ...(Array.isArray(entry.remote?.tags)
          ? entry.remote.tags.map((tag) => (typeof tag === 'string' ? tag : tag?.name))
          : []),
      ),
  );
  return paginate(
    filtered,
    revealKey ? filtered.findIndex((entry) => entry.key === revealKey) : town.offset,
  );
}

export function catalogPage(town: TownModel, data = town.data) {
  const key =
    town.tab === 'grove'
      ? 'kits'
      : town.view === 'seeds'
        ? 'seeds'
        : town.view === 'announcements'
          ? 'items'
          : 'scrolls';
  const entries = array(data, key).filter(
    (entry) =>
      (!town.groveKind || key !== 'kits' || groveEntryKind(entry) === town.groveKind) &&
      (town.view === 'seeds' ||
        (town.view === 'announcements'
          ? town.matches(
              entry.title,
              entry.content,
              entry.display_name,
              entry.display,
              entry.town_id,
            )
          : town.matches(
              entry.name,
              entry.title,
              entry.description,
              entry.display_name,
              entry.being_id,
              entry.kind,
              entry.status,
              ...(Array.isArray(entry.tags) ? entry.tags : []),
            ))),
  );
  return paginate(entries, town.offset);
}

/** Read the server's pages before client-only filters; never present a partial collection as an exact total. */
export async function collectTownPages(
  query: TownQuery,
  read: TownAPI['town'],
  active: () => boolean,
): Promise<TownResult> {
  const key =
    query.kind === 'grove'
      ? 'kits'
      : query.kind === 'seeds'
        ? 'seeds'
        : query.kind === 'announcements'
          ? 'items'
          : 'scrolls';
  const entries: Data[] = [],
    seen = new Set<string>();
  let first: Extract<TownResult, { ok: true }> | undefined;
  for (let offset = 0; offset <= 100000; offset += PAGE_SIZE) {
    if (!active()) throw new Error(t('listRequestCanceled'));
    const result = await read({ ...query, offset });
    if (!active()) throw new Error(t('listRequestCanceled'));
    if (!result.ok) return result;
    if (!Array.isArray(result.data[key])) throw new Error(t('townReturnedAnInvalidListRefresh'));
    first ||= result;
    const page = array(result.data, key);
    let added = 0;
    for (const entry of page) {
      const id = String(entry.id ?? JSON.stringify(entry));
      if (!seen.has(id)) {
        seen.add(id);
        entries.push(entry);
        added++;
      }
    }
    const total = Number(result.data.total ?? result.data.count);
    const more =
      typeof result.data.has_more === 'boolean'
        ? result.data.has_more
        : page.length >= PAGE_SIZE &&
          (!Number.isSafeInteger(total) || total < 0 || offset + page.length < total);
    if (!more) return { ...first, data: { ...first.data, [key]: entries } };
    if (!added) throw new Error(t('townReturnedADuplicatePageRefresh'));
  }
  throw new Error(t('tooManyPagesNarrowTheFilters'));
}

/** A refreshed scroll replaces all previously visible fragments together. */
export async function collectTownDetail(
  query: TownQuery,
  read: TownAPI['town'],
  active: () => boolean,
  previous: Data[] = [],
  refresh = false,
) {
  const fragments: Data[] = [];
  let page = query;
  for (;;) {
    const result = await read(page);
    if (!active()) return;
    if (!result.ok) return result;
    const { data } = result;
    if (query.kind === 'seed' && typeof data.brief !== 'string')
      throw new Error(t('invalidSeedDetailsTryAgainLater'));
    if (
      query.kind === 'announcement' &&
      (typeof data.title !== 'string' || typeof data.content !== 'string')
    )
      throw new Error(t('invalidAnnouncement'));
    fragments.push(shareTownData(previous[fragments.length], { ...data, id: query.id }));
    if (!refresh || fragments.length >= previous.length || data.has_more !== true) break;
    const offset = Number(data.offset || 0) + [...str(data.content)].length;
    if (offset <= Number(page.offset || 0)) break;
    page = { ...query, offset };
  }
  return { ok: true as const, query: page, fragments };
}
