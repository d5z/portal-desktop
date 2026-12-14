import { t } from '../../locales/work';
import type { WorkModel } from './work';
import {
  combineTaskFilters,
  defaultGoalTaskView,
  defaultTaskView,
  readSavedTaskViews,
  readTaskViewSettings,
  sameTaskView,
  sameTaskViewDefinition,
  type SavedTaskView,
  type TaskDisplay,
  type TaskViewDefinition,
  type TaskViewState,
  type WorkTaskLayout,
} from './task-view';

type WorkAuxiliaryView = 'sessions';
export type TaskViewOrigin = Pick<
  WorkModel,
  'panel' | 'projectId' | 'goalId' | 'activeSavedTaskView' | 'projectOverview'
>;
type TaskViewDraft = {
  viewId: string;
  definition: TaskViewDefinition;
  initial: TaskViewDefinition;
  origin: TaskViewOrigin;
};

// View preferences and drafts belong to one Being. Navigation history and selection
// stay with WorkModel, including when returning from an editor to an earlier view.
export class TaskViews {
  constructor(
    private readonly work: Pick<
      WorkModel,
      | keyof TaskViewOrigin
      | 'changed'
      | 'projects'
      | 'itemId'
      | 'selectedId'
      | 'importing'
      | 'endpoint'
    >,
    private readonly showPanel: (
      panel: WorkModel['panel'],
      projectId?: string,
      goalId?: string,
      viewId?: string,
      projectOverview?: boolean,
    ) => void,
    private readonly rememberView: (origin?: TaskViewOrigin) => void,
    private readonly forgetView: (id: string) => void,
  ) {}
  configure() {
    const { endpoint } = this.work;
    this.taskGroupExpansion.clear();
    this.taskViews.clear();
    this.draft = undefined;
    this.error = '';
    this.pendingNavigation = undefined;
    this.saved = [];
    this.pinned = [];
    try {
      const legacy = JSON.parse(
        globalThis.localStorage?.getItem('beings:work-navigation:' + endpoint) || '{}',
      );
      const pins: unknown =
        JSON.parse(globalThis.localStorage?.getItem(this.pinnedViewsKey) || 'null') ?? legacy.pins;
      if (Array.isArray(pins) && pins.includes('sessions')) this.pinned = ['sessions'];
      const stored =
        globalThis.localStorage?.getItem(this.savedTaskViewsKey) ??
        globalThis.localStorage?.getItem('beings:work-views:' + endpoint);
      const data = stored ? JSON.parse(stored) : legacy.views;
      this.saved = readSavedTaskViews(data?.views ?? data);
      const draft = data?.draft as TaskViewDraft | undefined;
      if (
        draft?.definition?.settings?.display &&
        draft.initial &&
        draft.origin &&
        (!draft.viewId || this.saved.some((view) => view.id === draft.viewId))
      ) {
        this.draft = {
          ...draft,
          definition: {
            ...draft.definition,
            settings: readTaskViewSettings(draft.definition.settings),
          },
          initial: { ...draft.initial, settings: readTaskViewSettings(draft.initial.settings) },
        };
      }
    } catch {
      /* Local preferences may be unavailable during startup. */
    }
  }
  private readonly taskViews = new Map<string, TaskViewState>();
  saved: SavedTaskView[] = [];
  pinned: WorkAuxiliaryView[] = [];
  private get pinnedViewsKey() {
    return 'beings:work-pinned-views:' + this.work.endpoint;
  }
  togglePinnedView(view: WorkAuxiliaryView) {
    const next = this.pinned.includes(view)
      ? this.pinned.filter((pin) => pin !== view)
      : [...this.pinned, view];
    globalThis.localStorage?.setItem(this.pinnedViewsKey, JSON.stringify(next));
    this.pinned = next;
    this.work.changed();
  }
  draft?: TaskViewDraft;
  error = '';
  pendingNavigation?: () => void;
  private get savedTaskViewsKey() {
    return 'beings:work-task-view-settings:' + this.work.endpoint;
  }
  private get taskViewKey() {
    return this.draft
      ? 'view-draft'
      : this.work.panel === 'goals'
        ? 'goal:' + this.work.goalId
        : this.work.activeSavedTaskView
          ? 'saved:' + this.work.activeSavedTaskView
          : 'tasks:' + this.work.projectId;
  }
  get active() {
    return this.saved.find((view) => view.id === this.work.activeSavedTaskView);
  }
  get scopeId() {
    return this.draft?.definition.projectId ?? this.work.projectId;
  }
  get savedSettings() {
    return this.draft ? undefined : this.active?.settings;
  }
  get current() {
    return (
      this.draft?.definition.settings ??
      this.taskViews.get(this.taskViewKey) ??
      (this.work.panel === 'goals'
        ? defaultGoalTaskView
        : this.savedSettings
          ? {
              search: '',
              filters: {},
              display: this.savedSettings.display,
            }
          : defaultTaskView)
    );
  }
  get layout() {
    return this.current.display.layout;
  }
  get hasChanges() {
    const saved = this.savedSettings;
    return !sameTaskView(
      { ...this.current, search: '' },
      saved ? { search: '', filters: {}, display: saved.display } : defaultTaskView,
    );
  }
  update(changes: Partial<TaskViewState>) {
    const next = { ...this.current, ...changes };
    if (this.draft) {
      this.updateDraft({ settings: next });
      return;
    }
    this.error = '';
    this.taskViews.set(this.taskViewKey, next);
    this.work.changed();
  }
  setDisplay(changes: Partial<TaskDisplay>) {
    this.update({ display: { ...this.current.display, ...changes } });
  }
  setLayout(layout: WorkTaskLayout) {
    this.setDisplay({ layout });
  }

