import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localeTag } from '../../../shared/i18n';
import { useState } from 'react';
import type { WorkItem, WorkPlanFields, WorkPlanVersion } from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import type { WorkModel } from '../models/work';
import type { TaskRequirementsDraft } from '../models/items';
import { hasWorkRequirements, workRequirementReading } from '../models/requirements';
import { WorkCriteriaList } from '../components/description';
import { WorkButton, WorkIconButton } from '../components/controls';
import documentStyles from '../components/item-details.module.scss';
import styles from './task-requirements.module.scss';

export function WorkTaskRequirements({
  item,
  work,
  input,
  onPlace,
  criteriaShown,
}: {
  item: WorkItem;
  work: WorkModel;
  input?: { version?: number };
  criteriaShown?: boolean;
  onPlace: (target: PlaceTarget) => void;
}) {
  const draft = work.items.taskRequirementsDrafts.get(item.id);
  const history = item.planHistory || [];
  const version = history.at(-1)?.version || 1;
  const hasRequirements = hasWorkRequirements(item);
  if (!hasRequirements && !draft) return null;
  const reading = (
    <RequirementReading plan={item} description={item.description} onPlace={onPlace} />
  );
  const edit = !draft && (
    <button
      className={styles.textButton}
      type="button"
      onClick={() => work.items.editTaskRequirements(item)}
    >
      <WorkIcon name="edit" width="14" height="14" />
      {t('editRequirements')}
    </button>
  );
  if (criteriaShown && !draft && !input)
    return (
      <section
        className={styles.section}
        aria-label={t('taskRequirements')}
        data-task-content="requirements"
      >
        <details
          className={documentStyles.sectionToggle}
          {...work.disclosure('current-requirements')}
        >
          <summary data-current-requirements>
            {t('currentRequirementsVersion', { version })}
            <WorkIcon name="chevron-right" width="14" height="14" />
          </summary>
          {reading}
          {edit}
        </details>
      </section>
    );
  return (
    <section
      className={styles.section}
      aria-label={t('taskRequirements')}
      data-task-content="requirements"
    >
      <header className={styles.heading}>
        <h3 data-current-requirements tabIndex={-1}>
          {draft
            ? hasRequirements
              ? t('editRequirements')
              : t('addRequirements')
            : t('currentRequirements')}
          {hasRequirements && <small>v{version}</small>}
        </h3>
        {edit}
      </header>
      {input && (
        <p className={styles.context}>
          {input.version
            ? t('runInputVVersion', { version: input.version })
            : t('runInputVersionNotRecorded')}
          {draft && t('savedInputHint')}
        </p>
      )}
      {draft ? <RequirementEditor item={item} work={work} draft={draft} /> : reading}
    </section>
  );
}

export function WorkTaskRequirementHistory({
  item,
  onPlace,
}: {
  item: WorkItem;
  onPlace: (target: PlaceTarget) => void;
}) {
  const history = item.planHistory || [];
  return history.length > 1 ? (
    <RequirementHistory key={item.id} item={item} history={history} onPlace={onPlace} />
  ) : null;
}

export function RequirementReading({
  plan,
  description,
  onPlace,
}: {
  plan: WorkPlanFields;
  description: string;
  onPlace: (target: PlaceTarget) => void;
}) {
  const { goal, requirements, excerpt } = workRequirementReading(plan, description);
  const hasNarrative = goal || requirements || excerpt;
  return (
    <div className={styles.reading}>
      {plan.role && (
        <section>
          <h4>{t('stepRole')}</h4>
          {plan.role}
        </section>
      )}
      {goal && (
        <section aria-label={t('expectedResult')}>
          <h4>{t('expectedResult')}</h4>
          <ChatMessageMarkdown
            content={goal}
            className={documentStyles.documentText}
            onPlace={onPlace}
          />
        </section>
      )}
      {requirements && (
        <div>
          {goal && <h4>{t('requirements')}</h4>}
          <ChatMessageMarkdown
            content={requirements}
            className={documentStyles.documentText}
            onPlace={onPlace}
          />
        </div>
      )}
      {excerpt &&
        (goal || requirements ? (
          <details className={styles.excerpt}>
            <summary>{t('confirmedPlanExcerpt')}</summary>
            <ChatMessageMarkdown
              content={excerpt}
              className={documentStyles.documentText}
              onPlace={onPlace}
            />
          </details>
        ) : (
          <section aria-label={t('confirmedPlanExcerpt')}>
            <h4>{t('confirmedPlanExcerpt')}</h4>
            <ChatMessageMarkdown
              content={excerpt}
              className={documentStyles.documentText}
              onPlace={onPlace}
            />
          </section>
        ))}
      {plan.confirmedExcerpt && !excerpt && (
        <p className={styles.context}>
          {t('excerptLinkPrefix')}
          {hasNarrative ? t('above') : commonText('taskDescription')}
        </p>
      )}
      {!hasNarrative && !plan.confirmedExcerpt && (plan.goal || plan.specification) && (
        <p className={styles.context}>{t('requirementsInDescription')}</p>
      )}
      {!!plan.acceptanceCriteria?.length && (
        <section aria-label={t('acceptanceCriteria')}>
          <h4>{t('acceptanceCriteria')}</h4>
          <WorkCriteriaList label={t('acceptanceCriteria')} values={plan.acceptanceCriteria} />
        </section>
      )}
    </div>
  );
}

