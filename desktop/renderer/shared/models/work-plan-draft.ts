import type { Criterion, Plan, Step } from '../lib/work-plan-message';
import { Store } from './store';

export type PlanStep = Step & { included: boolean };
export type RowEditor =
  | { kind: 'step'; index: number; value: Step }
  | { kind: 'criterion'; index: number; value: Criterion };

function initialFields(plan: Plan, writable: boolean) {
  return {
    title: plan.title,
    summary: plan.summary,
    steps: plan.steps.map((step) => ({ ...step, included: true })),
    criteria: (plan.criteria || []).map((c) => (typeof c === 'string' ? { title: c } : c)),
    answers: plan.questions.map(() => ({ value: '', custom: false })),
    reviewer: plan.reviewer || '',
    note: plan.constraints || '',
    start: false,
    editingOverview: false,
    reopening: false,
    stepsOpen: !plan.questions.length || !writable,
    scopeOpen: true,
    criteriaOpen: false,
    editor: undefined as RowEditor | undefined,
    receipt: undefined as 'sent' | 'draft' | undefined,
    pending: undefined as 'draft' | 'create' | 'start' | undefined,
    error: '',
  };
}

// A virtual row can disappear during an edit or while submission is pending.
// Only keep plans the user interacted with, in the owning conversation.
export class WorkPlanDraft extends Store {
  readonly fields: ReturnType<typeof initialFields>;
  constructor(
    plan: Plan,
    writable: boolean,
    private readonly drafts?: Map<string, WorkPlanDraft>,
    private readonly key?: string,
  ) {
    super();
    this.fields = initialFields(plan, writable);
  }
  update = (patch: Partial<typeof this.fields>) => {
    if (this.key) this.drafts?.set(this.key, this);
    Object.assign(this.fields, patch);
    this.changed();
  };
}
