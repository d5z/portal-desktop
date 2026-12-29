import type { WebScenes } from './scenes';
import type { WebSearchResult } from './search';

export function SearchMatches({
  entries,
  group,
  mainTitle,
  onSelect,
}: {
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

  return entries.map(({ id, sceneId, text }) => {
    const seq = Number(id.slice('history-'.length));
    const title = titles.get(sceneId);
    return (
      <button key={id} onClick={() => onSelect(sceneId, seq)}>
        <small>
          {title && duplicates.has(title) ? `${title} · ${sceneId}` : title || sceneId || `#${seq}`}
        </small>
        {text}
      </button>
    );
  });
}
