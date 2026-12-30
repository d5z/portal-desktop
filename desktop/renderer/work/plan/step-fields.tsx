import { t } from '../../locales/work';
import type { WorkModel } from '../models/work';
import { workDirectoryMode } from '../../../shared/work/domain';
import type { PlanStep } from '../../../shared/work/plan';
import type { WorkProject } from '../../../shared/work/types';
import { WorkModelPicker } from '../sessions/model-picker';
import styles from './step-fields.module.scss';

function localTime(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function StepFields({
  work,
  project,
  step,
  others,
  parentChoices,
  patch,
  link,
}: {
  work: WorkModel;
  project?: WorkProject;
  step: PlanStep;
  others: Pick<PlanStep, 'id' | 'title'>[];
  parentChoices?: Pick<PlanStep, 'id' | 'title'>[];
  patch: (fields: Partial<PlanStep>) => void;
  link: (from: string) => void;
}) {
  const { executor, wakeup, handoff } = step;
  const agents = work.executorChoices;
  const item = work.snapshot?.items?.find((row) => row.id === step.id);
  const agent = agents.find((row) => row.id === executor);
  const separateExecutor = item?.wakeup?.executor === executor && item.executor !== executor;
  const parent = step.parentId && others.find((row) => row.id === step.parentId);
  const reviewer = handoff === 'project' ? 'project' : handoff?.executor || '';
  const choices = (selected: string) => (
    <>
      {selected && !agents.some((a) => a.id === selected) && (
        <option disabled value={selected}>
          {selected} · {t('missingExecutor')}
        </option>
      )}
      {agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </>
  );
  return (
    <>
      <label>
        {t('taskTitle')}
        <input
          maxLength={200}
          value={step.title}
          onChange={(e) => patch({ title: e.target.value })}
        />
      </label>
      {parentChoices ? (
        <label>
          {t('parentTask')}
          <select
            aria-label={t('parentTask')}
            value={step.parentId ?? ''}
            onChange={(e) => patch({ parentId: e.target.value })}
          >
            {step.parentId && !parentChoices.some((row) => row.id === step.parentId) && (
              <option disabled value={step.parentId}>
                {t('planParentUnavailable')}
              </option>
            )}
            {parentChoices.map((row) => (
              <option key={row.id} value={row.id}>
                {row.title || t('newTask')}
              </option>
            ))}
          </select>
        </label>
      ) : parent ? (
        <small className={styles.parent}>
          {t('parentTaskValue', { value: parent.title || t('newTask') })}
        </small>
      ) : null}
      <label>
        {t('stepRole')}
        <input
          maxLength={200}
          value={step.role}
          placeholder={t('stepRoleHint')}
          onChange={(e) => patch({ role: e.target.value })}
        />
      </label>
      <div className={styles.execution}>
        <label>
          {t('chooseExecutor')}
          <select
            value={executor}
            onChange={(e) => {
              const executor = e.target.value;
              patch({
                executor,
                modelSelection: null,
                wakeup: wakeup && executor ? { ...wakeup, executor } : null,
              });
            }}
          >
            <option value="">
              {t('defaultExecutor')}
              {project?.rules?.executor && ' · ' + project.rules.executor}
            </option>
            {choices(executor)}
          </select>
        </label>
        {agent?.capabilities?.models && !separateExecutor && (
          <label>
            {t('model')}
            <WorkModelPicker
              key={work.endpoint + ':' + executor}
              endpoint={work.endpoint}
              executor={executor}
              value={step.modelSelection}
              onChange={(modelSelection) => patch({ modelSelection })}
            />
          </label>
        )}
      </div>
      <label>
        {t('workspace')}
        <select
          aria-label={t('workspace')}
          value={workDirectoryMode(step, project?.directory, item?.executionDirectory)}
          disabled={!project?.directory && !step.isolated}
          onChange={(e) =>
            patch({
              isolated: e.target.value === 'isolated',
              useWorkDirectory: e.target.value === 'managed',
            })
          }
        >
          {project?.directory && <option value="shared">{t('sharedProjectFolder')}</option>}
          <option value="managed">{t('taskWorkingFolder')}</option>
          <option value="isolated" disabled={!project?.directory}>
            {t('separateGitWorktree')}
          </option>
        </select>
        {step.isolated && (
          <small>
            {project?.directory ? t('worktreeDescription') : t('worktreeFolderRequired')}
          </small>
        )}
      </label>
      <details>
        <summary>{t('taskRequirements')}</summary>
        <label>
          {t('description')}
          <textarea
            rows={2}
            value={step.description}
            onChange={(e) => patch({ description: e.target.value })}
          />
        </label>
        <label>
          {t('stepDelivery')}
          <textarea
            rows={2}
            value={step.specification}
            onChange={(e) => patch({ specification: e.target.value })}
          />
        </label>
        <label>
          {t('acceptanceCriteria')}
          <textarea
            rows={2}
            placeholder={t('stepCriteriaHint')}
            value={step.acceptanceCriteria.join('\n')}
            onChange={(e) => patch({ acceptanceCriteria: e.target.value.split('\n') })}
          />
        </label>
      </details>
      {others.length > 0 && (
        <section>
          <strong>{t('prerequisites')}</strong>
          {others.map((other) => (
            <label key={other.id}>
              <input
                type="checkbox"
                checked={step.dependsOn.includes(other.id)}
                onChange={() => link(other.id)}
              />
              {other.title || t('newTask')}
            </label>
          ))}
        </section>
      )}
      <label>
        {t('stepLaunch')}
        <select
          value={wakeup?.kind || ''}
          onChange={(e) => {
            const kind = e.target.value;
            const rule = {
              enabled: true,
              instruction: wakeup?.instruction || t('stepInstruction'),
              executor: executor || project?.rules?.executor || agents[0]?.id || '',
            };
            patch({
              executor: kind ? rule.executor : executor,
              wakeup: !kind
                ? null
                : kind === 'at'
                  ? { ...rule, kind, at: Date.now() + 3600000 }
                  : {
                      ...rule,
                      kind: kind === 'dependencies' || kind === 'ready' ? kind : 'children_done',
                    },
            });
          }}
        >
          <option value="">{t('stepManual')}</option>
          <option value="ready">{t('stepReady')}</option>
          <option value="dependencies" disabled={!step.dependsOn.length}>
            {t('stepAfter')}
          </option>
          <option value="at">{t('stepTimed')}</option>
          <option value="children_done">{t('allSubtasksComplete')}</option>
        </select>
      </label>
      {wakeup && (
        <>
          {wakeup.kind === 'at' && (
            <label>
              {t('startTime')}
              <input
                type="datetime-local"
                value={wakeup.at ? localTime(wakeup.at) : ''}
                onChange={(e) =>
                  patch({ wakeup: { ...wakeup, at: Date.parse(e.target.value) || 0 } })
                }
              />
            </label>
          )}
          <label>
            {t('projectInstructions')}
            <textarea
              rows={2}
              maxLength={1000}
              value={wakeup.instruction}
              onChange={(e) => patch({ wakeup: { ...wakeup, instruction: e.target.value } })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={wakeup.enabled}
              onChange={(e) => patch({ wakeup: { ...wakeup, enabled: e.target.checked } })}
            />
            {t('automaticStart')}
          </label>
        </>
      )}
      <label>
        {t('reviewAfterDelivery')}
        <select
          value={reviewer}
          onChange={(e) => {
            const executor = e.target.value;
            patch({
              handoff:
                executor === 'project'
                  ? 'project'
                  : executor
                    ? {
                        executor,
                        instruction: t('reviewInstruction'),
                        requireHumanAcceptance: executor !== 'being',
                      }
                    : null,
            });
          }}
        >
          <option value="project">
            {t('stepInherit')} · {project?.rules?.handoff?.executor || t('manualReview')}
          </option>
          <option value="">{t('manualReview')}</option>
          {(work.snapshot?.portalWorkflowCallbacks || reviewer === 'being') && (
            <option value="being">{t('automaticAcceptanceByBeing')}</option>
          )}
          {choices(['being', 'project'].includes(reviewer) ? '' : reviewer)}
        </select>
      </label>
      {handoff && handoff !== 'project' && (
        <>
          <label>
            {t('reviewInstructions')}
            <textarea
              rows={2}
              maxLength={1000}
              value={handoff.instruction}
              onChange={(e) => patch({ handoff: { ...handoff, instruction: e.target.value } })}
            />
          </label>
          {handoff.executor !== 'being' && (
            <label>
              <input
                type="checkbox"
                checked={!!handoff.requireHumanAcceptance}
                onChange={(e) =>
                  patch({ handoff: { ...handoff, requireHumanAcceptance: e.target.checked } })
                }
              />
              {t('illAcceptAfterReview')}
            </label>
          )}
        </>
      )}
    </>
  );
}
