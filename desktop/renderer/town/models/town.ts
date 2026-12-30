import { Firesides } from './firesides';
import { TownActivity } from './activity';
import { TownMessages } from './messages';
import { listSeparator } from '../../../shared/i18n';
import { t as townText } from '../../../shared/locales/town';
import { requiresTownAuth } from '../../../shared/town/client';
import { liveStatusText } from '../../../shared/town/live-message';
import { t } from '../../locales/town';
import {
  collectTownDetail,
  collectTownPages,
  paginatedViews,
  catalogPage,
  toolPage,
  PAGE_SIZE,
} from './pagination';
import type { ToolEntry } from './tool-library';
import { ToolLibrary } from '../../shared/models/kit-library';
import { Store, errorText } from '../../shared/models/store';
import { type SceneStore, type SceneResource } from '../../shared/models/scene';
import { queryMail, type FeedFilters, type MailTab, type SendTarget } from './feed';
import { collectMentionNames, type MentionNames } from './mentions';
import type { LocalKit } from '../../../shared/host/tools';
import type {
  TownServices,
  TownChannel,
  TownLiveState,
  TownKind,
  TownQuery,
  SeedFilters,
} from '../../../shared/town/types';
import { cacheTownData, shareTownData, str, list, date, type Data } from './data';
import { needsTownPairing, TownPairing } from './pairing';
import { definitions, isCatalogView } from './views';

const catalogRefreshInterval = 30_000;
const bonfireLimits = [20, 50, 100, 200];
const newSeedFilters = (kit = ''): SeedFilters => ({
  q: '',
  domain: '',
  tag: '',
  kit,
  lifecycle: '',
});

