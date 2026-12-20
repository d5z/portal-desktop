import { useEffect, useState } from 'react';
import { Icon } from '../desktop/renderer/shared/icons/icon';
import { ConnectorIcon } from '../desktop/renderer/shared/components/connector-icon';
import { EmptyResults } from '../desktop/renderer/shared/components/empty-results';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { t as home } from '../desktop/renderer/locales/home';
import { list } from '../desktop/renderer/town/models/data';
import { collectTownPages } from '../desktop/renderer/town/models/pagination';
import { toolEntries, type ToolEntry } from '../desktop/renderer/town/models/tool-library';
import type { TownModel } from '../desktop/renderer/town/models/town';
import { t } from './locales';

// Grove publishes descriptions, not this computer's installation state.
export function GroveDirectory({
  town,
  plugins = false,
  query = '',
}: {
  town: TownModel;
  plugins?: boolean;
  query?: string;
}) {
  const [entries, setEntries] = useState<ToolEntry[]>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState('');
  useEffect(() => {
    let active = true;
    setFailed(false);
    setEntries(undefined);
    void collectTownPages(
      { kind: 'grove' },
      (page) => town.api.town(page),
      () => active,
    )
      .then((result) => {
        if (!active) return;
        if (!result.ok) throw Error();
        setEntries(toolEntries(list(result.data, 'kits'), [], [], []));
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [town, revision]);
  const filter = (plugins ? search : query).trim().toLocaleLowerCase();
  const items = entries?.filter(
    (item) =>
      (item.kind === 'plugin') === plugins &&
      (item.name + ' ' + item.description).toLocaleLowerCase().includes(filter),
  );
  return (
    <section className="connector-group web-grove-directory">
      {plugins && (
        <div className="connector-toolbar">
          <label className="connector-search">
            <input
              type="search"
              placeholder={t('searchPlugins')}
              aria-label={t('searchPlugins')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button className="secondary" onClick={() => setRevision((value) => value + 1)}>
            {common('refresh')}
          </button>
        </div>
      )}
      <h3>{plugins ? t('grovePlugins') : t('groveMarketplace')}</h3>
      {plugins && <p className="field-help">{t('pluginDesktop')}</p>}
      {failed ? (
        <EmptyResults
          compact
          title={t('groveLoadFailed')}
          action={{ label: common('retry'), onClick: () => setRevision((value) => value + 1) }}
        />
      ) : !items ? (
        <p role="status">{home('loadingGroup')}</p>
      ) : !items.length ? (
        <EmptyResults compact title={t('noGroveItems')} />
      ) : (
        <div className="connector-grid">
          {items.map((item) => {
            const heading = (
              <>
                <ConnectorIcon name={item.name} />
                <span className="connector-card-copy">
                  <strong>{item.name}</strong>
                  {item.description && <small aria-hidden="true">{item.description}</small>}
                </span>
              </>
            );
            return item.description ? (
              <details key={item.key}>
                <summary className="connector-card is-clickable">
                  {heading}
                  <Icon className="connector-line-icon" name="chevron-down-16" aria-hidden="true" />
                </summary>
                <p>{item.description}</p>
              </details>
            ) : (
              <article key={item.key} className="connector-card">
                {heading}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
