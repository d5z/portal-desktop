import { t } from '../../locales/town';
import type { TownModel } from '../models/town';

/** Shared link controls for scrolls, books and seeds. */
export function ReadingActions({ town, route }: { town: TownModel; route: string }) {
  return (
    <div className="reading-actions" aria-label={t('documentActions')}>
      <button
        className="secondary"
        onClick={() =>
          void town.run(async () => {
            await town.api.copyText(`https://beings.town${route}`);
            town.toast(t('linkCopied'));
          })
        }
      >
        {t('copyLink')}
      </button>
      <button
        className="secondary"
        onClick={() => void town.run(() => town.api.openTownLink(route))}
      >
        {t('openInBrowser')}
      </button>
    </div>
  );
}
