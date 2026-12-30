import { SearchResultContent } from '../desktop/renderer/shared/components/search-result-content';
import { t } from '../desktop/renderer/locales/app';
import type { WebScenes } from './scenes';
import type { WebSearchResult } from './search';

export function SearchMatches({
  query = '',
  current,
  entries,
  group,
  mainTitle,
  onSelect,
}: {
  query?: string;
  current?: { sceneId: string; seq: number };
  entries: readonly WebSearchResult['entries'][number][];
  group?: WebScenes;
  mainTitle: string;
  onSelect: (sceneId: string, seq: number) => void;
}) {
  const titles = new Map<string, string>();
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  group?.scenes.forEach((scene, index) => {
    const title =
      index === 0 && group.generatedMainTitle ? mainTitle : scene.scene_meta.scene_label.trim();
    if (seen.has(title)) duplicates.add(title);
    seen.add(title);
    titles.set(scene.scene_id, title);
  });

  return entries.map(({ id, sceneId, text, role, at }) => {
    const seq = Number(id.slice('history-'.length));
    const title = titles.get(sceneId);
    return (
      <button
        key={id}
        data-search-hit={id + '/' + sceneId}
        className="chat-search-result"
        title={text}
        aria-current={current?.sceneId === sceneId && current.seq === seq ? true : undefined}
        onClick={() => onSelect(sceneId, seq)}
      >
        <SearchResultContent
          title={
            title && duplicates.has(title) ? `${title} · ${sceneId}` : title || sceneId || `#${seq}`
          }
          author={role ? (role === 'user' ? t('you') : 'Being') : undefined}
          text={text}
          query={query.trim()}
          at={at}
        />
      </button>
    );
  });
}
