import { localeTag, listSeparator } from '../../shared/i18n';
import { t } from '../locales/town';
import { liveStatusText } from '../../shared/town/live-message';
import { t as commonText } from '../shared/locales/common';
import { showTownEntry } from '../shared/lib/navigation';
import { EmptyResults } from '../shared/components/empty-results';
import { AnimatePresence } from 'motion/react';
import { DropdownMenuMotion } from '../shared/components/animate-ui/dropdown-menu-motion';
import { Icon } from '../shared/icons/icon';
import { CodeClipboard } from '../shared/components/markdown';
import { ToolsLibrary } from './components/tools-library';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type TownModel } from './models/town';
import {
  date,
  firesideMemberCount,
  firesideMemberDetails,
  firesideMembers,
  list,
  str,
  type Data,
} from './models/data';
import { definitions } from './models/views';
import { useModel } from '../shared/hooks/use-model';
import { SegmentedTabs } from '../shared/components/segmented-tabs';
import { TownHome, Catalog, CatalogDetail, Pagination, DetailError } from './components/catalog';
import { TownFeed } from './components/feed';
import { SeedGarden, SeedDetail, SeedSearch } from './components/seeds';
import {
  Announcements,
  AnnouncementDetail,
  BonfireAnnouncements,
  Contacts,
  announcementCategories,
} from './components/civic';
export function Town({ model, visible = model.visible }: { model: TownModel; visible?: boolean }) {
  const town = useModel(model),
    definition = definitions()[town.view],
    // The drawer can still be exiting after the model stops its live channel.
    channel =
      visible && (town.view === 'bonfire' || town.view === 'mail' || town.view === 'firesides')
        ? town.view
        : undefined,
    social = Boolean(channel),
    writeLabel = town.view === 'mail' ? t('writeMessage') : t('writeAPost'),
    retryable = town.live?.waitingFor === 'being' || town.live?.waitingFor === 'storage',
    connectionIssue =
      (!town.waitingForConnection || town.live?.phase === 'reconnecting') &&
      !town.error?.auth &&
      !['seeds', 'announcements', 'contacts'].includes(town.view) &&
      Boolean(town.live && ['restoring', 'reconnecting', 'auth-error'].includes(town.live.phase)),
    hasUpdates = Boolean(channel && town.unread(channel)),
    paginated =
      !town.directId &&
      (['embers', 'scrolls', 'seeds', 'announcements'].includes(town.view) ||
        (town.view === 'kits' && town.tab === 'grove')),
    pluginLibrary = town.view === 'kits' && town.groveKind === 'plugin' && !town.directId,
    refreshing = Boolean(
      (town.loading || town.detailLoading) &&
      (town.data || town.ringData || town.library || town.detail),
    ),
    root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (root.current) root.current.scrollTop = 0;
  }, [town.view, town.directId]);
  return (
    <CodeClipboard.Provider value={(text) => town.api.copyText(text)}>
      <section
        id="town-view"
        data-module={town.view}
        ref={root}
        className={`view${social ? ' social-view' : ''}${paginated ? ' paginated-view' : ''}${town.view === 'embers' ? ' bookshelf-view' : ''}${['scrolls', 'embers', 'announcements'].includes(town.view) && !town.directId ? ' reading-catalog' : ''}${town.view === 'kits' && town.tab === 'grove' && !town.directId ? ' kit-catalog' : ''}${town.view === 'seeds' && !town.directId ? ' seed-catalog' : ''}`}
        hidden={!visible || !definition}
      >
        <div className="town-content">
          <div className="town-heading" hidden>
            <div>
              <div id="town-eyebrow" hidden>
                {definition?.eyebrow}
              </div>
              <h1 id="town-title">{definition?.title || t('townSquare')}</h1>
              <p id="town-description">{definition?.description}</p>
            </div>
          </div>
          <div className="town-toolbar">
            <SegmentedTabs
              id="town-tabs"
              label={definition?.title || t('contentCategory')}
              value={town.tab}
              hidden={Boolean(town.directId)}
              onChange={(value) => town.selectTab(value)}
              options={
                definition?.tabs
                  .filter(([value]) => value !== 'local' || town.supportsLocalKits)
                  .map(([value, label]) => ({
                    value,
                    label,
                    id: `town-tab-${value}`,
                    controls: 'town-body',
                  })) || []
              }
            />
            <select
              id="scroll-kind"
              aria-label={t('scrollType')}
              hidden={town.view !== 'scrolls' || Boolean(town.directId)}
              value={town.scrollKind}
              onChange={(event) => {
                town.scrollKind = event.target.value;
                town.offset = 0;
                void town.load();
              }}
            >
              {[
                ['', t('allTypes')],
                ['note', t('notes')],
                ['procedure', t('workflow')],
                ['lesson', t('lessonsLearned')],
                ['pattern', t('patterns')],
                ['guide', t('guide')],
                ['skill', t('skills')],
              ].map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {town.view === 'kits' && (town.tab === 'grove' || town.tab === 'local') && (
              <SegmentedTabs
                choice
                className="grove-kind-filter"
                label={t('groveType')}
                value={town.groveKind}
                options={(
                  [
                    ['', commonText('all')],
                    ['app', 'App'],
                    ['kit', 'Kit'],
                    ['plugin', 'Plugin'],
                  ] as const
                ).map(([value, label]) => ({ value, label }))}
                onChange={(value) => {
                  town.groveKind = value;
                  town.offset = 0;
                  town.toolSelection = '';
                  town.selectedId = '';
                  town.localKit = undefined;
                  town.changed();
                }}
              />
            )}
            {town.view === 'kits' && !town.directId && !pluginLibrary && (
              <>
                <label className="tools-local-filter">
                  <input
                    type="checkbox"
                    checked={town.localOnly}
                    onChange={(e) => town.setLocalOnly(e.target.checked)}
                  />
                  {t('localOnly')}
                </label>
                {town.groveKind === 'kit' && town.supportsLocalKits && town.localOnly && (
                  <button
                    className="secondary"
                    onClick={() => void town.run(() => town.api.openKits())}
                  >
                    {t('openFolder')}
                  </button>
                )}
                {town.groveKind === 'kit' && town.supportsLocalKits && (
                  <button className="primary" onClick={() => void town.tools.importKit()}>
                    {t('importKit')}
                  </button>
                )}
              </>
            )}
            <select
              id="grove-status"
              aria-label={t('groveGrowthStage')}
              hidden={
                town.view !== 'kits' || town.localOnly || Boolean(town.directId) || pluginLibrary
              }
              value={town.groveStatus}
              onChange={(event) => {
                town.groveStatus = event.target.value;
                town.offset = 0;
                void town.load();
              }}
            >
              <option value="">{t('allStagesIncludingUnmaintained')}</option>
              <option value="grown">{t('established')}</option>
              <option value="growing">{t('growing')}</option>
              <option value="sprouting">{t('sprouting')}</option>
            </select>
            {town.view === 'announcements' && !town.directId && (
              <select
                aria-label={t('announcementCategory')}
                value={town.announcementCategory}
                onChange={(event) => {
                  town.announcementCategory = event.target.value;
                  town.offset = 0;
                  void town.load();
                }}
              >
                <option value="">{t('allCategories')}</option>
                {Object.entries(announcementCategories()).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            <div className="town-toolbar-utilities" hidden={pluginLibrary}>
              <input
                id="town-search"
                type="search"
                aria-label={
                  social
                    ? t('searchLoadedMessagesAndAuthors')
                    : town.view === 'contacts'
                      ? t('searchContacts')
                      : t('filterCurrentList')
                }
                placeholder={
                  social
                    ? t('searchMessagesOrAuthors')
                    : town.view === 'contacts'
                      ? t('searchBeingsOrHumanCompanions')
                      : town.view === 'announcements'
                        ? t('searchAnnouncements')
                        : t('filterPlaceholder')
                }
                hidden={Boolean(town.directId) || town.view === 'seeds' || pluginLibrary}
                value={town.search}
                onChange={(event) => town.setSearch(event.target.value)}
              />
              {town.view === 'seeds' && !town.directId && <SeedSearch town={town} />}
              <div className="town-header-actions">
                {town.view === 'kits' && town.tab === 'grove' && !pluginLibrary && (
                  <button
                    className="secondary grove-help-button"
                    onClick={() => void town.run(() => town.api.openTownLink('/grove'))}
                  >
                    {t('groveHelp')} ↗
                  </button>
                )}
                <button
                  id="town-write"
                  className="town-write-button"
                  aria-label={writeLabel}
                  title={writeLabel}
                  hidden={!channel}
                  disabled={
                    town.live?.phase !== 'connected' ||
                    (town.view === 'firesides' && !(town.directId || town.selectedRing))
                  }
                  onClick={() => town.compose()}
                >
                  <Icon name="edit-20" />
                  <span className="town-write-label">{writeLabel}</span>
                </button>
                <button
                  id="town-auth-button"
                  className="secondary"
                  hidden={town.view === 'seeds' || pluginLibrary}
                  aria-label={town.authLabel}
                  title={town.authLabel}
                  onClick={() => void town.pairing.show()}
                >
                  <Icon
                    className="town-auth-icon"
                    name="settings-being"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                  />
                  <span className="town-auth-label">{town.authLabel}</span>
                </button>
                <button
                  hidden={pluginLibrary}
                  id="town-refresh"
                  disabled={town.waitingForConnection}
                  className="icon-button"
                  title={hasUpdates ? t('newContentClickToRefresh') : t('refreshContent')}
                  aria-label={t('refreshContent')}
                  data-unread={hasUpdates || undefined}
                  onClick={() => void town.load(true)}
                >
                  <Icon
                    name="refresh-20"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </button>
              </div>
            </div>
          </div>
          <div className="town-meta-row" hidden={!connectionIssue && !town.refreshError}>
            <div className="town-live-row" hidden={!connectionIssue}>
              <span
                id="town-live-status"
                role="status"
                data-phase={town.live?.phase || 'connecting'}
              >
                {connectionIssue && town.live && liveStatusText(town.live)}
              </span>
              <button
                id="town-live-retry"
                className="text-button"
                hidden={!connectionIssue || (town.live?.phase === 'restoring' && !retryable)}
                onClick={() => void town.reconnect()}
              >
                {t('reconnect')}
              </button>
            </div>
            <div className="town-status-row" hidden={!town.refreshError}>
              <div id="town-status" className="list-status" role="status" aria-live="polite">
                {town.refreshError}
              </div>
            </div>
          </div>
          {town.view === 'bonfire' && showTownEntry('announcements') && (
            <BonfireAnnouncements town={town} />
          )}
          <div
            id="town-body"
            role={!town.directId && definition?.tabs.length ? 'tabpanel' : undefined}
            aria-labelledby={
              !town.directId && definition?.tabs.length ? `town-tab-${town.tab}` : undefined
            }
            className={town.view === 'firesides' && !town.directId ? 'fireside-body' : undefined}
            aria-busy={town.loading || (town.waitingForConnection && !retryable) || undefined}
          >
            {refreshing && (
              <div
                id="town-refresh-indicator"
                className="town-refresh-indicator"
                role="status"
                aria-live="polite"
              >
                <span className="town-refresh-label">
                  <span className="startup-spinner" aria-hidden="true" />
                  {t('refreshing')}
                </span>
              </div>
            )}
            {definition && <TownBody town={town} retryable={retryable} />}
          </div>
          <div id="town-pagination" className="pagination">
            {definition && !pluginLibrary && <Pagination town={town} />}
          </div>
        </div>
      </section>
    </CodeClipboard.Provider>
  );
}
function TownBody({ town, retryable }: { town: TownModel; retryable: boolean }) {
  if (town.view === 'kits' && !town.directId) return <ToolsLibrary town={town} />;
  if (town.waitingForConnection)
    return (
      <div className="loading-block" role="status">
        {town.status}
        {retryable && (
          <button className="text-button" onClick={() => void town.reconnect()}>
            {commonText('retry')}
          </button>
        )}
      </div>
    );
  if (town.error)
    return (
      <div className="empty-state">
        <div className="empty-symbol">
          <Icon name={town.error.auth ? 'settings-town' : 'refresh'} />
        </div>
        <h2>{town.error.auth ? t('connectTownToKeepReading') : t('contentUnavailable')}</h2>
        <p>{town.error.message}</p>
        <button
          className="primary"
          onClick={() => {
            if (town.error?.auth) void town.pairing.show();
            else void town.load();
          }}
        >
          {town.error.auth ? t('configureTownConnection') : commonText('retry')}
        </button>
        {town.error.auth && (
          <button className="text-button" onClick={() => town.navigate('embers')}>
            {t('browsePublicStories')}
          </button>
        )}
      </div>
    );
  if (town.loading && !town.data && !town.ringData && !town.detail)
    return <div className="loading-block">{commonText('loading')}</div>;
  if (town.directId)
    return town.view === 'firesides' ? (
      <div className="direct-reading">
        <FiresideThread town={town} />
      </div>
    ) : town.view === 'seeds' ? (
      <SeedDetail town={town} direct />
    ) : town.view === 'announcements' ? (
      <AnnouncementDetail town={town} direct />
    ) : (
      <CatalogDetail town={town} direct />
    );
  if (!town.data) return null;
  if (town.view === 'town') return <TownHome town={town} data={town.data} />;
  if (town.view === 'bonfire' || town.view === 'mail')
    return (
      <TownFeed
        key={`${town.view}:${town.tab}:${town.live?.generation}`}
        town={town}
        data={town.data}
        filterKey={town.view === 'mail' ? town.tab : town.view}
      />
    );
  if (town.view === 'firesides') return <Firesides town={town} />;
  if (town.view === 'seeds') return <SeedGarden town={town} data={town.data} />;
  if (town.view === 'announcements') return <Announcements town={town} data={town.data} />;
  if (town.view === 'contacts') return <Contacts town={town} data={town.data} />;
  return <Catalog town={town} data={town.data} />;
}
function Firesides({ town }: { town: TownModel }) {
  const entries = town.rooms(),
    owned = new Set(list(town.data!, 'owned').map((entry) => str(entry.id))),
    query = town.ringSearch.trim().toLowerCase();
  if (!entries.length)
    return (
      <EmptyResults
        title={t('noFiresidesJoined')}
        description={t('firesidesYourBeingCreatesOrJoins')}
        icon="rail-firesides"
      />
    );
  const visible = entries.filter((entry) =>
    `${str(entry.name, t('firesideValue', { value: str(entry.id) }))} ${str(entry.description)} ${firesideMembers(entry).join(' ')}`
      .toLowerCase()
      .includes(query),
  );
  return (
    <div className="fireside-layout">
      <aside className="fireside-rooms" aria-label={t('firesides')}>
        <h2>
          {t('myFiresides')} {entries.length}
        </h2>
        <input
          type="search"
          placeholder={t('findAFireside')}
          aria-label={t('firesideSearchLabel')}
          value={town.ringSearch}
          onChange={(event) => {
            town.ringSearch = event.target.value;
            town.changed();
          }}
        />
        <div className="fireside-room-list">
          {entries
            .sort((a, b) => str(a.name).localeCompare(str(b.name), localeTag))
            .map((entry) => {
              const id = str(entry.id),
                title = str(entry.name, t('firesideId', { id })),
                loadedMembers = town.ringMembers?.id === id ? town.ringMembers.members : undefined,
                memberCount = Math.max(firesideMemberCount(entry), loadedMembers?.length || 0),
                unread = town.firesideUnread(id);
              return (
                <button
                  className={`fireside-room${id === town.selectedRing ? ' selected' : ''}${unread ? ' unread' : ''}`}
                  data-id={id}
                  data-unread={unread || undefined}
                  key={id}
                  hidden={!visible.includes(entry)}
                  aria-pressed={id === town.selectedRing}
                  aria-label={`${title}${unread ? t('newMessages') : ''}`}
                  onClick={() => void town.loadFireside(id, title)}
                >
                  <strong>
                    <span className="fireside-unread-dot" aria-hidden="true" />
                    <span className="fireside-room-title">{title}</span>
                  </strong>
                  <span>{`${owned.has(id) ? t('createdByMe') : t('joined')}${memberCount ? t('memberCount', { memberCount }) : ''}`}</span>
                </button>
              );
            })}
        </div>
        {!visible.length && (
          <EmptyResults
            compact
            title={t('noMatchingFiresides')}
            description={t('tryAFiresideOrMemberName')}
            action={{
              label: commonText('clearSearch'),
              onClick: () => {
                town.ringSearch = '';
                town.changed();
              },
            }}
          />
        )}
      </aside>
      <section
        className="fireside-thread"
        aria-label={t('firesideMessages')}
        aria-busy={town.detailLoading || undefined}
      >
        <FiresideThread
          town={town}
          room={entries.find((entry) => str(entry.id) === town.selectedRing)}
        />
      </section>
    </div>
  );
}
function FiresideThread({ town, room }: { town: TownModel; room?: Data }) {
  const activeId = town.directId || town.selectedRing,
    data = town.ringData?.id === activeId ? town.ringData.data : undefined,
    loadedMembers = town.ringMembers?.id === activeId ? town.ringMembers.members : undefined,
    memberSource = loadedMembers
      ? { ...(room || data || {}), members: loadedMembers }
      : room || data || {},
    memberDetails = firesideMemberDetails(memberSource),
    members = memberDetails.map((member) => member.name),
    memberCount = Math.max(firesideMemberCount(room || data || {}), memberDetails.length),
    ownerId = str(room?.owner_town_id),
    memberLoading = town.memberLoading;
  const heading = (
    <div className="fireside-thread-heading">
      <div>
        <h2>{town.ringTitle}</h2>
        <FiresideMembers
          key={activeId}
          count={memberCount}
          loading={memberLoading}
          names={members}
          members={memberDetails}
          ownerId={ownerId}
          currentId={town.me}
          error={town.memberError}
          retry={() => void town.loadFiresideMembers(activeId)}
        />
      </div>
    </div>
  );
  if (town.detailLoading && !data)
    return (
      <div className="feed-header">
        {heading}
        <div className="feed-controls fireside-loading-controls" role="status">
          {t('switchingFiresides')}
        </div>
      </div>
    );
  if (town.detailError && !data)
    return (
      <>
        {heading}
        <DetailError town={town} />
      </>
    );
  if (!data) return heading;
  return (
    <TownFeed
      heading={heading}
      key={`${town.ringData?.id}:${town.live?.generation}`}
      town={town}
      data={data}
      filterKey="firesides"
    />
  );
}
function FiresideMembers({
  count,
  loading,
  names,
  members,
  ownerId,
  currentId,
  error,
  retry,
}: {
  count: number;
  loading: boolean;
  names: string[];
  members: ReturnType<typeof firesideMemberDetails>;
  ownerId: string;
  currentId: string;
  error: string;
  retry: () => void;
}) {
  const [open, setOpen] = useState(false),
    root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
        if (!root.current?.contains(event.target as Node)) setOpen(false);
      },
      dismissKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        requestAnimationFrame(() => trigger.current?.focus());
      },
      dismissWindow = () => setOpen(false);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', dismissKey, true);
    window.addEventListener('blur', dismissWindow);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', dismissKey, true);
      window.removeEventListener('blur', dismissWindow);
    };
  }, [open]);
  return (
    <div
      ref={root}
      className={`fireside-members${open ? ' open' : ''}`}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="fireside-members-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        title={names.join(listSeparator)}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="people-20" />
        <span>{count > 0 ? t('membersCount', { count }) : t('members')}</span>
        {loading && (
          <span className="fireside-members-loading" aria-label={t('loadingMembersHint')} />
        )}
        <Icon name="chevron-down-12" className="fireside-members-chevron" />
      </button>
      <AnimatePresence>
        {open && (
          <DropdownMenuMotion
            className="fireside-member-panel"
            role="dialog"
            aria-label={t('firesideMembers')}
            tabIndex={-1}
            onPointerDown={(event) => event.currentTarget.focus({ preventScroll: true })}
          >
            <div className="fireside-member-panel-heading">
              <strong>{t('memberList')}</strong>
              <span>{count > 0 ? t('peopleCount', { count }) : ''}</span>
            </div>
            {error && (
              <div className="fireside-member-error" role="status">
                <span>{error}</span>
                <button type="button" className="text-button" onClick={retry}>
                  {commonText('retry')}
                </button>
              </div>
            )}
            {loading && !members.length && <p className="empty-inline">{t('loadingMembers')}</p>}
            {!loading && !error && !members.length && (
              <p className="empty-inline">{t('noMemberDetails')}</p>
            )}
            <div className="fireside-member-list" role="list">
              {members.map((member) => (
                <div className="fireside-member" role="listitem" key={member.townId || member.name}>
                  <div>
                    <strong>{member.name}</strong>
                    <span>
                      {member.townId || (member.display !== member.name ? member.display : '')}
                    </span>
                  </div>
                  <div className="fireside-member-meta">
                    {member.townId === ownerId && <span>{t('host')}</span>}
                    {member.townId === currentId && <span>{t('currentBeingLabel')}</span>}
                    {member.joinedAt && (
                      <time dateTime={member.joinedAt}>
                        {t('join')} {date(member.joinedAt)}
                      </time>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </DropdownMenuMotion>
        )}
      </AnimatePresence>
    </div>
  );
}
