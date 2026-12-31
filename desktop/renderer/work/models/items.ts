import type {
  WorkItem,
  WorkCriterionReview,
  WorkItemFields,
  WorkOrderGroup,
  WorkStage,
} from '../../../shared/work/domain';
import type { EditableTrigger } from '../../../shared/work/plan';
import type { WorkModel } from './work';

export type TaskTextField = 'title' | 'description';
type TaskTextDraft = { value: string; original: string; version: number; editing: boolean };
export type TaskRequirementsDraft = {
  version: number;
  goal: string;
  specification: string;
  acceptanceCriteria: string[];
};
export type WorkAutomationDraft = Partial<{
  requireHumanAcceptance: boolean;
  executor: string;
  instruction: string;
  trigger: EditableTrigger['kind'];
  dependsOn: string[];
  at: string;
}>;

export class WorkItems {
  constructor(private readonly work: WorkModel) {}
  readonly taskTextDrafts = new Map<
    string,
    { note?: string; link?: string; title?: TaskTextDraft; description?: TaskTextDraft }
  >();
  readonly taskRequirementsDrafts = new Map<string, TaskRequirementsDraft>();
  answerDrafts = new Map<string, string>();
  readonly reviewEditors = new Map<
    string,
    { activeIndex?: number; drafts: Map<number, WorkCriterionReview> }
  >();
  readonly automationDrafts = new Map<string, WorkAutomationDraft>();
  private manualTaskDrafts = new Map<string, WorkItemFields>();
  configure(endpoint: string) {
    this.taskTextDrafts.clear();
    this.taskRequirementsDrafts.clear();
    // A form awaiting a reply can still clear its submitted values after unmount.
    this.answerDrafts = new Map();
    this.reviewEditors.clear();
    this.automationDrafts.clear();
    this.manualTaskDrafts.clear();
    try {
      this.manualTaskDrafts = new Map(
        JSON.parse(globalThis.localStorage?.getItem('beings:work-drafts:' + endpoint) || '[]'),
      );
    } catch {
      /* Local preferences may be unavailable during startup. */
    }
  }
  editItemExecution(item: WorkItem) {
    this.work.itemEditor = {
      id: item.id,
      fields: item,
      original: item,
      expectedVersion: item.planHistory?.at(-1)?.version || 1,
    };
    this.work.changed();
  }
  editTaskRequirements(item: WorkItem) {
    if (!this.taskRequirementsDrafts.has(item.id))
      this.taskRequirementsDrafts.set(item.id, {
        version: item.planHistory?.at(-1)?.version || 1,
        goal: item.goal || '',
        specification: item.specification || '',
        acceptanceCriteria: item.acceptanceCriteria || [],
      });
    this.work.changed();
  }
  async startItem(target: WorkItem, sceneId: string, executor: string) {
    const endpoint = this.work.endpoint;
    const launch = target.launches?.at(-1);
    const requestId =
      launch?.status === 'starting' || launch?.status === 'unconfirmed'
        ? launch.id
        : target.runIds.length
          ? crypto.randomUUID()
          : undefined;
    try {
      await this.work.workRequest(`items/${target.id}/runs`, 'POST', {
        scene_id: sceneId,
        request_id: requestId,
        executor: target.executor ? undefined : executor,
      });
    } finally {
      if (this.work.endpoint === endpoint) await this.work.refresh({ changed: true });
    }
  }
  readonly saveItem = async (
    id: string,
    fields: Partial<WorkItemFields>,
    expectedVersion?: number,
    launch?: { sceneId: string; executor: string },
  ) => {
    const endpoint = this.work.endpoint;
    const editor = this.work.itemEditor;
    const item = await this.work.workRequest<WorkItem>(
      id ? 'items/' + id : 'items',
      id ? 'PATCH' : 'POST',
      { ...fields, expectedVersion },
    );
    if (endpoint === this.work.endpoint) {
      if (editor?.draftKey) this.storeItemDraft(editor.draftKey);
      await this.work.refresh({ changed: true });
      if (endpoint === this.work.endpoint && this.work.itemEditor === editor) {
        this.work.itemEditor = undefined;
        if (!id && launch) {
          this.work.select(item.id, '', !editor?.originGoal);
          await this.startItem(item, launch.sceneId, launch.executor);
        } else if (!id && editor?.originGoal) this.work.openGoals(editor.originGoal);
        else if (!id && this.work.itemId && item.parentId !== this.work.itemId)
          this.work.select(item.id);
        else this.work.changed();
      }
    }
    return item;
  };
  async updateTaskFields(
    item: WorkItem,
    fields: Partial<WorkItemFields>,
    expectedVersion = item.planHistory?.at(-1)?.version || 1,
  ) {
    if (fields.stage) return this.moveItems([item.id], fields.stage);
    const endpoint = this.work.endpoint;
    await this.work.workRequest('items/' + item.id, 'PATCH', {
      ...fields,
      expectedVersion,
      ...(fields.projectId !== undefined && { expectedProjectId: item.projectId }),
    });
    if (endpoint === this.work.endpoint) await this.work.refresh({ changed: true });
  }
  async linkTaskGoal(itemId: string, goalId: string, add: boolean) {
    const endpoint = this.work.endpoint;
    await this.work.workRequest(`items/${itemId}/goals`, 'PATCH', { goalId, add });
    if (endpoint === this.work.endpoint) await this.work.refresh({ changed: true });
  }
  createItem(defaults: Partial<WorkItemFields> = {}) {
    if (this.work.views.deferNavigation(() => this.createItem(defaults))) return;
    const originGoal = this.work.panel === 'goals' ? this.work.goalId : '';
    if (
      this.work.panel !== 'items' ||
      this.work.projectOverview ||
      this.work.selectedId ||
      this.work.importing
    )
      this.work.openPanel('items', '', !!originGoal || this.work.panel === 'items');
    const executor =
      (defaults.parentId
        ? defaults.executor
        : this.work.executorChoices.find((agent) => agent.id === defaults.executor)?.id) || '';
    const context = [
      defaults.projectId ?? this.work.projectId,
      defaults.parentId || '',
      defaults.stage || '',
    ];
    const draftKey = JSON.stringify(
      defaults.priority || defaults.dueDate || defaults.labels?.length || defaults.goalIds?.length
        ? [
            ...context,
            {
              priority: defaults.priority,
              dueDate: defaults.dueDate,
              labels: defaults.labels,
              goalIds: defaults.goalIds,
            },
          ]
        : context,
    );
    this.work.itemEditor = {
      id: '',
      draftKey,
      originGoal,
      fields: this.manualTaskDrafts.get(draftKey) ?? {
        title: '',
        description: '',
        projectId: this.work.project?.id || '',
        stage: 'todo',
        priority: 'none',
        labels: [],
        dueDate: '',
        parentId: '',
        ...defaults,
        executor,
      },
    };

    this.work.changed();
  }
  storeItemDraft(key: string, fields?: WorkItemFields) {
    if (fields) this.manualTaskDrafts.set(key, fields);
    else this.manualTaskDrafts.delete(key);
    globalThis.localStorage?.setItem(
      'beings:work-drafts:' + this.work.endpoint,
      JSON.stringify([...this.manualTaskDrafts]),
    );
  }
  keepItemDraft() {
    const editor = this.work.itemEditor;
    if (!editor?.draftKey) return;
    this.storeItemDraft(editor.draftKey, editor.fields);
    this.work.itemEditor = undefined;
    if (editor.originGoal) this.work.openGoals(editor.originGoal);
    else this.work.changed();
  }
  readonly acceptDelivery = async (
    itemId: string,
    resultId: string,
    expectedVersion: number,
    deliveryPlanVersion?: number,
    acceptChangedInputs?: string,
  ) => {
    const endpoint = this.work.endpoint;
    try {
      await this.work.workRequest(`items/${itemId}/acceptance`, 'POST', {
        resultId,
        expectedVersion,
        deliveryPlanVersion,
        acceptChangedInputs,
      });
    } finally {
      // A rejected acceptance may mean another upstream version arrived during review.
      if (endpoint === this.work.endpoint) await this.work.refresh({ changed: true });
    }
  };
  async retryArchive(itemId: string, resultId: string) {
    const endpoint = this.work.endpoint;
    try {
      await this.work.workRequest(`items/${itemId}/retry-archive`, 'POST', { resultId });
    } finally {
      if (endpoint === this.work.endpoint) await this.work.refresh({ changed: true });
    }
  }
  readonly moveItems = async (ids: string[], stage: WorkStage) => {
    const endpoint = this.work.endpoint;
    await this.work.workRequest('items/batch', 'POST', { ids, stage });
    if (endpoint === this.work.endpoint) await this.work.refresh({ changed: true });
  };
  async reorderTask(
    item: WorkItem,
    anchor: WorkItem,
    edge: 'before' | 'after',
    group?: WorkOrderGroup,
  ) {
    const endpoint = this.work.endpoint;
    await this.work.workRequest('items/order', 'POST', { id: item.id, [edge]: anchor.id, group });
    if (endpoint === this.work.endpoint) await this.work.refresh({ changed: true });
  }
}
