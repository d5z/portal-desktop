import { listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { useEffect, useEffectEvent, useState } from 'react';
import { type TownModel } from '../models/town';
import { str } from '../models/data';
import { CatalogDetail, LocalKitDetail, Pagination } from './catalog';
import {
  PLUGIN_CAPABILITIES,
  officialPluginPathPrefix,
  pluginUpgradeAvailable,
} from '../../../shared/plugins/manifest';
import type { ToolEntry } from '../models/tool-library';
import type { PluginsModel } from '../../plugins/model';
import { PluginCard } from '../../plugins/page';
import { dshRuntime } from '../../plugins/dsh/runtime';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';

import { toolPage } from '../models/pagination';

export function ToolsLibrary({ town }: { town: TownModel }) {
  return town.groveKind === 'plugin' ? <PluginLibrary town={town} /> : <ToolCatalog town={town} />;
}

function PluginLibrary({ town }: { town: TownModel }) {
  const [kind, setKind] = useState<'dsh' | 'town'>(town.pluginKind);
  useEffect(() => {
    dshRuntime.managerNavigate = () => {
      town.pluginKind = 'dsh';
      setKind('dsh');
    };
    return () => {
      dshRuntime.managerNavigate = undefined;
      dshRuntime.closeManager();
    };
  }, [town]);
  const { plugins } = town;
  const importLocal = async () => {
    const api = plugins?.api;
    if (!api) return;
    const id = await plugins.act(() => api.importLocal());
    if (!id) return;
    town.setSearch('');
    const page = toolPage(town, `plugin:${id}`);
    town.offset = page.offset;
    town.selectTool(page.items.find((entry) => entry.plugin?.manifest.id === id));
  };
  return (
    <div className="plugin-library">
      <SegmentedTabs
        className="plugin-library-tabs"
        label={t('pluginType')}
        value={kind}
        options={(
          [
            ['town', t('officialPlugins')],
            ['dsh', commonText('thirdPartyPlugins')],
          ] as const
        ).map(([value, label]) => ({
          value,
          label,
          id: `plugin-type-${value}`,
          controls: `plugin-library-${value}`,
        }))}
        onChange={(value) => {
          town.pluginKind = value;
          setKind(value);
        }}
      />
      <div
        id="plugin-library-dsh"
        role="tabpanel"
        aria-labelledby="plugin-type-dsh"
        hidden={kind !== 'dsh'}
      >
        {kind === 'dsh' && <div className="dsh-library-host" ref={dshRuntime.setManagerHost} />}
      </div>
      <div
        id="plugin-library-town"
        role="tabpanel"
        aria-labelledby="plugin-type-town"
        hidden={kind !== 'town'}
      >
        <div className="town-plugin-toolbar">
          <p>{t('manageTownPluginsAndLocalExtensions')}</p>
          <input
            type="search"
            aria-label={t('searchTownPlugins')}
            placeholder={t('pluginSearchPlaceholder')}
            value={town.search}
            onChange={(event) => town.setSearch(event.target.value)}
          />
          <label className="tools-local-filter">
            <input
              type="checkbox"
              checked={town.localOnly}
              onChange={(event) => town.setLocalOnly(event.target.checked)}
            />
            {t('localOnly')}
          </label>
          {plugins?.api && (
            <button className="primary" disabled={plugins.busy} onClick={importLocal}>
              {t('importPluginFolder')}
            </button>
          )}
          {plugins && (
            <button className="secondary" onClick={() => plugins.showCommands(true)}>
              {t('quickActions')}
            </button>
          )}
        </div>
        <ToolCatalog town={town} />
        <div className="plugin-library-pagination">
          <Pagination town={town} />
        </div>
      </div>
    </div>
  );
}

function ToolCatalog({ town }: { town: TownModel }) {
  const { items: visible } = toolPage(town);
  const search = town.search.trim();
  const plugin = town.groveKind === 'plugin';
  const stage = !plugin && !town.localOnly && Boolean(town.groveStatus);
  const filtered = stage || town.localOnly || (!plugin && Boolean(town.groveKind));
  const selected = town.toolSelection;
  const entry =
    visible.find((item) => item.key === selected) ||
    (town.localKit ? visible.find((item) => item.kit?.name === town.localKit?.name) : undefined) ||
    visible[0];
  const remoteId =
    entry?.remote && !entry.kit && !entry.plugin && !entry.official
      ? str(entry.remote.id)
      : undefined;
  // List refreshes may restore a cached detail without changing the visible key.
  // Reconcile resource identity too, including requests cancelled by a refresh.
  const needsSelection =
    selected !== (entry?.key || '') ||
    Boolean(entry?.kit && town.localKit?.name !== entry.kit.name) ||
    (remoteId !== undefined &&
      (town.selectedId !== remoteId ||
        (!town.detailLoading &&
          !town.detailError &&
          (town.detail?.query.kind !== 'kit' || town.detail.query.id !== remoteId))));
  const selectEntry = useEffectEvent(() => town.selectTool(entry));
  useEffect(() => {
    if (needsSelection) selectEntry();
  }, [entry?.key, remoteId, needsSelection, town]);
  return (
    <>
      {town.plugins?.error && <p role="alert">{town.plugins.error}</p>}
      {town.plugins?.library.problems.map((problem) => (
        <p role="alert" key={problem}>
          {problem}
        </p>
      ))}
      {town.tools.error && (
        <p role="alert">
          {t('localKit')}
          {town.tools.error}
        </p>
      )}
      {town.tools.appsError && (
        <p role="alert">
          {t('localApp')}
          {town.tools.appsError}
        </p>
      )}
      {!town.localOnly && town.error && (
        <p role="status">
          {t('groveUnavailable')}
          {town.error.message}
          {t('localToolsAreStillAvailable')}
          <button className="text-button" onClick={() => void town.load(true)}>
            {commonText('retry')}
          </button>
        </p>
      )}
      <div className="catalog-split tools-library">
        <div className="catalog-list">
          {visible.map((item) => (
            <button
              className={`catalog-item${item.key === entry?.key ? ' selected' : ''}`}
              key={item.key}
              onClick={() => {
                if (item.key !== entry?.key) town.selectTool(item);
              }}
            >
              <strong className="catalog-title">{item.name}</strong>
              <p>{item.description}</p>
              <span className="grove-tag-row">
                <span className="mini-tag">
                  {{ app: 'App', kit: 'Kit', plugin: 'Plugin' }[item.kind]}
                </span>
                {item.local && <span className="mini-tag">{t('availableLocally')}</span>}
                {item.plugin && (
                  <span className="mini-tag">
                    {item.plugin.enabled ? t('enabled') : t('disabled')}
                  </span>
                )}
                {item.official &&
                  item.plugin &&
                  pluginUpgradeAvailable(item.official.version, item.plugin.manifest.version) && (
                    <span className="mini-tag">{t('updateAvailable')}</span>
                  )}
              </span>
            </button>
          ))}
          {!visible.length &&
            (town.loading && !town.localOnly ? (
              <p className="empty-inline" role="status">
                {t('loadingGrove')}
              </p>
            ) : !town.error || town.localOnly ? (
              <EmptyResults
                title={
                  search || filtered
                    ? plugin
                      ? t('noMatchingPlugins')
                      : t('noMatchingTools')
                    : plugin
                      ? t('noOfficialPlugins')
                      : t('toolLibraryEmpty')
                }
                description={
                  search || filtered
                    ? t('tryAnotherKeywordOrFilter')
                    : t('availableItemsAppearHere')
                }
                icon={search || filtered ? undefined : 'rail-kits'}
                action={
                  search || filtered
                    ? {
                        label: filtered
                          ? search
                            ? t('clearSearchAndFilters')
                            : commonText('clearFilters')
                          : commonText('clearSearch'),
                        onClick: () => {
                          if (!plugin) {
                            town.groveKind = '';
                            town.groveStatus = '';
                          }
                          town.setSearch('');
                          if (town.localOnly) town.setLocalOnly(false);
                          else if (stage) void town.load();
                        },
                      }
                    : undefined
                }
              />
            ) : null)}
        </div>
        <div className="catalog-detail">
          {entry?.official && town.plugins ? (
            <OfficialPluginDetail entry={entry} plugins={town.plugins} />
          ) : entry?.plugin && town.plugins ? (
            <PluginCard model={town.plugins} plugin={entry.plugin} />
          ) : entry?.kit ? (
            <LocalKitDetail town={town} kit={entry.kit} />
          ) : entry?.remote ? (
            <CatalogDetail key={remoteId} town={town} expectedId={remoteId} />
          ) : entry?.app ? (
            <>
              <h2>{entry.name}</h2>
              <p>{entry.description}</p>
              <code className="local-path">{entry.app.path}</code>
            </>
          ) : (
            <p className="detail-placeholder">{t('selectAToolToSeeDetails')}</p>
          )}
          {entry?.kind === 'app' && town.api.associateApp && (
            <div className="kit-actions">
              <button
                className="secondary"
                onClick={() =>
                  void town.run(async () => {
                    await town.api.associateApp!({
                      id: entry.app?.id || str(entry.remote?.id),
                      name: entry.name,
                    });
                    await town.tools.refreshApps();
                  })
                }
              >
                {entry.app ? t('relinkLocalApp') : t('linkLocalApp')}
              </button>
              {entry.app && (
                <button
                  className="secondary"
                  onClick={() =>
                    void town.run(async () => {
                      await town.api.unlinkApp!(entry.app!.id);
                      await town.tools.refreshApps();
                    })
                  }
                >
                  {t('unlinkLocalApp')}
                </button>
              )}
              <p className="field-help">{t('chooseAnInstalledAppToConfirm')}</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function OfficialPluginDetail({ entry, plugins }: { entry: ToolEntry; plugins: PluginsModel }) {
  const release = entry.official!;
  const current = entry.plugin;
  const update = !current || pluginUpgradeAvailable(release.version, current.manifest.version);
  const action = plugins.api && update && (
    <button
      className="primary"
      disabled={plugins.busy}
      onClick={() =>
        void plugins.act(async () => {
          const response = await fetch(`beings://desktop${officialPluginPathPrefix}${release.id}`, {
            method: 'POST',
          });
          if (!response.ok)
            throw new Error(
              (await response.json()).error ||
                t('pluginInstallationRequestFailedStatus', { status: response.status }),
            );
        })
      }
    >
      {current ? t('updateToVVersion', { version: release.version }) : t('installPlugin')}
    </button>
  );
  if (current) return <PluginCard model={plugins} plugin={current} update={action} />;
  return (
    <article className="plugin-card">
      <h3>
        {release.name} <span className="mini-tag">Plugin</span>
      </h3>
      <p>{release.description}</p>
      <p className="card-meta">
        {release.author} · v{release.version} {t('builtIn')}
      </p>
      <details className="plugin-permissions">
        <summary>{t('pluginPermissions')}</summary>
        <p className="field-help">
          {release.capabilities
            .map((capability) => PLUGIN_CAPABILITIES[capability])
            .join(listSeparator)}
        </p>
      </details>
      <div className="plugin-actions">{action}</div>
    </article>
  );
}