function RequirementEditor({
  item,
  work,
  draft,
}: {
  item: WorkItem;
  work: WorkModel;
  draft: TaskRequirementsDraft;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const next = {
    goal: draft.goal.trim(),
    specification: draft.specification.trim(),
    acceptanceCriteria: draft.acceptanceCriteria
      .map((criterion) => criterion.trim())
      .filter(Boolean),
  };
  const changes = Object.fromEntries(
    Object.entries(next).filter(
      ([field, value]) =>
        JSON.stringify(value) !==
        JSON.stringify(
          item[field as keyof typeof next] ?? (field === 'acceptanceCriteria' ? [] : ''),
        ),
    ),
  );
  function update(fields: Partial<typeof draft>) {
    work.items.taskRequirementsDrafts.set(item.id, { ...draft, ...fields });
    work.changed();
  }
  function close() {
    work.items.taskRequirementsDrafts.delete(item.id);
    work.changed();
  }
  async function save() {
    if (saving || !Object.keys(changes).length) return;
    const endpoint = work.endpoint;
    setSaving(true);
    setError('');
    try {
      await work.workRequest('items/' + item.id, 'PATCH', {
        ...changes,
        expectedVersion: draft.version,
      });
      if (work.endpoint === endpoint) await work.refresh({ changed: true });
      if (work.endpoint === endpoint) close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      className={styles.editor}
      aria-label={t('editTaskRequirements')}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label>
        {t('requirements')}
        <textarea
          aria-label={t('requirements')}
          autoFocus
          rows={4}
          value={draft.specification}
          readOnly={saving}
          onChange={(event) => update({ specification: event.target.value })}
        />
      </label>
      <label>
        {t('expectedResult')}
        <textarea
          aria-label={t('expectedResult')}
          rows={2}
          value={draft.goal}
          readOnly={saving}
          onChange={(event) => update({ goal: event.target.value })}
        />
      </label>
      {!!draft.acceptanceCriteria.length && (
        <fieldset className={styles.conditionEditor}>
          <legend>{t('acceptanceCriteria')}</legend>
          {draft.acceptanceCriteria.map((criterion, index) => (
            <div key={index} className={styles.condition}>
              <textarea
                aria-label={t('acceptanceCriterionValue', { value: index + 1 })}
                rows={2}
                value={criterion}
                readOnly={saving}
                onChange={(event) =>
                  update({
                    acceptanceCriteria: draft.acceptanceCriteria.map((value, position) =>
                      index === position ? event.target.value : value,
                    ),
                  })
                }
              />
              <WorkIconButton
                icon="close"
                disabled={saving}
                label={t('removeCriterion', { value: index + 1 })}
                onClick={() =>
                  update({
                    acceptanceCriteria: draft.acceptanceCriteria.filter(
                      (_, position) => position !== index,
                    ),
                  })
                }
              />
            </div>
          ))}
        </fieldset>
      )}
      <button
        className={styles.textButton}
        type="button"
        disabled={saving || draft.acceptanceCriteria.length >= 20}
        onClick={() => update({ acceptanceCriteria: [...draft.acceptanceCriteria, ''] })}
      >
        <WorkIcon name="add" width="14" height="14" />
        {t('addAcceptanceCriterion')}
      </button>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <WorkButton disabled={saving} onClick={close}>
          {commonText('cancel')}
        </WorkButton>
        <WorkButton
          variant="primary"
          type="submit"
          disabled={saving || !Object.keys(changes).length}
        >
          {saving ? commonText('saving') : t('saveRequirements')}
        </WorkButton>
      </div>
    </form>
  );
}

function RequirementHistory({
  item,
  history,
  onPlace,
}: {
  item: WorkItem;
  history: readonly WorkPlanVersion[];
  onPlace: (target: PlaceTarget) => void;
}) {
  const [selected, setSelected] = useState<number>();
  const current = history.at(-1)!;
  return (
    <section className={styles.history} aria-label={t('requirementHistory')}>
      <h4>{t('requirementHistory')}</h4>
      <ol>
        {history
          .slice()
          .reverse()
          .map((version) => (
            <li key={version.version}>
              {version === current ? (
                <div
                  className={styles.version}
                  data-requirement-version={version.version}
                  tabIndex={-1}
                >
                  <VersionMeta version={version} />
                  <small aria-current="true">{t('current')}</small>
                </div>
              ) : (
                <button
                  className={styles.version}
                  data-requirement-version={version.version}
                  type="button"
                  aria-expanded={selected === version.version}
                  onClick={() =>
                    setSelected(selected === version.version ? undefined : version.version)
                  }
                >
                  <VersionMeta version={version} />
                  <WorkIcon
                    name={selected === version.version ? 'chevron-down' : 'chevron-right'}
                    width="12"
                    height="12"
                  />
                </button>
              )}
              {selected === version.version && version !== current && (
                <section
                  className={styles.snapshot}
                  aria-label={t('previousVersionVVersion', { version: version.version })}
                >
                  <h4>{version.title}</h4>
                  {version.description && (
                    <ChatMessageMarkdown
                      content={version.description}
                      className={documentStyles.documentText}
                      onPlace={onPlace}
                    />
                  )}
                  <RequirementReading
                    plan={version}
                    description={version.description}
                    onPlace={onPlace}
                  />
                  <VersionComparison
                    version={version}
                    current={item}
                    currentVersion={current.version}
                  />
                </section>
              )}
            </li>
          ))}
      </ol>
    </section>
  );
}

function VersionMeta({ version }: { version: WorkPlanVersion }) {
  const at = new Date(version.at);
  return (
    <>
      <b>v{version.version}</b>
      <span>
        {version.source === 'being'
          ? 'Being'
          : version.source === 'user'
            ? t('user')
            : t('sourceNotRecorded')}
      </span>
      <time dateTime={at.toISOString()}>
        {at.toLocaleString(localeTag, {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </time>
    </>
  );
}

function VersionComparison({
  version,
  current,
  currentVersion,
}: {
  version: WorkPlanVersion;
  current: WorkItem;
  currentVersion: number;
}) {
  const fields = [
    { label: t('title'), before: version.title, after: current.title },
    {
      label: commonText('taskDescription'),
      before: version.description,
      after: current.description,
    },
    { label: t('stepRole'), before: version.role, after: current.role },
    { label: t('expectedResult'), before: version.goal, after: current.goal },
    { label: t('requirements'), before: version.specification, after: current.specification },
    {
      label: t('confirmedPlanExcerpt'),
      before: version.confirmedExcerpt?.text,
      after: current.confirmedExcerpt?.text,
    },
    {
      label: t('acceptanceCriteria'),
      before: version.acceptanceCriteria || [],
      after: current.acceptanceCriteria || [],
    },
  ].filter(({ before, after }) => JSON.stringify(before || '') !== JSON.stringify(after || ''));
  const content = (value?: string | string[]) =>
    Array.isArray(value) && value.length ? (
      <ol>
        {value.map((condition, index) => (
          <li key={index}>{condition}</li>
        ))}
      </ol>
    ) : (
      (typeof value === 'string' && value) || t('notProvided')
    );
  return (
    <details className={styles.comparison}>
      <summary>{t('compareWithCurrentVersion')}</summary>
      {fields.length ? (
        fields.map(({ label, before, after }) => (
          <section key={label} aria-label={label}>
            <h4>{label}</h4>
            <dl>
              <div>
                <dt>{t('previousVVersion', { version: version.version })}</dt>
                <dd>{content(before)}</dd>
              </div>
              <div>
                <dt>{t('currentVCurrentversion', { currentVersion })}</dt>
                <dd>{content(after)}</dd>
              </div>
            </dl>
          </section>
        ))
      ) : (
        <p className={styles.context}>{t('identicalContent')}</p>
      )}
    </details>
  );
}
