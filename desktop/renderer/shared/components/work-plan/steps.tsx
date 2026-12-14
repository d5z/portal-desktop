import { listSeparator } from '../../../../shared/i18n';
import { t } from '../../locales/common';
import { WorkGraph } from '../work-graph';
import { Icon } from '../../icons/icon';
import styles from '../work-plan.module.scss';
import { useId, type ReactNode } from 'react';
import type { PlanStep, RowEditor } from './row-editor';

export function dependencyLabel(after: number[]) {
  return after.length
    ? t('waitingForTask', { numbers: after.join(listSeparator) })
    : t('noDependencies');
}

type StepViewProps = {
  steps: PlanStep[];
  names: Record<string, string>;
  editor?: RowEditor;
  editStep: (index: number) => void;
};

function DependencyGraph({ steps, names, editor, editStep }: StepViewProps) {
  const columns: number[][] = [],
    ranks: number[] = [],
    links: [number, number][] = [];
  steps.forEach((step, index) => {
    const rank = Math.max(0, ...step.after.map((n) => ranks[n - 1] + 1));
    ranks.push(rank);
    (columns[rank] ??= []).push(index);
    for (const n of step.after) links.push([n - 1, index]);
  });
  return (
    <div className={styles.nodes}>
      <WorkGraph
        columns={columns}
        edges={links}
        label={t('taskDependencyGraph')}
        relation="dependency"
        edgeEnabled={(from, to) => steps[from].included && steps[to].included}
        renderNode={(i) => (
          <button
            type="button"
            disabled={!!editor}
            onClick={() => editStep(i)}
            data-included={steps[i].included}
          >
            <small>{dependencyLabel(steps[i].after)}</small>
            <strong>
              {i + 1}. {steps[i].title}
            </strong>
            <span>
              {[names[steps[i].executor], steps[i].modelSelection?.model]
                .filter(Boolean)
                .join(' · ')}
              <Icon
                name="chat-edit"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
            </span>
          </button>
        )}
      />
    </div>
  );
}

export function PlanSteps({
  steps,
  setSteps,
  manual,
  names,
  editor,
  editStep,
  canvas,
  rowForm,
}: StepViewProps & {
  setSteps: (steps: PlanStep[]) => void;
  manual: boolean;
  canvas: boolean;
  rowForm: ReactNode;
}) {
  const detailId = useId();
  return (
    <>
      {!steps.length ? (
        <p>{t('dynamicTasks')}</p>
      ) : canvas ? (
        <DependencyGraph steps={steps} names={names} editor={editor} editStep={editStep} />
      ) : (
        <ol className={styles.planRows}>
          {steps.map((s, i) => {
            const needsInstruction = manual && s.included && !s.instruction.trim();
            const details = [
              !s.included && !manual && t('excluded'),
              (manual || s.executor) && names[s.executor],
              s.modelSelection?.model,
              s.after.length > 0 &&
                t('waitingFor', {
                  titles: s.after
                    .map((n) => t('quotedTitle', { title: steps[n - 1].title }))
                    .join(listSeparator),
                }),
              needsInstruction && t('addDeliveryRequirements'),
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={i}>
                <label className={styles.planSelection}>
                  <input
                    type="checkbox"
                    aria-label={t('includeTaskValueTitle', {
                      value: i + 1,
                      title: s.title,
                    })}
                    checked={s.included}
                    onChange={(e) =>
                      setSteps(
                        steps.map((v, n) => (n === i ? { ...v, included: e.target.checked } : v)),
                      )
                    }
                  />
                </label>
                <button
                  type="button"
                  aria-label={`${i + 1}. ${s.title}`}
                  aria-describedby={details ? `${detailId}-step-${i}` : undefined}
                  disabled={!!editor}
                  onClick={() => editStep(i)}
                >
                  <span>
                    <strong>{s.title}</strong>
                    {details && (
                      <small
                        id={`${detailId}-step-${i}`}
                        data-incomplete={needsInstruction || undefined}
                      >
                        {details}
                      </small>
                    )}
                  </span>
                  <Icon
                    name="chat-edit"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  />
                </button>
                {!manual && editor?.kind === 'step' && editor.index === i && rowForm}
              </li>
            );
          })}
        </ol>
      )}
      {!manual && editor?.kind === 'step' && (canvas || editor.index === steps.length) && rowForm}
    </>
  );
}
