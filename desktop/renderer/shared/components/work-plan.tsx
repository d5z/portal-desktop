import { localized, listSeparator } from '../../../shared/i18n';
import { t } from '../locales/common';
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Dialog } from './dialog';
import { Icon } from '../icons/icon';
import type { SubmittedWorkSplit } from '../../../shared/work/split';
import { agvExecutor } from '../../../shared/work/executor';
import { workPlanMessage, type Plan, type Step, type Criterion } from '../lib/work-plan-message';
import styles from './work-plan.module.scss';

import { planModelIssue, PlanRowEditor, type RowEditor } from './work-plan/row-editor';
import { PlanQuestions } from './work-plan/questions';
import { PlanSteps, dependencyLabel } from './work-plan/steps';

const executors = localized((): Record<string, string> => ({
  '': t('letBeingChoose'),
  internal: t('builtInSubagentLabel'),
  codex: 'Codex',
  deepseek: 'DeepSeek Harness',
  [agvExecutor.id]: agvExecutor.name,
}));

// Older conversations used one string per criterion.
export function readWorkPlan(text: string): Plan | undefined {
  let plan: Omit<Plan, 'steps'> & {
    steps: (Omit<Step, 'after'> & { after?: number | number[] })[];
  };
  try {
    plan = JSON.parse(text);
  } catch {
    return;
  }
  if (
    !plan ||
    !['task', 'goal'].includes(plan.kind) ||
    typeof plan.title !== 'string' ||
    !plan.title.trim() ||
    (plan.criteria !== undefined &&
      (!Array.isArray(plan.criteria) ||
        !plan.criteria.every(
          (c) =>
            typeof c === 'string' ||
            (c &&
              typeof c.title === 'string' &&
              [c.detail, c.evidence].every(
                (value) => value === undefined || typeof value === 'string',
              ) &&
              (c.method === undefined || c.method === 'agent' || c.method === 'human') &&
              (c.required === undefined || typeof c.required === 'boolean')),
        ))) ||
    (plan.reviewer !== undefined && typeof plan.reviewer !== 'string') ||
    (plan.constraints !== undefined && typeof plan.constraints !== 'string') ||
    typeof plan.summary !== 'string' ||
    !Array.isArray(plan.questions) ||
    plan.questions.length > 3 ||
    !plan.questions.every(
      (q) =>
        q &&
        typeof q.question === 'string' &&
        (q.detail === undefined || typeof q.detail === 'string') &&
        Array.isArray(q.options) &&
        q.options.length &&
        q.options.every((o) => typeof o === 'string' && o.trim()),
    ) ||
    !Array.isArray(plan.steps)
  )
    return;
  const steps: Step[] = [];
  for (const [index, step] of plan.steps.entries()) {
    if (
      !step ||
      typeof step.title !== 'string' ||
      typeof step.instruction !== 'string' ||
      typeof step.executor !== 'string'
    )
      return;
    const { after: dependency = 0 } = step;
    const after = Array.isArray(dependency) ? dependency : dependency === 0 ? [] : [dependency];
    if (!after.every((n) => Number.isInteger(n) && n > 0 && n <= index)) return;
    // Only an explicit local selection may pin a private model to a proposed task.
    steps.push({
      title: step.title,
      instruction: step.instruction,
      executor: step.executor,
      after: [...new Set(after)],
    });
  }
  return { ...plan, steps };
}

function PlanFields({ manual, ...props }: ComponentProps<'fieldset'> & { manual: boolean }) {
  const fields = <fieldset className={styles.planBody} {...props} />;
  return manual ? <div className={styles.planScroll}>{fields}</div> : fields;
}

export function WorkPlanLoading() {
  return (
    <section
      data-work-plan=""
      data-inline="true"
      className={styles.plan}
      aria-label={t('beingsWorkPlan')}
    >
      <header className={styles.loadingHead}>
        <strong>
          <Icon
            name="chat-spark"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          {t('executionPlan')}
        </strong>
        <span role="status">{t('organizingGoalsAndDeliverables')}</span>
      </header>
      <div className={styles.skeleton} aria-hidden="true">
        <div className={styles.skeletonSummary}>
          <span />
          <span />
        </div>
        <div className={styles.skeletonSteps}>
          <span />
          <span />
          <span />
        </div>
      </div>
    </section>
  );
}

