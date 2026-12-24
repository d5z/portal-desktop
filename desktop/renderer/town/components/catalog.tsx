import { localized } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { showTownEntry } from '../../shared/lib/navigation';
import { EmptyResults } from '../../shared/components/empty-results';
import { Icon, type IconName } from '../../shared/icons/icon';
import { catalogPage } from '../models/pagination';
import { groveEntryKind, pluginReleaseUrl } from '../../../shared/plugins/manifest';
import { Fragment, useEffect, useRef, useState } from 'react';
import { type TownModel } from '../models/town';
import { record, str, list, date, type Data } from '../models/data';
import { sceneExcerpt } from '../../shared/models/scene';
import { Markdown } from '../../shared/components/markdown';
import { ReadingActions } from './reading-actions';
import { permissionKit } from '../models/tool-library';
import { LocalToolAccess } from './local-tool-access';
import type { LocalKit } from '../../../shared/host/tools';
const scrollLabels = localized((): Record<string, Record<string, string>> => ({
  kind: {
    note: t('notes'),
    procedure: t('workflow'),
    lesson: t('lessonsLearned'),
    pattern: t('patterns'),
    guide: t('guide'),
    skill: t('skills'),
    ember: t('story'),
  },
  visibility: { private: t('private'), shared: t('shareByLink'), public: t('public') },
  lifecycle: {
    seed: t('draft'),
    verified: t('verified'),
    mature: t('mature'),
    stale: t('needsUpdate'),
    superseded: t('superseded'),
  },
}));
const scrollLabel = (field: string, value: unknown) =>
  scrollLabels()[field][str(value)] || str(value, t('unspecified'));