  private writeTaskViews(views: SavedTaskView[], draft?: TaskViewDraft) {
    globalThis.localStorage?.setItem(this.savedTaskViewsKey, JSON.stringify({ views, draft }));
    this.saved = views;
    this.draft = draft;
  }
  private taskViewName(value: string, id = '') {
    const name = value.trim();
    if (!name || name.length > 60) throw new Error(t('viewNameLength'));
    if (this.saved.some((view) => view.id !== id && view.name === name))
      throw new Error(t('viewNameTaken'));
    return name;
  }
  private get currentTaskViewOrigin(): TaskViewOrigin {
    const { panel, projectId, goalId, activeSavedTaskView, projectOverview } = this.work;
    return { panel, projectId, goalId, activeSavedTaskView, projectOverview };
  }
  open(view: SavedTaskView) {
    if (
      this.deferNavigation(() => {
        const current = this.saved.find((row) => row.id === view.id);
        if (current) this.open(current);
      })
    )
      return;
    if (
      this.work.activeSavedTaskView === view.id &&
      this.work.panel === 'items' &&
      !this.work.itemId &&
      !this.work.selectedId &&
      !this.work.importing
    )
      return;
    this.rememberView();
    this.taskViews.delete('saved:' + view.id);
    this.showPanel('items', view.projectId, '', view.id);
  }
  start(mode: 'new' | 'current' | 'edit' | 'copy', view?: SavedTaskView) {
    if (
      this.deferNavigation(() =>
        this.start(mode, view && this.saved.find((row) => row.id === view.id)),
      )
    )
      return;
    const origin = this.currentTaskViewOrigin;
    let definition: TaskViewDefinition = {
      name: '',
      description: '',
      projectId: '',
      settings: defaultTaskView,
    };
    try {
      if (mode === 'current') {
        definition = {
          ...definition,
          projectId: this.work.projectId,
          settings: this.currentTaskViewDefinition(),
        };
      } else if (mode === 'edit' || mode === 'copy') {
        if (!view) return;
        const { name, description, projectId, settings } = view;
        definition = {
          name: mode === 'copy' ? t('viewCopy', { value: name.slice(0, 56) }) : name,
          description,
          projectId,
          settings,
        };
      }
      this.error = '';
      const draft = {
        viewId: mode === 'edit' ? view!.id : '',
        definition,
        initial: definition,
        origin,
      };
      this.showPanel('items');
      this.storeDraft(draft);
    } catch (error) {
      this.error = (error as Error).message;
      this.work.changed();
    }
  }
  updateDraft(changes: Partial<TaskViewDefinition>) {
    const draft = this.draft;
    if (!draft) return;
    this.storeDraft({ ...draft, definition: { ...draft.definition, ...changes } });
  }
  private storeDraft(next: TaskViewDraft) {
    this.error = '';
    try {
      this.writeTaskViews(this.saved, next);
    } catch {
      this.draft = next;
      this.error = t('saveDraftFailed');
    }
    this.work.changed();
  }
  setScope(projectId: string) {
    const settings = this.draft?.definition.settings;
    if (!settings) return;
    const filters = { ...settings.filters };
    if (projectId) delete filters.projectId;
    this.updateDraft({ projectId, settings: { ...settings, filters } });
  }
  private currentTaskViewDefinition(): TaskViewState {
    const saved = this.savedSettings;
    const filters = combineTaskFilters(saved?.filters ?? {}, this.current.filters);
    if (!filters) throw new Error(t('temporaryFiltersConflict'));
    return { filters, search: saved?.search ?? '', display: this.current.display };
  }
  saveCurrent() {
    const view = this.active;
    if (!view || this.draft) return;
    const search = this.current.search;
    const settings = this.currentTaskViewDefinition();
    this.updateSavedTaskView({ ...view, settings });
    this.taskViews.set('saved:' + view.id, { search, filters: {}, display: settings.display });
    this.error = '';
    this.work.changed();
  }
  private updateSavedTaskView(view: SavedTaskView) {
    this.writeTaskViews(
      this.saved.map((row) => (row.id === view.id ? view : row)),
      this.draft,
    );
  }
  saveDraft(rememberOrigin = true) {
    const draft = this.draft;
    if (!draft) return false;
    try {
      const name = this.taskViewName(draft.definition.name, draft.viewId);
      const existing = this.saved.find((view) => view.id === draft.viewId);
      if (draft.viewId && !existing) throw new Error(t('viewToEditNotFound'));
      const view = {
        ...draft.definition,
        name,
        description: draft.definition.description.trim(),
        id: existing?.id ?? crypto.randomUUID(),
        pinned: existing?.pinned ?? true,
      };
      if (existing) this.writeTaskViews(this.saved.map((row) => (row.id === view.id ? view : row)));
      else this.writeTaskViews([...this.saved, view]);
      this.taskViews.delete('saved:' + view.id);
      this.error = '';
      if (rememberOrigin && draft.origin.activeSavedTaskView !== view.id) {
        this.rememberView(draft.origin);
      }
      this.showPanel('items', view.projectId, '', view.id);
      return true;
    } catch (error) {
      this.error =
        error instanceof DOMException ? t('couldNotSaveTheViewTry') : (error as Error).message;
      this.work.changed();
      return false;
    }
  }
  restore(origin: TaskViewOrigin) {
    const saved = this.saved.find((view) => view.id === origin.activeSavedTaskView);
    this.showPanel(
      origin.panel,
      saved?.projectId ?? origin.projectId,
      origin.goalId,
      saved?.id,
      origin.projectOverview,
    );
  }
  cancelDraft() {
    const draft = this.draft;
    if (!draft) return true;
    try {
      this.writeTaskViews(this.saved);
    } catch {
      this.error = t('clearDraftFailed');
      this.work.changed();
      return false;
    }
    this.error = '';
    this.restore(draft.origin);
    return true;
  }
  deferNavigation(action: () => void) {
    const draft = this.draft;
    if (!draft) return false;
    if (sameTaskViewDefinition(draft.definition, draft.initial) && this.cancelDraft()) return false;
    this.pendingNavigation = action;
    this.work.changed();
    return true;
  }
  leaveEditor(choice: 'save' | 'discard' | 'continue') {
    const action = this.pendingNavigation;
    this.pendingNavigation = undefined;
    this.work.changed();
    if (choice === 'continue') return;
    if (choice === 'save' ? this.saveDraft(false) : this.cancelDraft()) action?.();
  }
  rename(id: string, value: string) {
    const view = this.saved.find((row) => row.id === id);
    if (!view) return;
    this.updateSavedTaskView({ ...view, name: this.taskViewName(value, id) });
    this.work.changed();
  }
  togglePinned(id: string) {
    const view = this.saved.find((row) => row.id === id);
    if (!view) return;
    this.updateSavedTaskView({ ...view, pinned: !view.pinned });
    this.work.changed();
  }
  reorder(id: string, targetId: string, after: boolean) {
    if (id === targetId) return;
    const view = this.saved.find((row) => row.id === id && row.pinned);
    if (!view) return;
    const next = this.saved.filter((row) => row.id !== id);
    const index = next.findIndex((row) => row.id === targetId && row.pinned);
    if (index < 0) return;
    next.splice(index + Number(after), 0, view);
    this.writeTaskViews(next, this.draft);
    this.work.changed();
  }
  remove(id: string) {
    const view = this.saved.find((row) => row.id === id);
    if (!view) return;
    const deletingDraft = this.draft?.viewId === id;
    const draft = deletingDraft ? undefined : this.draft;
    const updatedDraft =
      draft?.origin.activeSavedTaskView === id
        ? { ...draft, origin: { ...draft.origin, activeSavedTaskView: '' } }
        : draft;
    this.writeTaskViews(
      this.saved.filter((row) => row.id !== id),
      updatedDraft,
    );
    this.taskViews.delete('saved:' + id);
    this.forgetView(id);
    if (this.work.activeSavedTaskView === id || deletingDraft)
      this.showPanel(
        'items',
        view.projectId === 'unassigned' ||
          this.work.projects.some((row) => row.id === view.projectId)
          ? view.projectId
          : '',
      );
    else this.work.changed();
  }

  private readonly taskGroupExpansion = new Map<string, boolean>();
  groupOpen(grouping: string, id: string, fallback: boolean) {
    return (
      this.taskGroupExpansion.get(JSON.stringify([this.taskViewKey, grouping, id])) ?? fallback
    );
  }
  setGroupOpen(grouping: string, id: string, open: boolean) {
    this.taskGroupExpansion.set(JSON.stringify([this.taskViewKey, grouping, id]), open);
    this.work.changed();
  }
}