export function WorkPlan({
  plan,
  confirmed,
  prepare,
  send,
  manual = false,
  projectField,
  available,
  subagentModels,
  scope,
  readOnlyMessage,
}: {
  plan: Plan;
  confirmed?: SubmittedWorkSplit;
  scope?: () => string;
  prepare?: (message: string) => void | Promise<void>;
  send?: (message: string) => Promise<void>;
  manual?: boolean;
  projectField?: ReactNode;
  available?: string[];
  subagentModels?: import('../../../shared/work/types').WorkModelGroup[];
  readOnlyMessage?: string;
}) {
  const writable = !!(prepare || send);
  const [fullSummary, setFullSummary] = useState(false);
  const detailId = useId();
  const [editingOverview, setEditingOverview] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [title, setTitle] = useState(plan.title);
  const [summary, setSummary] = useState(plan.summary);
  const [steps, setSteps] = useState(() => plan.steps.map((step) => ({ ...step, included: true })));
  const [criteria, setCriteria] = useState<Criterion[]>(() =>
    (plan.criteria || []).map((c) => (typeof c === 'string' ? { title: c } : c)),
  );
  const [editor, setEditor] = useState<RowEditor>();
  const [canvas, setCanvas] = useState(false);
  const [answers, setAnswers] = useState(() =>
    plan.questions.map(() => ({ value: '', custom: false })),
  );
  const [scopeOpen, setScopeOpen] = useState(true);
  const [stepsOpen, setStepsOpen] = useState(manual || !plan.questions.length || !writable);
  const stepsToggle = useRef<HTMLButtonElement>(null);
  const [reviewer, setReviewer] = useState(plan.reviewer || '');
  const [note, setNote] = useState(plan.constraints || '');
  const [start, setStart] = useState(false);
  const [receipt, setReceipt] = useState<'sent' | 'draft'>();
  const [pending, setPending] = useState<'draft' | 'create' | 'start'>();
  const busy = !!pending;
  const [error, setError] = useState('');
  useEffect(() => {
    setReceipt(undefined);
  }, [title, summary, steps, criteria, answers, note, start, reviewer]);
  const chatGoal = !manual && plan.kind === 'goal';
  const brief = chatGoal && !editingOverview;
  const standalone = plan.kind === 'task' && !manual && !steps.length && editor?.kind !== 'step';
  const included = steps.filter((s) => s.included);
  const independent = included.filter((step) => !step.after.length).length;
  const missing = included.find((s) => s.after.some((n) => !steps[n - 1].included));
  const modelIssue = included.map((step) => planModelIssue(step, subagentModels)).find(Boolean);
  const missingNumbers = missing?.after.filter((n) => !steps[n - 1].included).join(listSeparator);
  const valid =
    !!title.trim() &&
    (!steps.length || included.length > 0 || plan.kind === 'goal') &&
    !missing &&
    !modelIssue &&
    included.every((s) => s.title.trim() && s.instruction.trim());
  const incompleteGoal =
    !manual && plan.kind === 'goal' && (!summary.trim() || !criteria.some((c) => c.title.trim()));
  const submitted = !manual && (confirmed || receipt === 'sent');
  const canStart = !manual && !!send && !incompleteGoal;
  const submitDisabled = !!editor || !valid || busy || !writable;
  const answered = answers.filter((answer) => answer.value.trim()).length;
  const names = {
    ...executors(),
    ...Object.fromEntries(
      [...steps.map((s) => s.executor), ...(available || [])]
        .filter((id) => id && !executors()[id])
        .map((id) => [id, id]),
    ),
  };
  const submit = async (action: 'draft' | 'create' | 'start') => {
    const direct = action !== 'draft' && !!send;
    const startNow = action === 'start' || start;
    const accept = direct ? send : prepare;
    if (!accept || !valid || busy) return;
    const message = workPlanMessage({
      plan,
      answers,
      steps,
      criteria,
      title,
      summary,
      reviewer,
      note,
      reference: scope?.(),
      manual,
      standalone,
      startNow,
      incompleteGoal,
    });
    setPending(action);
    setError('');
    try {
      await accept(message);
      if (direct) setReopening(false);
      setScopeOpen(false);
      setReceipt(direct ? 'sent' : 'draft');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(undefined);
    }
  };
  const editStep = (i: number) =>
    setEditor({
      kind: 'step',
      index: i,
      value: steps[i] || { title: '', instruction: '', after: [], executor: '' },
    });
  const editCriterion = (i: number) =>
    setEditor({ kind: 'criterion', index: i, value: criteria[i] || { title: '' } });
  const rowForm = editor && (
    <PlanRowEditor
      editor={editor}
      setEditor={setEditor}
      steps={steps}
      setSteps={setSteps}
      criteria={criteria}
      setCriteria={setCriteria}
      names={names}
      available={available}
      subagentModels={subagentModels}
      manual={manual}
    />
  );
  if (submitted && !reopening && !busy)
    return (
      <section
        data-work-proposal=""
        className={styles.proposalReceipt}
        aria-label={t('submittedPlan')}
      >
        <Icon
          name="chat-check"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        />
        <div>
          <small role="status">
            {error
              ? t('submissionUnconfirmed')
              : receipt === 'sent'
                ? t('sentToBeing')
                : t('confirmedPlan')}
          </small>
          <h3>{confirmed?.title || title}</h3>
        </div>
        {writable && (
          <button
            type="button"
            onClick={() => {
              setReopening(true);
              setEditingOverview(true);
            }}
          >
            {t('editOriginalDraft')}
          </button>
        )}
      </section>
    );
  return (
    <section
      data-work-plan=""
      data-inline={!manual}
      className={styles.plan}
      aria-label={t('beingsWorkPlan')}
    >
      {(chatGoal || reopening) && (
        <header className={styles.goalPlanHeader}>
          <div>
            <span className={styles.goalPlanMeta}>
              <Icon
                name={chatGoal ? 'rail-goal' : 'rail-work'}
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              {t('goalDraft')}
              {reopening && t('submitted')}
              {brief && included.length > 0 && t('taskCount', { length: included.length })}
              {brief && independent > 1 && t('parallelTasks', { independent })}
            </span>
            <h3>{title.trim() || t('untitledGoal')}</h3>
          </div>
          {reopening ? (
            <button type="button" disabled={busy} onClick={() => setReopening(false)}>
              <Icon
                name="back-20"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              {t('backToSubmission')}
            </button>
          ) : (
            <button
              type="button"
              aria-expanded={!brief}
              aria-controls={detailId}
              onClick={() => setEditingOverview(brief)}
            >
              <Icon
                name={brief ? 'chat-edit' : 'back-20'}
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              {!brief ? t('backToSummary') : writable ? t('editGoal') : t('viewDetails')}
            </button>
          )}
        </header>
      )}
      {!writable && readOnlyMessage && <small>{readOnlyMessage}</small>}
      {brief && (
        <div className={styles.goalBrief}>
          {summary.trim() && <p className={styles.goalSummary}>{summary}</p>}
          {included.length > 0 && (
            <ol aria-label={t('initialTaskPreview')}>
              {included.slice(0, 3).map((step) => {
                const number = steps.indexOf(step) + 1;
                return (
                  <li key={number} value={number}>
                    <span aria-hidden="true">{number}</span>
                    <span className={styles.stepTitle}>{step.title}</span>
                    <small>
                      {[
                        names[step.executor],
                        step.modelSelection?.model,
                        step.after.length > 0 && dependencyLabel(step.after),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </li>
                );
              })}
            </ol>
          )}
          {(included.length > 3 || criteria.length > 0 || plan.questions.length > 0) && (
            <small>
              {[
                included.length > 3 && t('moreTasks', { value: included.length - 3 }),
                criteria.length > 0 && t('criteriaCount', { length: criteria.length }),
                plan.questions.length > 0 &&
                  t('scopeProgress', { answered, length: plan.questions.length }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          )}
          {!title.trim() && <p role="status">{t('enterAGoalNameInDetails')}</p>}
          {missing ? (
            <p role="status">
              {t('missingPrerequisiteDetails', { title: missing.title, numbers: missingNumbers })}
            </p>
          ) : (
            steps.length > 0 &&
            !included.length && <p role="status">{t('noInitialTasksSelectedBeingWill')}</p>
          )}
          {editor && <p role="status">{t('finishDetailEdits')}</p>}
        </div>
      )}
      <PlanFields
        manual={manual}
        id={chatGoal ? detailId : undefined}
        hidden={brief}
        disabled={busy || !writable}
      >
        {!manual && !chatGoal && (
          <header className={styles.overviewHead}>
            <div className={styles.overviewTitle}>
              <span className={styles.goalPlanMeta}>
                <Icon
                  name="rail-work"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                {t('taskDraft')}
              </span>
              <h3>{title.trim() || t('untitledTask')}</h3>
            </div>
            <button
              type="button"
              disabled={!!editor || busy || !writable}
              aria-expanded={editingOverview}
              onClick={() => setEditingOverview(!editingOverview)}
            >
              {editingOverview ? t('doneEditing') : t('editTask')}
            </button>
          </header>
        )}
        {!manual && !chatGoal && !editingOverview && summary && (
          <div className={styles.overviewSummary}>
            <p data-folded={!fullSummary && summary.length > 140}>{summary}</p>
            {summary.length > 140 && (
              <button
                type="button"
                aria-expanded={fullSummary}
                onClick={() => setFullSummary(!fullSummary)}
              >
                {fullSummary ? t('collapseExpectedResult') : t('expandExpectedResult')}
              </button>
            )}
          </div>
        )}
        {(manual || editingOverview) && (
          <>
            <div className={styles.planIdentity}>
              <label>
                {plan.kind === 'goal' ? t('goalName') : t('taskName')}
                <input
                  autoFocus={reopening}
                  aria-label={chatGoal ? undefined : t('planTitle')}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              {projectField}
            </div>
            <label>
              {t('expectedResult')}
              <textarea
                aria-label={t('expectedResult')}
                rows={manual ? 2 : 3}
                value={summary}
                placeholder={t('whatShouldBeDelivered')}
                onChange={(e) => setSummary(e.target.value)}
              />
            </label>
          </>
        )}
        <PlanQuestions
          questions={plan.questions}
          answers={answers}
          setAnswers={setAnswers}
          answered={answered}
          scopeOpen={scopeOpen}
          setScopeOpen={setScopeOpen}
          onFinish={() => {
            setStepsOpen(true);
            stepsToggle.current?.focus({ preventScroll: true });
          }}
        />
        {standalone && (
          <button
            type="button"
            disabled={!!editor}
            onClick={() => {
              setStepsOpen(true);
              editStep(0);
            }}
          >
            {t('addInitialTask')}
          </button>
        )}
        {!standalone && (
          <section aria-label={t('initialTasks')}>
            <header className={styles.stepsHead}>
              {manual ? (
                <h3>{t('initialTasks')}</h3>
              ) : (
                <button
                  ref={stepsToggle}
                  type="button"
                  className={styles.disclosure}
                  aria-expanded={stepsOpen}
                  disabled={editor?.kind === 'step'}
                  onClick={() => setStepsOpen(!stepsOpen)}
                >
                  <strong>{t('initialTasks')}</strong>
                  {included.length > 0 && <small>{t('items', { count: included.length })}</small>}
                  <Icon
                    name="chat-chevron-right"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  />
                </button>
              )}
              {stepsOpen && (
                <>
                  {!!steps.length && (
                    <button
                      type="button"
                      disabled={!!editor}
                      aria-pressed={canvas}
                      onClick={() => setCanvas(!canvas)}
                    >
                      {canvas ? t('taskList') : t('dependencies')}
                    </button>
                  )}
                  <button type="button" disabled={!!editor} onClick={() => editStep(steps.length)}>
                    {t('addTask')}
                  </button>
                </>
              )}
            </header>
            {!stepsOpen && included.length > 0 && (
              <p className={styles.stepPreview}>
                {included.map((s) => s.title).join(listSeparator)}
              </p>
            )}
            {stepsOpen && (
              <>
                <PlanSteps
                  steps={steps}
                  setSteps={setSteps}
                  names={names}
                  manual={manual}
                  editor={editor}
                  editStep={editStep}
                  canvas={canvas}
                  rowForm={rowForm}
                />
                {steps.length > 0 && !included.length && (
                  <p role="status">
                    {plan.kind === 'goal'
                      ? t('noInitialTasksSelectedBeingWill')
                      : t('taskRequired')}
                  </p>
                )}
                {missing && (
                  <p role="status">
                    {t('missingPrerequisite', { title: missing.title, numbers: missingNumbers })}
                  </p>
                )}
              </>
            )}
          </section>
        )}
        {(criteria.length > 0 || !standalone) && (
          <details open={manual || undefined}>
            <summary
              onClick={(e) => {
                if (editor?.kind === 'criterion') e.preventDefault();
              }}
            >
              {t('acceptanceCriteria')}
              {(manual || criteria.length > 0) && (
                <small>{t('items', { count: criteria.length })}</small>
              )}
              <Icon name="chat-chevron-right" width="14" height="14" />
            </summary>
            {criteria.length > 0 && (
              <ol className={styles.planRows}>
                {criteria.map((c, i) => (
                  <li key={i}>
                    <small>C{i + 1}</small>
                    <button type="button" disabled={!!editor} onClick={() => editCriterion(i)}>
                      <span>{c.title}</span>
                      <small>{c.required === false ? t('optional') : t('required')}</small>
                      <Icon
                        name="chat-edit"
                        width="14"
                        height="14"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                      />
                    </button>
                    {!manual && editor?.kind === 'criterion' && editor.index === i && rowForm}
                  </li>
                ))}
              </ol>
            )}
            {!manual && editor?.kind === 'criterion' && editor.index === criteria.length ? (
              rowForm
            ) : (
              <button
                type="button"
                disabled={!!editor}
                onClick={() => editCriterion(criteria.length)}
              >
                {t('addAcceptanceCriterion')}
              </button>
            )}
          </details>
        )}
        <label className={styles.reviewSetting}>
          {t('reviewAfterDelivery')}
          <select
            aria-label={t('reviewAfterDelivery')}
            value={reviewer}
            onChange={(e) => setReviewer(e.target.value)}
          >
            <option value="">{t('useProjectSettings')}</option>
            <option value="human">{t('manualReview')}</option>
            <option value="being">{t('automaticAcceptanceByBeing')}</option>
            {Object.entries(names)
              .filter(([id]) => id && (!available || available.includes(id) || id === reviewer))
              .map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        <details open={manual && plan.constraints?.trim() ? true : undefined}>
          <summary>
            {standalone ? t('additionalRequirements') : t('constraintsAndNotes')}
            <Icon name="chat-chevron-right" width="14" height="14" />
          </summary>
          <textarea
            rows={2}
            aria-label={t('constraintsAndNotes')}
            placeholder={t('forExampleTimingBudgetOrInstructions')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </details>
      </PlanFields>
      {writable && !editor && modelIssue && (
        <p className={styles.modelIssue} role="status">
          {modelIssue}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {receipt === 'draft' && <small role="status">{t('addedToConversationDraft')}</small>}
      <footer>
        {(manual || !send) && !brief && !incompleteGoal && (
          <label className={styles.check}>
            <input
              type="checkbox"
              disabled={busy || !writable}
              checked={start}
              onChange={(e) => setStart(e.target.checked)}
            />
            {t('startAfterCreation')}
          </label>
        )}
        {!manual && steps.length > 0 && (
          <small>
            {included.length} / {steps.length} {t('selected')}
          </small>
        )}
        {send && prepare && (
          <button
            type="button"
            disabled={submitDisabled || receipt === 'draft'}
            onClick={() => void submit('draft')}
          >
            {pending === 'draft' ? t('writing') : t('addToDraft')}
          </button>
        )}
        <button type="button" disabled={submitDisabled} onClick={() => void submit('create')}>
          {pending === 'create'
            ? t('submitting')
            : incompleteGoal
              ? t('askBeingToCompleteThePlan')
              : send
                ? start
                  ? t('createAndStart')
                  : plan.kind === 'goal'
                    ? t('createGoal')
                    : t('createTask')
                : manual
                  ? t('addToConversationDraft')
                  : t('prepareToCreate')}
        </button>
        {canStart && (
          <button type="button" disabled={submitDisabled} onClick={() => void submit('start')}>
            {pending === 'start' ? t('submitting') : t('createAndStart')}
          </button>
        )}
      </footer>
      {manual && editor && (
        <Dialog
          open
          onClose={() => setEditor(undefined)}
          className={styles.rowDialog}
          aria-label={editor.kind === 'step' ? t('editInitialTask') : t('editAcceptanceCriteria')}
        >
          {rowForm}
        </Dialog>
      )}
    </section>
  );
}