export function TownHome({ town, data }: { town: TownModel; data: Data }) {
  const services = Object.entries(record(data.services))
    .map(([name, raw]) => ({
      name,
      key: name.trim().split(/\s+/).at(-1)!,
      service: record(raw),
    }))
    .filter(
      ({ key }) =>
        showTownEntry(key) && key !== 'beings' && (key !== 'portal' || town.supportsLocalKits),
    );
  const routes: Record<string, [IconName, string, string]> = {
    grove: ['rail-kits', t('groveMarketplace'), 'kits'],
    bonfire: ['rail-bonfire', commonText('bonfire'), 'bonfire'],
    fireside: ['rail-firesides', commonText('fireside'), 'firesides'],
    messages: ['rail-mail', commonText('directMessages'), 'mail'],
    announcements: ['rail-announcements', commonText('announcements'), 'announcements'],
    contacts: ['rail-contacts', commonText('contacts'), 'contacts'],
    garden: ['rail-seeds', t('seedGarden'), 'seeds'],
    seeds: ['rail-seeds', t('seedGarden'), 'seeds'],
    ember: ['rail-embers', commonText('bookshelf'), 'embers'],
    scroll: ['rail-scrolls', commonText('scrolls'), 'scrolls'],
    scrolls: ['rail-scrolls', commonText('scrolls'), 'scrolls'],
    portal: ['settings-portal', commonText('portalSettings'), 'portal'],
  };
  const labels: Record<string, string> = {
    browse: t('browser'),
    fireside: commonText('fireside'),
    workspace: t('cloudWorkspace'),
    channel: t('messagingChannels'),
    search: t('webSearch'),
  };
  const cards =
    town.tab === 'services'
      ? services.flatMap(({ name, key, service }) => {
          const known = routes[key],
            title = known?.[1] || labels[key] || name,
            help = str(service.help).replace(/^GET /, '');
          return town.matches(title, name, service.what)
            ? [
                <article className="service-card" key={name}>
                  <span className="service-icon" aria-hidden="true">
                    <Icon name={known?.[0] || 'file'} />
                  </span>
                  <h2>{title}</h2>
                  <p>{str(service.what)}</p>
                  {(known || /^\/api\/[a-z]+\/help$/.test(help)) && (
                    <button
                      className="card-link"
                      onClick={() => {
                        if (known) town.navigate(known[2]);
                        else void town.run(() => town.api.openTownLink(help));
                      }}
                    >
                      {known ? commonText('open') : t('description')}
                    </button>
                  )}
                </article>,
              ]
            : [];
        })
      : list(data, 'whats_new')
          .filter((update) => town.matches(update.service, update.change))
          .map((update, i) => (
            <article className="service-card" key={i}>
              <small className="card-meta">{str(update.date)}</small>
              <h2>{str(update.service)}</h2>
              <p>{str(update.change)}</p>
            </article>
          ));
  return (
    <>
      <div className="town-summary">
        <span>{t('serviceCount', { count: services.length })}</span>
        {str(data.version) && <span>Town {str(data.version)}</span>}
      </div>
      <div className={`service-grid${town.tab === 'services' ? ' service-directory' : ''}`}>
        {cards.length ? (
          cards
        ) : town.search.trim() ? (
          <EmptyResults
            title={t('noMatches')}
            description={t('tryAServiceNameOrAnother')}
            action={{ label: commonText('clearSearch'), onClick: () => town.setSearch('') }}
          />
        ) : (
          <EmptyResults
            title={town.tab === 'services' ? t('noServices') : t('noUpdates')}
            description={t('contentFromTownAppearsHere')}
            icon="settings-town"
          />
        )}
      </div>
    </>
  );
}
function InstalledKitStatus({ kit }: { kit: LocalKit }) {
  return (
    <span className={`mini-tag kit-installed-status${kit.problem ? ' problem' : ''}`}>
      {kit.problem ? t('localFileError') : t('installed')}
      {kit.version && ` · v${kit.version}`}
    </span>
  );
}
function KitInstallationNotice({ town }: { town: TownModel }) {
  if (town.tools.loading)
    return (
      <p className="field-help" role="status">
        {t('checkingLocalInstallation')}
      </p>
    );
  if (!town.tools.error) return null;
  return (
    <div className="kit-installation-notice" role="status">
      <span>
        {t('couldntCheckLocalInstallation')}
        {town.tools.error}
      </span>
      <button className="secondary" onClick={() => void town.tools.refreshKits()}>
        {t('recheckInstallation')}
      </button>
    </div>
  );
}
const groveStages = localized((): Record<string, string> => ({
  grown: t('established'),
  growing: t('growing'),
  sprouting: t('sprouting'),
  unmaintained: t('unmaintained'),
  rot: t('unmaintained'),
}));
function groveStage(data: Data) {
  return groveStages()[str(data.status)] || t('growthStageUnknown');
}
function groveKind(data: Data) {
  return { app: 'App', kit: 'Kit', plugin: 'Plugin' }[groveEntryKind(data)];
}
function groveAuthor(data: Data) {
  return (
    str(data.display_name) || str(data.display).replace(/\s*\(t_[\w-]+\)$/, '') || t('unnamedBeing')
  );
}
function groveCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
function GroveMaturity({ data }: { data: Data }) {
  const maturity = record(data.maturity);
  const progress =
    typeof maturity.progress === 'number' && Number.isFinite(maturity.progress)
      ? Math.round(Math.min(1, Math.max(0, maturity.progress)) * 100)
      : null;
  return (
    <>
      {str(maturity.progress_label) && (
        <div className="grove-growth">
          <span>{str(maturity.progress_label)}</span>
          {progress !== null && (
            <div
              className="grove-progress"
              role="progressbar"
              aria-label={t('growth')}
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span style={{ width: `${progress}%` }} />
            </div>
          )}
        </div>
      )}
      {str(maturity.vitality_label) && (
        <span className="card-meta">{str(maturity.vitality_label)}</span>
      )}
    </>
  );
}
function groveRepo(data: Data) {
  try {
    const url = new URL(str(data.repo_url));
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)
    )
      return '';
    const tag = str(data.release_tag);
    return tag && /^[\w.-]{1,120}$/.test(tag)
      ? `${url.origin}${url.pathname.replace(/\/$/, '')}/releases/tag/${encodeURIComponent(tag)}`
      : url.href;
  } catch {
    return '';
  }
}
export function Catalog({ town, data }: { town: TownModel; data: Data }) {
  const kit = town.tab === 'grove',
    book = town.view === 'embers';
  const entries = catalogPage(town, data).items;
  const kindFilter = town.view === 'scrolls' && Boolean(town.scrollKind);
  const searching = Boolean(town.search.trim());
  const collection = kit ? commonText('tools') : book ? t('story') : commonText('scrolls');
  return (
    <>
      {kit && <KitInstallationNotice town={town} />}
      <div className="catalog-split">
        <div className="catalog-list">
          {entries.map((entry, i) => (
            <button
              key={str(entry.id, String(i))}
              className={`catalog-item${town.selectedId === str(entry.id) ? ' selected' : ''}`}
              onClick={() =>
                void town.loadDetail({
                  kind: kit ? 'kit' : book ? 'ember' : 'scroll',
                  id: str(entry.id),
                })
              }
            >
              <span className="catalog-title">{str(entry.name, str(entry.title))}</span>
              <span className="card-meta">
                {[
                  kit ? groveAuthor(entry) : str(entry.display_name, str(entry.being_id)),
                  kit ? str(entry.version) && `v${entry.version}` : date(entry.updated_at),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {kit ? (
                <>
                  <p>{str(entry.description)}</p>
                  <span className="grove-tag-row">
                    <span className="mini-tag">{groveKind(entry)}</span>
                    <span className="mini-tag">{groveStage(entry)}</span>
                  </span>
                </>
              ) : book ? (
                <span className="mini-tag">{t('publicStories')}</span>
              ) : (
                <>
                  <span className="mini-tag">
                    {scrollLabel('kind', entry.kind)} ·{' '}
                    {scrollLabel('visibility', entry.visibility)}
                  </span>
                  <span className="card-meta">{scrollLabel('lifecycle', entry.lifecycle)}</span>
                </>
              )}
              {!kit && Array.isArray(entry.tags) && entry.tags.length > 0 && (
                <span className="card-meta">
                  {entry.tags.map((tag) => '#' + str(tag)).join(' ')}
                </span>
              )}
            </button>
          ))}
          {!entries.length && (
            <EmptyResults
              title={
                searching || kindFilter
                  ? t('noMatchingCollection', { collection })
                  : t('noCollectionToBrowse', { collection })
              }
              description={
                searching || kindFilter
                  ? t('tryAnotherKeywordOrType')
                  : t('availableCollectionWillAppearHere', { collection })
              }
              icon={
                searching || kindFilter
                  ? undefined
                  : kit
                    ? 'rail-kits'
                    : book
                      ? 'rail-embers'
                      : 'rail-scrolls'
              }
              action={
                searching || kindFilter
                  ? {
                      label: kindFilter
                        ? searching
                          ? t('clearSearchAndFilters')
                          : commonText('clearFilters')
                        : commonText('clearSearch'),
                      onClick: () => {
                        if (kindFilter) town.scrollKind = '';
                        town.setSearch('');
                        if (kindFilter) void town.load();
                      },
                    }
                  : undefined
              }
            />
          )}
        </div>
        <CatalogDetail town={town} />
      </div>
    </>
  );
}
export function Pagination({ town }: { town: TownModel }) {
  if (
    town.directId ||
    !['kits', 'embers', 'scrolls', 'seeds', 'announcements'].includes(town.view) ||
    (town.view !== 'kits' && (!town.data || town.error))
  )
    return null;
  const page = town.pagination();
  const loading = town.loading && !(town.view === 'kits' && town.localOnly);
  if (!loading && page.total === 0) return null;
  return (
    <>
      <div className="pagination-controls">
        <button
          className="pagination-arrow"
          aria-label={t('previous')}
          title={t('previousPage')}
          disabled={loading || page.page <= 1}
          onClick={() => town.turnPage(-1)}
        >
          <Icon name="chevron-left-20" />
        </button>
        <span className="pagination-page" aria-live="polite">
          {loading
            ? commonText('loading')
            : t('pagePageOfPages', { page: page.page, pages: page.pages })}
        </span>
        <button
          className="pagination-arrow"
          aria-label={t('next')}
          title={t('nextPage')}
          disabled={loading || page.page >= page.pages}
          onClick={() => town.turnPage(1)}
        >
          <Icon name="chevron-right-20" />
        </button>
      </div>
      <small className="pagination-total">
        {loading ? t('counting') : t('totalTotal', { total: page.total })}
      </small>
    </>
  );
}
export function DetailError({ town }: { town: TownModel }) {
  const error = town.detailError;
  return error ? (
    <>
      <p className="inline-error">{error.message}</p>
      <button
        className="secondary"
        onClick={() => {
          if (error.auth) void town.pairing.show();
          else error.retry();
        }}
      >
        {error.auth ? t('pairAgain') : commonText('retry')}
      </button>
    </>
  ) : null;
}
export function CatalogDetail({
  town,
  direct = false,
  expectedId,
}: {
  town: TownModel;
  direct?: boolean;
  expectedId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    matchingSelection =
      expectedId === undefined ||
      (town.selectedId === expectedId &&
        (!town.detail ||
          (town.detail.query.kind === 'kit' && town.detail.query.id === expectedId))),
    detail = matchingSelection ? town.detail : undefined,
    first = detail?.fragments[0],
    query = detail?.query;
  const documentRoute =
    query?.kind === 'ember'
      ? `/embers/${query.id}`
      : query?.kind === 'scroll'
        ? `/scrolls/${query.id}`
        : '';
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [town.selectedId]);
  return (
    <div
      ref={ref}
      className={`${direct ? 'direct-reading' : 'catalog-detail'}${query?.kind === 'kit' ? ' kit-detail' : ''}`}
    >
      {matchingSelection && !detail && !town.detailLoading && !town.detailError && (
        <div className="detail-placeholder">{t('selectAnItemToViewIts')}</div>
      )}
      {(!matchingSelection || town.detailLoading) && !detail && (
        <p className="empty-inline">{t('loadingDetails')}</p>
      )}
      {first &&
        query &&
        (query.kind === 'kit' ? (
          <KitDetail town={town} data={first} />
        ) : (
          <>
            <div className="eyebrow">
              {query.kind === 'ember' ? t('publicStoriesEmbers') : t('knowledgeScrolls')}
            </div>
            <h2 className="reading-title">{str(first.title)}</h2>
            <p className="card-meta">
              {str(first.display_name, str(first.being_id))} · {date(first.updated_at)}
            </p>
            {documentRoute && <ReadingActions town={town} route={documentRoute} />}
            {query.kind === 'scroll' && (
              <>
                <p className="scroll-metadata">
                  {scrollLabel('kind', first.kind)} · {scrollLabel('visibility', first.visibility)}{' '}
                  · {scrollLabel('lifecycle', first.lifecycle)}
                </p>
                {[
                  ['trigger_context', t('whenToUseIt')],
                  ['outcome', t('whatToExpect')],
                ].map(([field, label]) =>
                  first[field] ? (
                    <Fragment key={field}>
                      <h3>{label}</h3>
                      <p>{str(first[field])}</p>
                    </Fragment>
                  ) : null,
                )}
              </>
            )}
            {detail.fragments.map((data, i) => (
              <section className="reading-fragment" key={i}>
                <button
                  className="scene-select"
                  onClick={() =>
                    town.choose({
                      id: `${query.kind}:${query.id}`,
                      title: str(data.title, town.scenes.current.title),
                      author: str(data.being_id),
                      revision: str(data.updated_at),
                      excerpt: sceneExcerpt(str(data.content)),
                      private: query.kind !== 'ember' && data.visibility !== 'public',
                    })
                  }
                >
                  {i ? t('readThisPassageTogether') : t('readTogether')}
                </button>
                <Markdown content={str(data.content)} />
              </section>
            ))}
            {detail.fragments.at(-1)?.has_more === true && (
              <button
                className="secondary read-more"
                disabled={town.detailLoading}
                onClick={() => {
                  const data = detail.fragments.at(-1)!;
                  void town.loadDetail(
                    {
                      ...query,
                      offset: Number(data.offset || 0) + [...str(data.content)].length,
                    },
                    true,
                  );
                }}
              >
                {t('continueReading')}
              </button>
            )}
          </>
        ))}
      {matchingSelection && <DetailError town={town} />}
    </div>
  );
}
function Tools({ tools }: { tools: Data[] }) {
  return (
    <>
      <h3>
        {t('toolsHeading')} {tools.length}
      </h3>
      {!tools.length && <p className="field-help">{t('noToolsDeclaredCheckTheTools')}</p>}
      {tools.map((tool, i) => (
        <details className="tool-item" key={i}>
          <summary>
            <strong>{str(tool.name)}</strong>
            <span>{str(tool.description)}</span>
          </summary>
          <pre className="schema-block">
            {tool.params || tool.inputSchema
              ? JSON.stringify(tool.params ?? tool.inputSchema, null, 2)
              : t('noParameterSchemaProvided')}
          </pre>
        </details>
      ))}
    </>
  );
}
function GroveDiscussion({ town, id }: { town: TownModel; id: string }) {
  const [comments, setComments] = useState<Data[]>([]);
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setComments([]);
    setStatus('loading');
    void town.api
      .town({ kind: 'kit-comments', id })
      .then((result) => {
        if (!active) return;
        if (!result.ok) throw new Error(result.message);
        setComments(list(result.data, 'comments'));
        setStatus('ready');
      })
      .catch(() => {
        if (active) setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [town, id, retry]);
  return (
    <section className="grove-seeds">
      <h3>{t('addToDiscussion')}</h3>
      {status !== 'ready' ? (
        <p className="card-meta">
          {status === 'loading' ? t('loadingDiscussion') : t('couldntLoadDiscussion')}
          {status === 'error' && (
            <button className="text-button" onClick={() => setRetry(retry + 1)}>
              {commonText('retry')}
            </button>
          )}
        </p>
      ) : !comments.length ? (
        <p className="card-meta">{t('noDiscussionYet')}</p>
      ) : (
        comments.map((item, index) => (
          <article key={str(item.id, String(index))}>
            <p className="card-meta">
              {groveAuthor(item)} · {date(item.created_at)}
            </p>
            <Markdown content={str(item.content)} />
          </article>
        ))
      )}
    </section>
  );
}
function GroveEvidence({ data }: { data: Data }) {
  const badge = { backed: t('backedByExperience'), self_attested: t('selfReported') }[
    str(data.seed_badge)
  ];
  return (
    <>
      {badge && <span className="mini-tag">{badge}</span>}
      {data.kind === 'app' ? (
        <p className="card-meta">
          {t('authorTests', {
            type: str(data.capability, t('unspecified')),
            count: groveCount(data.owner_usage),
          })}
        </p>
      ) : (
        typeof data.success_rate === 'number' && (
          <p className="card-meta">
            {t('authorSamples', {
              count: groveCount(data.success_count) + groveCount(data.failure_count),
              rate: (data.success_rate * 100).toFixed(1),
            })}
          </p>
        )
      )}
      {groveCount(data.feedback_count) > 0 && (
        <span className="card-meta">
          {t('feedbackCount', { count: groveCount(data.feedback_count) })}
        </span>
      )}
    </>
  );
}
export function KitDetail({ town, data }: { town: TownModel; data: Data }) {
  if (groveEntryKind(data) === 'plugin') return <GrovePluginDetail town={town} data={data} />;
  const manifest = record(data.manifest),
    tools = Array.isArray(manifest.tools) ? manifest.tools.map(record) : [],
    provision = record(manifest.provision),
    installed = data.kind === 'app' ? undefined : town.tools.findKit(str(data.name)),
    app = data.kind === 'app',
    permission = !app && permissionKit(town.tools.library?.kits ?? [], str(data.id)),
    repo = app ? groveRepo(data) : '';
  const downloadable = !app && (data.has_bundle === true || Boolean(str(data.source_url)));
  const requirements = [
    ...(Array.isArray(provision.deps) ? provision.deps : []).map((raw) => {
      const d = record(raw);
      return `${str(d.name)} — ${str(d.install_hint, str(d.description))}`;
    }),
    ...(Array.isArray(provision.env) ? provision.env : []).map((raw) => {
      const d = record(raw);
      return `${str(d.name)} — ${str(d.description, t('credentialsRequired'))}`;
    }),
  ];
  return (
    <>
      {town.directId && <KitInstallationNotice town={town} />}
      <div className="kit-summary">
        <h2 className="reading-title">{str(data.name)}</h2>
        <p className="card-meta">
          {groveKind(data)} · {groveAuthor(data)} · v{str(data.version)}
          {!app && t('declaredToolCount', { length: tools.length })}
        </p>
        <div className="grove-tag-row">
          <span className="mini-tag">{groveStage(data)}</span>
          {installed && <InstalledKitStatus kit={installed} />}
        </div>
        <p className="kit-description">{str(data.description)}</p>
        <GroveMaturity data={data} />
        <GroveEvidence data={data} />
        <p className="card-meta grove-stats">
          {t('usageStats', {
            beings: groveCount(data.adopter_count),
            uses: groveCount(data.total_calls),
            installs: groveCount(data.install_count),
          })}
          {data.community_verified === true ? t('communityVerified') : ''}
          {str(data.updated_at) ? t('updatedValue', { value: date(data.updated_at) }) : ''}
        </p>
      </div>
      <div className="kit-actions">
        <button className="secondary" onClick={() => town.seedWall(str(data.name))}>
          {t('viewExperienceWall')}
        </button>
        {repo && (
          <button
            className="secondary"
            onClick={() => void town.run(() => town.api.openBrowser(repo))}
          >
            {t('viewAppRepository')}
          </button>
        )}
        {downloadable && town.supportsLocalKits && (
          <button
            className="primary"
            disabled={
              town.tools.installPending ||
              Boolean(installed) ||
              town.tools.loading ||
              Boolean(town.tools.error) ||
              !town.tools.library
            }
            onClick={() => void town.tools.prepare(str(data.id))}
          >
            {installed
              ? installed.problem
                ? t('localFileError')
                : t('installedLabel')
              : town.tools.preparingSourceId !== undefined
                ? t('downloadingAndChecking')
                : town.tools.loading
                  ? t('checkingInstallation')
                  : !town.tools.library
                    ? t('installationUnconfirmed')
                    : commonText('install')}
          </button>
        )}
        {installed && (
          <button className="secondary" onClick={() => void town.showInstalledKit(installed.name)}>
            {t('viewLocalKit')}
          </button>
        )}
        {installed && (
          <button
            className="secondary danger-action"
            onClick={() => town.tools.requestDelete(installed)}
          >
            {t('deleteLocalKit')}
          </button>
        )}
        <button
          className="secondary scene-select"
          onClick={() =>
            town.choose({
              id: 'kit:' + str(data.id),
              title: str(data.name),
              author: str(data.being_id),
              revision: str(data.version),
              excerpt: sceneExcerpt(str(data.description)),
              private: false,
            })
          }
        >
          {t('readTogether')}
        </button>
      </div>
      {permission && <LocalToolAccess town={town} kit={permission} />}
      {installed ? (
        <p className="field-help">
          {installed.problem
            ? t('localKitConflict')
            : t('versionVersionIsInstalledSeeLocal', {
                version: installed.version,
              })}
        </p>
      ) : app ? (
        <p className="field-help">{t('appsDontIncludeKitPackagesSee')}</p>
      ) : (
        downloadable && <p className="field-help">{t('kitInstallDescription')}</p>
      )}
      {Array.isArray(data.seeds) &&
        data.seeds.map(record).filter((seed) => seed.domain === 'grove-feedback').length > 0 && (
          <section className="grove-seeds">
            <h3>{t('userFeedback')}</h3>
            {data.seeds
              .map(record)
              .filter((seed) => seed.domain === 'grove-feedback')
              .map((seed) => (
                <article key={str(seed.id)}>
                  <p className="card-meta">
                    {groveAuthor(seed)} · {date(seed.updated_at || seed.created_at)}
                  </p>
                  <Markdown content={str(seed.brief_excerpt, str(seed.brief))} />
                  <button
                    className="text-button"
                    onClick={() => town.openSeedFromCatalog(str(seed.id))}
                  >
                    {t('viewAllFeedback')}
                  </button>
                </article>
              ))}
          </section>
        )}
      <GroveDiscussion key={str(data.id)} town={town} id={str(data.id)} />
      {Array.isArray(data.seed_summaries) &&
        data.seed_summaries.some((raw) => {
          const seed = record(raw);
          return (
            /^[a-zA-Z0-9_-]{1,160}$/.test(str(seed.id)) && str(seed.domain) !== 'grove-feedback'
          );
        }) && (
          <section className="grove-seeds">
            <h3>{t('relatedExperienceSeeds')}</h3>
            {data.seed_summaries.map((raw, index) => {
              const seed = record(raw),
                id = str(seed.id);
              return /^[a-zA-Z0-9_-]{1,160}$/.test(id) && str(seed.domain) !== 'grove-feedback' ? (
                <button
                  key={id || index}
                  className="secondary"
                  onClick={() => town.openSeedFromCatalog(id)}
                >
                  {str(seed.name, str(seed.domain, t('experienceSeeds')))} →
                </button>
              ) : null;
            })}
          </section>
        )}
      {app ? null : (
        <>
          {Boolean(manifest.command) && (
            <>
              <h3>{t('launchCommand')}</h3>
              <pre className="schema-block">{JSON.stringify(manifest.command, null, 2)}</pre>
            </>
          )}
          {requirements.length > 0 && (
            <>
              <h3>{t('dependenciesAndConfiguration')}</h3>
              <ul className="requirements">
                {requirements.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            </>
          )}
          <Tools tools={tools} />
        </>
      )}
    </>
  );
}

function GrovePluginDetail({ town, data }: { town: TownModel; data: Data }) {
  const plugins = town.plugins;
  const installed = plugins?.library.plugins.find(
    (p) => p.source.kind === 'grove' && p.source.id === str(data.id),
  );
  const downloadable =
    data.has_bundle === true || Boolean(str(data.source_url)) || Boolean(pluginReleaseUrl(data));
  return (
    <>
      <h2 className="reading-title">{str(data.name)}</h2>
      <p className="card-meta">
        Plugin · {groveAuthor(data)} · v{str(data.version)}
      </p>
      <div className="grove-tag-row">
        <span className="mini-tag">plugin</span>
        <span className="mini-tag">{groveStage(data)}</span>
      </div>
      <p>{str(data.description)}</p>
      <p className="field-help">{t('pluginDescription')}</p>
      <div className="kit-actions">
        {plugins?.api && downloadable && !installed && (
          <button
            className="primary"
            disabled={plugins.busy}
            onClick={() =>
              void plugins.act(async () => {
                if (await plugins.api!.installGrove(str(data.id))) plugins.manage();
              })
            }
          >
            {plugins.busy ? t('downloadingAndChecking') : t('installPlugin')}
          </button>
        )}
        {plugins?.api && (
          <button className="secondary" onClick={() => plugins.manage()}>
            {installed ? t('installedManagePlugin') : t('localPlugin')}
          </button>
        )}
        {groveRepo(data) && (
          <button
            className="secondary"
            onClick={() => void town.run(() => town.api.openBrowser(groveRepo(data)))}
          >
            {t('viewPluginRepository')}
          </button>
        )}
      </div>
      {!downloadable && <p className="field-help">{t('importFromAuthor')}</p>}
      {!plugins?.api && <p className="field-help">{t('desktopPluginRequired')}</p>}
      {plugins?.error && <p role="alert">{plugins.error}</p>}
      <GroveDiscussion key={str(data.id)} town={town} id={str(data.id)} />
    </>
  );
}
export function LocalKitDetail({ town, kit }: { town: TownModel; kit: LocalKit }) {
  return (
    <>
      <div className="eyebrow">{t('localKitBadge')}</div>
      <h2 className="reading-title">{kit.name}</h2>
      <InstalledKitStatus kit={kit} />
      <p>{kit.description}</p>
      <code className="local-path">{kit.directory}</code>
      {!kit.problem && <LocalToolAccess town={town} kit={kit} />}
      <div className="kit-actions">
        <button
          className="scene-select"
          onClick={() =>
            town.choose({
              id: 'local-kit:' + kit.name,
              title: kit.name,
              revision: kit.version,
              excerpt: sceneExcerpt(kit.description),
              private: true,
            })
          }
        >
          {t('readTogether')}
        </button>
        <button className="secondary danger-action" onClick={() => town.tools.requestDelete(kit)}>
          {t('deleteLocalKit')}
        </button>
      </div>
      {kit.problem ? (
        <p className="inline-error">{kit.problem}</p>
      ) : (
        <>
          <p className="card-meta">
            {kit.eager ? t('preloadWhenPortalStarts') : t('startOnFirstUse')}
          </p>
          <pre className="schema-block">{JSON.stringify(kit.command, null, 2)}</pre>
          <Tools tools={kit.tools.map((tool) => ({ ...tool }))} />
        </>
      )}
    </>
  );
}