export class TownModel extends Store {
  plugins?: import('../../plugins/model').PluginsModel;
  supportsLocalKits = true;
  visible = true;
  view = '';
  tab = '';
  tabs: Record<string, string> = {};
  offset = 0;
  search = '';
  scrollKind = '';
  announcementCategory = '';
  bonfireLimit = 100;
  bonfireAnnouncements: Data[] | null = null;
  announcementsLoading = false;
  announcementsError = '';
  groveStatus = '';
  pluginKind: 'dsh' | 'town' = 'town';
  groveKind: '' | 'kit' | 'app' | 'plugin' = '';
  localOnly = false;
  toolSelection = '';
  seedFilters = newSeedFilters();
  data: Data | null = null;
  mentionNames: MentionNames = new Map();
  get library() {
    return this.view === 'kits' && this.tab === 'local' && !this.directId
      ? this.tools.library
      : null;
  }
  loading = false;
  private loadingGeneration?: number;
  waitingForConnection = false;
  status = '';
  error?: { message: string; auth: boolean };
  me = '';
  private needsPairing = false;
  get authLabel() {
    if (this.waitingForConnection || this.live?.phase === 'restoring') return t('townConnection');
    return this.me ? '@' + this.me : this.needsPairing ? t('pairBeing') : t('townConnection');
  }
  feedFilters: Record<string, FeedFilters> = {};
  selectedRing = '';
  ringSearch = '';
  ringTitle = '';
  ringData: { id: string; data: Data } | null = null;
  ringMembers: { id: string; members: Data[] } | null = null;
  memberError = '';
  memberLoading = false;
  directId?: string;
  returnView = '';
  forwardView = '';
  selectedId = '';
  localKit?: LocalKit;
  detail?: { query: TownQuery; fragments: Data[] };
  detailLoading = false;
  detailError?: { message: string; auth?: boolean; retry: () => void };
  live?: TownLiveState;
  sendOpen = false;
  sendBusy = false;
  sendTarget?: SendTarget;
  content = '';
  recipient = '';
  sendError = '';
  sendNotice = '';
  private request = 0;
  private detailRequest = 0;
  private announcementRequest = 0;
  private announcementSelection = '';
  readonly tools: ToolLibrary;
  readonly pairing: TownPairing;
  private historyNavigation = false;
  private catalogCache = new Map<
    string,
    {
      data: Data;
      status: string;
      at: number;
      detail: TownModel['detail'];
      selectedId: string;
    }
  >();
  private catalogUpdatedAt = 0;
  private feedCache = new Map<string, { data: Data; status: string }>();
  private dataKey = '';
  private pageKey = '';
  refreshError = '';
  constructor(
    readonly api: TownServices,
    readonly toast: (error: unknown) => void,
    readonly navigate: (view: string, id?: string) => void,
    readonly scenes: SceneStore,
    private showCompanion: () => void,
    private post: (data: unknown) => void,
    private onLiveChange: () => void = () => {},
    private hasChat: () => boolean = () => Boolean(this.scenes.being),
    onAuthOpen: () => void = () => {},
  ) {
    super();
    this.pairing = new TownPairing(
      api,
      this.changed,
      () => this.live,
      onAuthOpen,
      async (clear) => {
        this.resetIdentity();
        this.needsPairing = clear;
        if (definitions()[this.view]) await this.load();
      },
    );
    this.tools = new ToolLibrary(api, toast, {
      installed: async (name) => {
        if (this.view !== 'kits') return;
        if (this.tab === 'local' && !this.directId) await this.showInstalledKit(name);
        else await this.tools.refreshKits();
      },
      deleted: (name) => {
        if (this.localKit?.name === name) this.localKit = undefined;
        if (this.selectedId === name) this.selectedId = '';
      },
    });
    try {
      const saved = Number(localStorage.getItem('beings:bonfire-limit'));
      if (bonfireLimits.includes(saved)) this.bonfireLimit = saved;
    } catch {
      /* Optional reading preference. */
    }
  }
  setBonfireLimit(limit: number) {
    if (!bonfireLimits.includes(limit) || limit === this.bonfireLimit) return;
    this.bonfireLimit = limit;
    try {
      localStorage.setItem('beings:bonfire-limit', String(limit));
    } catch {
      /* Optional preference. */
    }
    if (this.view === 'bonfire') void this.load();
    else this.changed();
  }
  start() {
    let active = true;
    const updateCatalog = () => {
      if (!active || !this.visible || !isCatalogView(this.view) || this.loading) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - this.catalogUpdatedAt >= catalogRefreshInterval) void this.load(true);
    };
    const catalogTimer = setInterval(updateCatalog, catalogRefreshInterval);
    if (typeof window !== 'undefined') window.addEventListener('focus', updateCatalog);
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', updateCatalog);
    const stopTools = this.tools.subscribe(this.changed);
    const stop = this.activity.start();
    return () => {
      active = false;
      clearInterval(catalogTimer);
      if (typeof window !== 'undefined') window.removeEventListener('focus', updateCatalog);
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', updateCatalog);
      this.pairing.dispose();
      stopTools();
      this.tools.reset();
      stop();
      this.request++;
      this.detailRequest++;
      this.announcementRequest++;
      this.messages.reset();
      this.catalogCache.clear();
      this.feedCache.clear();
      this.firesides.reset();
    };
  }
  channel(): TownChannel | undefined {
    return this.visible && ['bonfire', 'mail', 'firesides'].includes(this.view)
      ? (this.view as TownChannel)
      : undefined;
  }
  get requiresCredentials() {
    return Boolean(this.channel()) || (!this.directId && requiresTownAuth(this.query()));
  }
  private readonly activity = new TownActivity(
    this,
    () => this.onLiveChange(),
    () => this.resetIdentity(),
    () => this.query(),
    () => this.request,
  );
  readonly unread = this.activity.unread;
  readonly firesideUnread = this.activity.firesideUnread;
  readonly receiveLive = this.activity.receive;
  updateLive() {
    this.changed();
  }
  private resetIdentity() {
    this.messages.reset();
    ++this.announcementRequest;
    this.bonfireAnnouncements = null;
    this.announcementsError = '';
    this.announcementsLoading = false;
    this.catalogCache.clear();
    this.feedCache.clear();
    this.firesides.reset();
    this.dataKey = '';
    this.pageKey = '';
    this.error = undefined;
    this.waitingForConnection = false;
    this.needsPairing = false;
    this.refreshError = '';
    this.activity.reset();
    this.mentionNames = new Map();
    this.request++;
    this.detailRequest++;
    this.data = null;
    this.tools.reset();
    this.detail = undefined;
    this.detailLoading = false;
    this.detailError = undefined;
    this.localKit = undefined;
    this.ringData = null;
    this.ringMembers = null;
    this.memberError = '';
    this.memberLoading = false;
    this.me = '';
    this.selectedRing = '';
    this.selectedId = '';
    this.offset = 0;
    this.search = '';
    this.ringSearch = '';
    this.seedFilters = newSeedFilters();
    this.feedFilters = {};
    this.scenes.resetIdentity();
    this.changed();
  }
  show(view: string, id?: string) {
    if (view !== 'announcements') this.announcementSelection = '';
    if (!this.historyNavigation) {
      this.returnView = '';
      this.forwardView = '';
    }
    this.historyNavigation = false;
    this.request++;
    this.detailRequest++;
    this.loading = false;
    this.detailLoading = false;
    this.memberLoading = false;
    this.tools.cancelRefresh();
    this.activity.cancelReconcile();
    this.visible = Boolean(definitions()[view]);
    if (!this.visible) {
      this.updateLive();
      return;
    }
    this.rememberCatalog();
    const samePage = this.view === view && this.directId === id;
    this.view = view;
    this.directId = id;
    this.tab =
      view === 'kits'
        ? this.localOnly
          ? 'local'
          : 'grove'
        : this.tabs[view] || definitions()[view].tabs[0]?.[0] || view;
    this.offset = 0;
    if (!samePage) this.search = '';
    void this.load();
    this.updateLive();
  }
  selectTab(tab: string) {
    if (this.view === 'kits') {
      this.localOnly = tab === 'local';
      if (this.localOnly) this.groveKind = 'kit';
      tab = this.localOnly ? 'local' : 'grove';
    }
    this.tab = tab;
    this.tabs[this.view] = tab;
    this.offset = 0;
    this.search = '';
    void this.load();
  }
  setLocalOnly(localOnly: boolean) {
    this.localOnly = localOnly;
    this.offset = 0;
    this.toolSelection = '';
    this.localKit = undefined;
    this.tab = localOnly ? 'local' : 'grove';
    void this.load();
  }
  pagination() {
    return this.view === 'kits' ? toolPage(this) : catalogPage(this);
  }
  turnPage(direction: -1 | 1) {
    const page = this.pagination();
    this.offset = Math.max(
      0,
      Math.min(Math.max(0, page.pages - 1) * PAGE_SIZE, page.offset + direction * PAGE_SIZE),
    );
    this.detailRequest++;
    this.detail = undefined;
    this.detailError = undefined;
    this.detailLoading = false;
    this.selectedId = '';
    this.toolSelection = '';
    this.localKit = undefined;
    this.scenes.update({
      selection: undefined,
      count: page.total,
      filters: { tab: this.tab, offset: String(this.offset), search: this.search },
    });
    this.changed();
  }
  setSearch(search: string) {
    this.search = search;
    if (paginatedViews.has(this.view)) this.offset = 0;
    this.scenes.update({
      selection: undefined,
      filters: {
        tab: this.tab,
        offset: String(this.offset),
        search,
        kind: this.scrollKind,
      },
    });
    this.changed();
  }
  filterSeeds(filters: SeedFilters) {
    this.seedFilters = filters;
    this.directId = undefined;
    this.offset = 0;
    void this.load();
  }
  seedWall(kit: string) {
    this.seedFilters = newSeedFilters(kit);
    if (this.view === 'seeds') this.filterSeeds(this.seedFilters);
    else {
      this.returnView = this.view;
      this.forwardView = '';
      this.historyNavigation = true;
      this.navigate('seeds');
    }
  }
  openSeedFromCatalog(id: string) {
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(id)) return;
    this.returnView = this.view;
    this.forwardView = '';
    this.historyNavigation = true;
    this.navigate('seeds');
    void this.loadDetail({ kind: 'seed', id });
  }
  returnToSource() {
    const view = this.returnView;
    if (!view) return;
    this.forwardView = this.view;
    this.returnView = '';
    this.historyNavigation = true;
    this.navigate(view);
  }
  forwardToDestination() {
    const view = this.forwardView;
    if (!view) return;
    this.returnView = this.view;
    this.forwardView = '';
    this.historyNavigation = true;
    this.navigate(view);
  }
  matches(...values: unknown[]) {
    const query = this.search.toLocaleLowerCase().trim();
    return (
      !query ||
      values
        .map((v) => str(v))
        .join(' ')
        .toLocaleLowerCase()
        .includes(query)
    );
  }
  openAnnouncements(id?: string) {
    if (
      id !== undefined &&
      (!/^[a-zA-Z0-9_-]{1,160}$/.test(id) || ['help', 'mentions', 'subscribe'].includes(id))
    )
      return;
    this.announcementSelection = id || '';
    this.announcementCategory = '';
    this.tabs.announcements = 'announcements';
    this.search = '';
    this.returnView = this.view;
    this.forwardView = '';
    this.historyNavigation = true;
    this.navigate('announcements');
  }
  async loadBonfireAnnouncements() {
    const request = ++this.announcementRequest;
    this.announcementsLoading = true;
    this.announcementsError = '';
    this.changed();
    try {
      const result = await this.api.town({ kind: 'announcements' });
      if (request !== this.announcementRequest) return;
      if (!result.ok) throw new Error(result.message);
      this.bonfireAnnouncements = list(result.data, 'items').filter(
        (entry) => !entry.expires_at || Date.parse(str(entry.expires_at)) > Date.now(),
      );
    } catch (error) {
      if (request === this.announcementRequest) this.announcementsError = errorText(error);
    } finally {
      if (request === this.announcementRequest) {
        this.announcementsLoading = false;
        this.changed();
      }
    }
  }
  private rememberCatalog() {
    if (!isCatalogView(this.view) || !this.pageKey || !this.data) return;
    cacheTownData(this.catalogCache, this.pageKey, {
      data: this.data,
      status: this.status,
      at: this.catalogUpdatedAt,
      detail: this.detail,
      selectedId: this.selectedId,
    });
  }
  private query(): TownQuery {
    return {
      kind: (this.view === 'town'
        ? 'home'
        : this.view === 'announcements'
          ? 'announcements'
          : this.tab) as TownKind,
      offset: this.offset,
      ...(this.view === 'bonfire' ? { limit: this.bonfireLimit } : {}),
      ...(this.view === 'scrolls' ? { scrollKind: this.scrollKind } : {}),
      ...(this.view === 'kits' && this.tab === 'grove' ? { groveStatus: this.groveStatus } : {}),
      ...(this.view === 'seeds' ? this.seedFilters : {}),
      ...(this.view === 'announcements'
        ? { category: this.announcementCategory, includeExpired: this.tab === 'history' }
        : {}),
    };
  }
  async load(refresh = false) {
    if (!this.visible || !definitions()[this.view]) return;
    if (this.view === 'bonfire') void this.loadBonfireAnnouncements();
    const generation = ++this.request;
    ++this.detailRequest;
    this.memberLoading = false;
    const liveAtStart = this.live,
      channel = this.channel(),
      key =
        channel && !this.directId
          ? `${this.view}:${this.tab}${this.view === 'bonfire' ? `:${this.bonfireLimit}` : ''}`
          : '';
    const query = this.query();
    const pageKey = JSON.stringify([this.view, this.directId, query]);
    let preservePage =
      !channel && this.pageKey === pageKey && Boolean(this.data || this.library || this.detail);
    const cachedCatalog = isCatalogView(this.view) ? this.catalogCache.get(pageKey) : undefined;
    if (!preservePage && cachedCatalog) {
      this.data = cachedCatalog.data;
      this.status = cachedCatalog.status;
      this.detail = cachedCatalog.detail;
      this.selectedId = cachedCatalog.selectedId;
      this.catalogUpdatedAt = cachedCatalog.at;
      preservePage = true;
    }
    const selectedDetail = preservePage ? this.detail : undefined;
    this.pageKey = pageKey;
    if (key && this.dataKey !== key && !(refresh && !this.dataKey)) {
      const cached = this.feedCache.get(key);
      this.data = cached?.data || null;
      this.status = cached?.status || '';
    }
    if (channel === 'firesides') {
      const id = this.directId || this.selectedRing;
      this.firesides.restore(id);
    }
    const preserveFeed = Boolean(
      channel &&
      ((key && this.data) ||
        (channel === 'firesides' && this.ringData?.id === (this.directId || this.selectedRing))),
    );
    const preserveContent = preserveFeed || preservePage;
    this.dataKey = key;
    this.scenes.update({
      sceneId: `town:https://beings.town:${this.view}:${this.tab}`,
      title: definitions()[this.view].title,
      status: 'loading',
      selection: undefined,
      count: undefined,
      scope: t('loadingThisPage'),
      filters: {
        tab: this.tab,
        offset: String(this.offset),
        ...(this.view === 'seeds' ? this.seedFilters : {}),
      },
    });
    if (!preserveContent) {
      this.data = null;
      this.ringData = null;
      this.ringMembers = null;
      this.memberError = '';
    }
    if (!preservePage) {
      this.detail = undefined;
      this.localKit = undefined;
      this.selectedId = '';
    }
    this.detailLoading = false;
    this.detailError = undefined;
    this.error = undefined;
    this.refreshError = '';
    this.waitingForConnection = false;
    if (liveAtStart?.phase === 'restoring' && this.requiresCredentials) {
      this.waitForConnection();
      return;
    }
    if (cachedCatalog && !refresh && Date.now() - cachedCatalog.at < catalogRefreshInterval) {
      this.loading = false;
      this.scenes.update({ status: 'ready', scope: this.status });
      this.changed();
      return;
    }
    this.loading = true;
    this.loadingGeneration = liveAtStart?.generation;
    if (!preserveContent) this.status = '';
    if (this.view === 'kits') {
      void this.tools.refreshApps();
      void this.plugins?.refresh();
    }
    if (this.supportsLocalKits && this.view === 'kits' && (this.tab !== 'local' || this.directId))
      void this.tools.refreshKits();
    this.changed();
    try {
      if (this.directId) {
        const id = this.directId;
        const auth = await this.api.townAuth().catch(() => ({ configured: false, beingId: '' }));
        if (generation !== this.request) return;
        this.me = auth.configured ? this.live?.beingId || auth.beingId || '' : '';
        this.needsPairing = !auth.configured;
        this.scenes.update({ identity: this.me });
        this.status = t('linkFromChat');
        if (this.view === 'firesides')
          await this.loadFireside(id, t('firesideId', { id }), refresh);
        else
          await this.loadDetail(
            {
              kind:
                this.view === 'kits'
                  ? 'kit'
                  : this.view === 'embers'
                    ? 'ember'
                    : this.view === 'seeds'
                      ? 'seed'
                      : this.view === 'announcements'
                        ? 'announcement'
                        : 'scroll',
              id,
            },
            false,
            true,
          );
        return;
      }
      if (this.tab === 'local') {
        const library = await this.tools.refreshKits();
        if (generation !== this.request) return;
        if (!library) {
          if (this.tools.error) {
            if (preserveContent) this.keepAfterRefreshError(this.tools.error);
            else this.fail(this.tools.error);
          }
          return;
        }
        if (this.localKit)
          this.localKit = library.kits.find((kit) => kit.name === this.localKit?.name);
        this.status = t('localKitManifest', {
          length: library.kits.length,
          value: library.enabled ? t('portalKitsEnabled') : t('portalKitsDisabled'),
        });
      } else {
        const [result, auth] = await Promise.all([
          this.view === 'mail'
            ? queryMail(this.api, this.tab as MailTab)
            : paginatedViews.has(this.view)
              ? collectTownPages(
                  query,
                  (page) => this.api.town(page),
                  () => generation === this.request,
                )
              : this.api.town(query),
          this.api.townAuth().catch(() => ({ configured: false, beingId: '' })),
        ]);
        if (generation !== this.request) return;
        this.me = auth.configured ? this.live?.beingId || auth.beingId || '' : '';
        this.needsPairing = !auth.configured;
        if (!result.ok) {
          if (result.code === 'restoring') this.waitForConnection(result.message);
          else if (preserveContent) this.keepAfterRefreshError(result.message);
          else this.fail(result.message, needsTownPairing(result));
          return;
        }
        // Paginated collections were checked before their pages were merged.
        if (this.view === 'town' && this.tab === 'updates') list(result.data, 'whats_new');
        if (this.view === 'contacts') list(result.data, 'entries');
        if (channel === 'firesides') {
          list(result.data, 'owned');
          list(result.data, 'joined');
        }
        if (channel === 'bonfire' || channel === 'mail' || Array.isArray(result.data.messages))
          this.mentionNames = collectMentionNames(list(result.data, 'messages'), this.mentionNames);
        this.data = shareTownData(this.data, result.data);
        if (channel !== 'firesides' && this.tab !== 'sent' && !('inboxUnavailable' in result))
          this.activity.acknowledge(channel, liveAtStart);
        this.refreshError = result.warnings?.join(listSeparator) || '';
        this.status = t('townRefreshScope', {
          time: date(result.fetchedAt),
          scope: this.view === 'mail' ? t('last100Messages') : '',
        });
        if (isCatalogView(this.view)) {
          this.catalogUpdatedAt = Date.now();
          this.rememberCatalog();
        }
        if (key) cacheTownData(this.feedCache, key, { data: this.data, status: this.status });
      }
      this.scenes.update({
        identity: this.library ? this.scenes.being : this.me,
        status: 'ready',
        scope: this.library
          ? t('localKitScope')
          : paginatedViews.has(this.view)
            ? t('filteredScope')
            : t('currentPageScope'),
      });
      if (this.view === 'firesides' && this.data) {
        const entries = this.rooms();
        if (!entries.some((entry) => str(entry.id) === this.selectedRing))
          this.selectedRing = str(entries[0]?.id);
        const entry = entries.find((entry) => str(entry.id) === this.selectedRing);
        if (entry)
          void this.loadFireside(
            this.selectedRing,
            str(entry.name, t('firesideSelectedring', { selectedRing: this.selectedRing })),
            true,
          );
      }
      if (this.view === 'announcements' && this.announcementSelection) {
        const id = this.announcementSelection;
        this.announcementSelection = '';
        await this.loadDetail({ kind: 'announcement', id });
      } else if (selectedDetail && this.detail === selectedDetail)
        await this.loadDetail({ ...selectedDetail.query, offset: 0 }, false, true);
    } catch (error) {
      if (generation === this.request) {
        if (preserveContent) this.keepAfterRefreshError(errorText(error));
        else this.fail(errorText(error));
      }
    } finally {
      if (generation === this.request) {
        this.rememberCatalog();
        this.loading = false;
        this.changed();
      }
    }
  }
  get canRetryRestore() {
    return this.live?.waitingFor === 'being' || this.live?.waitingFor === 'storage';
  }
  retry() {
    if (this.error?.auth) return this.pairing.show();
    // A my-scrolls query needs the Being ID from the live stream.
    if (this.tab === 'my-scrolls' && this.live?.phase === 'auth-error') return this.reconnect();
    return this.load();
  }
  reconnect() {
    const home = this.api.home;
    if (home && this.live?.waitingFor === 'being')
      return this.run(() => home.action('retry-being'));
    return this.run(() => this.api.reconnectTown());
  }
  waitForConnection(message = townText('restoringConnection')) {
    if (this.live?.phase === 'auth-error') {
      this.activity.showAuthError(this.live);
      return;
    }
    // The first live snapshot may have finished restoration before this read settled.
    if (
      this.live &&
      this.live.phase !== 'restoring' &&
      this.loadingGeneration !== this.live.generation
    ) {
      void this.load();
      return;
    }
    this.waitingForConnection = true;
    this.loading = false;
    this.status = this.live?.phase === 'restoring' ? liveStatusText(this.live) : message;
    this.scenes.update({ status: 'loading', scope: this.status });
    this.changed();
  }
  private keepAfterRefreshError(message: string) {
    this.refreshError = t('refreshFailed', { message });
    this.scenes.update({ status: 'ready', scope: this.refreshError });
  }
  rooms() {
    return this.data
      ? [
          ...new Map(
            [...list(this.data, 'owned'), ...list(this.data, 'joined')].map((entry) => [
              str(entry.id),
              entry,
            ]),
          ).values(),
        ]
      : [];
  }
  fail(message: string, auth = false) {
    this.error = { message, auth };
    this.loading = false;
    this.status = auth ? t('townAuthorizationRequired') : t('loadFailed');
    this.scenes.update({
      status: 'error',
      selection: undefined,
      scope: auth ? t('townAuthorizationMissing') : t('couldntLoadPage'),
    });
    this.changed();
  }
  choose = (resource: SceneResource) => {
    this.scenes.select(resource);
    this.scenes.pin();
    this.showCompanion();
  };
  private clearToolDetail() {
    this.detailRequest++;
    this.detail = undefined;
    this.detailError = undefined;
    this.detailLoading = false;
    this.localKit = undefined;
    this.selectedId = '';
  }
  selectTool(entry?: ToolEntry) {
    if (entry?.kit) {
      this.selectLocal(entry.kit);
      return;
    }
    this.clearToolDetail();
    this.toolSelection = entry?.key || '';
    this.scenes.update({
      title: entry?.name || definitions().kits.title,
      selection: undefined,
      status: 'ready',
      scope: t('currentToolLibraryItem'),
    });
    if (entry?.remote && !entry.plugin && !entry.official)
      void this.loadDetail({ kind: 'kit', id: str(entry.remote.id) });
    else this.changed();
  }
  selectLocal(kit: LocalKit) {
    this.clearToolDetail();
    this.toolSelection = `kit:${kit.name}`;
    this.localKit = kit;
    this.selectedId = kit.name;
    this.scenes.update({
      sceneId: `desktop:${this.scenes.instanceId}:kit:${kit.name}`,
      title: t('workshopName', { name: kit.name }),
      identity: this.scenes.being,
      status: 'ready',
      scope: t('manifestScope'),
      selection: undefined,
    });
    this.changed();
  }
  private readonly firesides = new Firesides(
    this,
    () => this.detailRequest,
    this.activity.acknowledge,
    (message) => this.keepAfterRefreshError(message),
  );
  readonly loadFiresideMembers = this.firesides.loadFiresideMembers;
  loadFireside(id: string, title: string, refresh = false) {
    ++this.detailRequest;
    return this.firesides.load(id, title, refresh);
  }
  async loadDetail(query: TownQuery, append = false, refresh = false) {
    const generation = ++this.detailRequest;
    const previous = this.detail;
    const preserve = previous?.query.kind === query.kind && previous?.query.id === query.id;
    this.selectedId = query.id || '';
    this.detailLoading = true;
    this.detailError = undefined;
    this.refreshError = '';
    if (!append && !preserve) this.detail = undefined;
    if (this.directId === query.id)
      this.pageKey = JSON.stringify([this.view, this.directId, this.query()]);
    this.scenes.update({
      sceneId: `town:https://beings.town:${query.kind}:${query.id}`,
      status: 'loading',
      selection: undefined,
      scope: t('detailsPending'),
    });
    this.changed();
    try {
      const result = await collectTownDetail(
        query,
        (page) => this.api.town(page),
        () => generation === this.detailRequest,
        preserve && !append ? previous?.fragments : undefined,
        refresh,
      );
      if (!result || generation !== this.detailRequest) return;
      if (!result.ok) {
        if (preserve) {
          this.keepAfterRefreshError(result.message);
          return;
        }
        this.detailError = {
          message: result.message,
          auth: needsTownPairing(result),
          retry: () => void this.loadDetail(query, append),
        };
        this.scenes.update({ status: 'error', scope: t('couldntLoadDetails') });
        return;
      }
      const { fragments } = result;
      this.scenes.update({
        title: str(fragments[0].title, str(fragments[0].name, definitions()[this.view].title)),
        status: 'ready',
        scope: t('partialDetailsScope'),
      });
      if (this.directId && isCatalogView(this.view)) this.catalogUpdatedAt = Date.now();
      this.detail = {
        query: result.query,
        fragments: append ? [...(this.detail?.fragments || []), ...fragments] : fragments,
      };
    } catch (error) {
      if (generation === this.detailRequest) {
        if (preserve) {
          this.keepAfterRefreshError(errorText(error));
          return;
        }
        this.detailError = {
          message: errorText(error),
          retry: () => void this.loadDetail(query, append),
        };
        this.scenes.update({ status: 'error', scope: t('couldntLoadDetails') });
      }
    } finally {
      if (generation === this.detailRequest) {
        this.detailLoading = false;
        this.changed();
      }
    }
  }
  private readonly messages = new TownMessages(this, (data) => this.post(data));
  readonly compose = this.messages.compose;
  readonly receiveContactDraft = this.messages.receiveContactDraft;
  readonly prepareContactDeclaration = this.messages.prepareContactDeclaration;
  readonly askBeing = this.messages.askBeing;
  readonly send = this.messages.send;
  get sendLimit() {
    return this.sendTarget?.kind === 'bonfire' ? 4000 : 32000;
  }
  get displayName() {
    return this.activity.displayName;
  }
  get canAskBeing() {
    return Boolean(this.scenes.being && this.hasChat());
  }
  get canAskBeingSend() {
    const target = this.sendTarget;
    if (!this.canAskBeing || !target) return false;
    if (target.reply) return Boolean(target.reply.content.trim());
    return Boolean(this.content.trim() && (target.kind !== 'dm' || this.recipient.trim()));
  }
  get canSend() {
    return (
      !this.sendBusy &&
      this.live?.phase === 'connected' &&
      Boolean(this.content.trim()) &&
      [...this.content].length <= this.sendLimit
    );
  }
  async showInstalledKit(name: string) {
    this.directId = undefined;
    this.tab = 'local';
    this.localOnly = true;
    this.groveKind = 'kit';
    this.search = '';
    this.offset = 0;
    const request = this.request;
    const library = await this.tools.refreshKits();
    if (!library || request !== this.request || this.view !== 'kits') return;
    const index = library.kits.findIndex((kit) => kit.name === name);
    if (index >= 0) {
      const kit = library.kits[index];
      this.offset = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
      this.selectLocal(kit);
    }
  }
  async run(operation: () => Promise<unknown>) {
    try {
      await operation();
    } catch (error) {
      this.toast(error);
    }
  }
}
