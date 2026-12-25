import { useEffect, useState, type ReactNode } from 'react';
import { t } from '../../locales/app';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { beingTabs } from './workspace-options';
import styles from './being-pager.module.scss';

export const BEING_PANEL_WIDTH = 324;
export type BeingTab = ReturnType<typeof beingTabs>[number][0];

// Request the library only on its first visit. Keep its search and folder across tabs.
function LibraryPage({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  return active || visited ? children : null;
}

export function BeingPager({
  value,
  onChange,
  pages,
  web = false,
  active = true,
}: {
  value: BeingTab;
  onChange: (tab: BeingTab) => void;
  pages: Record<BeingTab, ReactNode>;
  web?: boolean;
  active?: boolean;
}) {
  const tabs = beingTabs().map(([key, label]) => ({
    value: key,
    label,
    id: web ? 'web-tab-' + key : `being-${key}-tab`,
    controls: web ? 'web-panel-' + key : `being-${key}-panel`,
  }));
  const index = tabs.findIndex((tab) => tab.value === value);
  return (
    <>
      <SegmentedTabs
        className="being-tabs"
        label={t('beingInfoSections')}
        value={value}
        onChange={onChange}
        options={tabs}
      />
      <div
        className={web ? `web-home-content ${styles.clip}` : styles.clip}
        id={web ? 'web-home-content' : undefined}
      >
        <div
          data-being-track=""
          className={styles.track}
          style={{ transform: `translateX(${-100 * index}%)` }}
        >
          {tabs.map(({ value: key, id, controls }) => {
            const selected = key === value;
            return (
              <div
                key={key}
                className={selected ? `${styles.page} being-info-content` : styles.page}
                inert={!selected}
                aria-hidden={!selected}
              >
                <section id={controls} role="tabpanel" tabIndex={0} aria-labelledby={id}>
                  {key === 'library' ? (
                    <LibraryPage active={selected && active}>{pages.library}</LibraryPage>
                  ) : (
                    pages[key]
                  )}
                </section>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
