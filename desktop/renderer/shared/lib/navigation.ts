import { localized } from '../../../shared/i18n';
import { t } from '../locales/common';
import { validTownIdentity } from '../../../shared/town/identity';
import { workStages, type WorkStage } from '../../../shared/work/domain';
import {
  isWorkProjectId,
  workGoalId,
  workItemId,
  workRequestId,
  workResultId,
  workSessionId,
} from '../../../shared/work/location';
export { isWorkProjectId } from '../../../shared/work/location';

// Hide navigation entries without invalidating saved pins or direct links.
export const showTownEntry = (view: string) => view !== 'announcements';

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
type WorkDraftAction =
  | { kind: 'read' | 'project' | 'plan' | 'continue' }
  | { kind: 'run' | 'result' | 'accept' | 'assign' | 'share'; value: string }
  | { kind: 'stage'; value: WorkStage };

export function workMentionMarkdown(label: string, href: string) {
  return `[${label.replace(/[\r\n]+/g, ' ').replace(/[\\[\]`*_~!<&]/g, '\\$&')}](${href})`;
}

export function workDraftLink(
  title: string,
  id: string,
  action: WorkDraftAction = { kind: 'read' },
) {
  const scope =
    'value' in action ? `${action.kind}=${encodeURIComponent(action.value)}` : action.kind;
  return workMentionMarkdown(`@${title.slice(0, 200)}`, `beings://work/${id}#${scope}`);
}

export function workDraftReference(raw: string): (WorkDraftAction & { id: string }) | undefined {
  const link =
    /^beings:\/\/work\/([a-zA-Z0-9_-]{1,180})#(read|project|plan|continue|run|result|accept|assign|share|stage)(?:=([a-zA-Z0-9_:%-]{1,960}))?$/.exec(
      raw,
    );
  if (!link) return;
  const [, id, kind, encoded] = link;
  if (kind === 'project' && !encoded && isWorkProjectId(id)) return { id, kind };
  const item = workItemId.test(id);
  const session = workSessionId.test(id);
  const goal = workGoalId.test(id);
  if ((kind === 'plan' || kind === 'continue') && !encoded && (item || goal)) return { id, kind };
  if (kind === 'read' && !encoded && (item || session || goal)) return { id, kind };
  if (kind === 'run' && item && encoded && workRequestId.test(encoded))
    return { id, kind, value: encoded };
  if (kind === 'stage' && item && encoded && Object.hasOwn(workStages, encoded))
    return { id, kind, value: encoded as WorkStage };
  if (
    (kind === 'assign' || kind === 'share') &&
    item &&
    encoded?.startsWith('t_') &&
    validTownIdentity(encoded)
  )
    return { id, kind, value: encoded };
  if (((kind === 'result' && (item || session)) || (kind === 'accept' && item)) && encoded) {
    const resultId = encoded.replace(/%3A/gi, ':');
    if (workResultId.test(resultId)) return { id, kind, value: resultId };
  }
}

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
  if (!Object.hasOwn(placeNames(), target.view)) return false;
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
  if (
    !raw.startsWith('https://beings.town/') &&
    !/^\/(?:api\/)?(?:scrolls|embers|grove|bonfire|fireside|messages|seeds|announcements|contacts)(?:[/?#]|$)/.test(
      raw,
    )
  )
    return null;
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
