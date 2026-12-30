import { TOWN_ENABLED } from '../../../shared/environment';
import { localized } from '../../../shared/i18n';
import { t } from '../locales/common';
import { workDraftReference } from '../../../shared/work/references';
import {
  isWorkProjectId,
  workGoalId,
  workItemId,
  workResultId,
  workSessionId,
} from '../../../shared/work/location';
export { isWorkProjectId } from '../../../shared/work/location';

export const canOpenView = (view: string) =>
  TOWN_ENABLED || ['chat', 'work', 'portal', 'plugins', 'ui-examples'].includes(view);

// On Town builds announcements still support direct links, but have no rail entry.
export const showTownEntry = (view: string) => TOWN_ENABLED && view !== 'announcements';

export const placeNames = localized(
  () =>
    ({
      bonfire: t('bonfire'),
      firesides: t('firesides'),
      mail: t('directMessages'),
      announcements: t('announcements'),
      contacts: t('contacts'),
      seeds: t('seedGarden'),
      embers: t('bookshelf'),
      scrolls: t('scrolls'),
      kits: t('kitLibrary'),
      portal: t('portalSettings'),
      work: t('work'),
    }) as const,
);
export type PlaceView = keyof ReturnType<typeof placeNames>;
export interface PlaceTarget {
  view: PlaceView;
  id?: string;
  resultId?: string;
}
export {
  workDraftLink,
  workDraftReference,
  workMentionMarkdown,
} from '../../../shared/work/references';

export function workTaskReferences(text: string) {
  return [
    ...text.matchAll(
      /(?<![a-zA-Z0-9_-])(?:goal_|work_|sub_|agent_(?:codex|agv(?:_local)?|gemini(?:_history_[0-9a-f]{16})?|claude(?:_history)?)_|agent_deepseek_session-)[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?![a-zA-Z0-9_-])/g,
    ),
  ].map((match) => ({ id: match[0], index: match.index }));
}
export function validPlaceTarget(value: unknown): value is PlaceTarget {
  if (!value || typeof value !== 'object') return false;
  const target = value as PlaceTarget;
  if (!Object.hasOwn(placeNames(), target.view) || !canOpenView(target.view)) return false;
  if (target.view === 'work')
    return target.resultId === undefined
      ? target.id === undefined ||
          (typeof target.id === 'string' &&
            (isWorkProjectId(target.id) ||
              workGoalId.test(target.id) ||
              workItemId.test(target.id) ||
              workSessionId.test(target.id)))
      : typeof target.id === 'string' &&
          (workSessionId.test(target.id) || workItemId.test(target.id)) &&
          typeof target.resultId === 'string' &&
          workResultId.test(target.resultId);
  if (target.id === undefined) return true;
  if (typeof target.id !== 'string') return false;
  return target.view === 'firesides'
    ? /^\d{1,16}$/.test(target.id)
    : ['scrolls', 'embers', 'kits', 'seeds', 'announcements'].includes(target.view) &&
        /^[a-zA-Z0-9_-]{1,160}$/.test(target.id) &&
        (target.view !== 'seeds' || target.id !== 'help') &&
        (target.view !== 'announcements' || !['help', 'mentions', 'subscribe'].includes(target.id));
}
// Relative Town routes also resemble extensionless local files in Markdown.
export const isTownLink = (raw: string) =>
  /^https:\/\/beings\.town(?:[/?#]|$)/i.test(raw) ||
  /^\/(?:api\/)?(?:scrolls|embers|grove|bonfire|fireside|messages|seeds|announcements|contacts)(?:[/?#]|$)/.test(
    raw,
  );

// Only established Town read routes become desktop destinations. Other links stay links.
export function placeFromURL(raw: string): PlaceTarget | null {
  if (raw.startsWith('beings://subagent/sub_')) {
    const target = { view: 'work', id: raw.slice('beings://subagent/'.length) };
    return validPlaceTarget(target) ? target : null;
  }
  if (raw.startsWith('beings://work/')) {
    const reference = workDraftReference(raw);
    const target = {
      view: 'work',
      id: reference?.id || raw.slice('beings://work/'.length),
      ...(reference?.kind === 'result' ? { resultId: reference.value } : {}),
    };
    return validPlaceTarget(target) ? target : null;
  }
  if (!TOWN_ENABLED || !isTownLink(raw)) return null;
  try {
    const url = new URL(raw, 'https://beings.town');
    if (
      url.origin !== 'https://beings.town' ||
      url.username ||
      url.password ||
      url.searchParams.has('token')
    )
      return null;
    const path = url.pathname.replace(/\/$/, '');
    const announcement = /^\/api\/announcements\/([a-zA-Z0-9_-]{1,160})$/.exec(path);
    if (announcement && !['help', 'mentions', 'subscribe'].includes(announcement[1]))
      return { view: 'announcements', id: announcement[1] };
    const seed = /^\/(?:api\/)?seeds\/([a-zA-Z0-9_-]{1,160})$/.exec(path);
    if (seed && seed[1] !== 'help') return { view: 'seeds', id: seed[1] };
    const resource = /^\/api\/(scrolls|embers|grove)\/([a-zA-Z0-9_-]{1,160})$/.exec(path);
    if (resource && !['help', 'search'].includes(resource[2])) {
      return {
        view: ({ scrolls: 'scrolls', embers: 'embers', grove: 'kits' } as const)[
          resource[1] as 'scrolls' | 'embers' | 'grove'
        ],
        id: resource[2],
      };
    }
    if (path === '/api/fireside/hear') {
      const id = url.searchParams.get('fireside_id');
      return id && /^\d{1,16}$/.test(id) ? { view: 'firesides', id } : { view: 'firesides' };
    }
    const routes: Record<string, PlaceView> = {
      '/bonfire': 'bonfire',
      '/api/bonfire/hear': 'bonfire',
      '/fireside': 'firesides',
      '/api/fireside/list': 'firesides',
      '/messages': 'mail',
      '/api/messages': 'mail',
      '/embers': 'embers',
      '/api/embers': 'embers',
      '/scrolls': 'scrolls',
      '/api/scrolls': 'scrolls',
      '/grove': 'kits',
      '/api/grove': 'kits',
      '/seeds': 'seeds',
      '/api/seeds': 'seeds',
      '/api/announcements': 'announcements',
      '/api/contacts': 'contacts',
    };
    return routes[path] ? { view: routes[path] } : null;
  } catch {
    return null;
  }
}
