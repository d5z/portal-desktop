import { useState } from 'react';
import { t } from '../../locales/work';
import type { PlanStep } from '../../../shared/work/plan';
import { WorkButton } from '../components/controls';
import styles from './editor.module.scss';

interface Template {
  name: string;
  steps: Pick<
    PlanStep,
    'title' | 'role' | 'description' | 'specification' | 'acceptanceCriteria' | 'executor'
  >[];
  edges: [number, number][];
}

function load(key: string): Template[] {
  const value = JSON.parse(localStorage.getItem(key) ?? '[]');
  if (
    !Array.isArray(value) ||
    !value.every(
      (template) =>
        typeof template?.name === 'string' &&
        Array.isArray(template.steps) &&
        template.steps.length &&
        Array.isArray(template.edges),
    )
  )
    throw Error(t('templateError'));
  return value;
}

function templateFields({
  title,
  role,
  description,
  specification,
  acceptanceCriteria,
  executor,
}: Template['steps'][number]) {
  return { title, role, description, specification, acceptanceCriteria, executor };
}

// Never carry task identities, permissions, launch rules or review decisions into another plan.
function instantiate(template: Template): PlanStep[] {
  const ids = template.steps.map(() => 'work_' + crypto.randomUUID());
  return template.steps.map((row, index) => {
    const fields = templateFields(row);
    const { title, role, description, specification, acceptanceCriteria, executor } = fields;
    if (
      ![title, role, description, specification, executor].every(
        (value) => typeof value === 'string',
      ) ||
      !Array.isArray(acceptanceCriteria) ||
      !acceptanceCriteria.every((value) => typeof value === 'string')
    )
      throw Error(t('templateError'));
    return {
      ...fields,
      id: ids[index],
      wakeup: null,
      handoff: null,
      dependsOn: template.edges.filter(([, to]) => to === index).map(([from]) => ids[from]),
    };
  });
}

export function PlanTemplates({
  endpoint,
  steps,
  edges,
  append,
}: {
  endpoint: string;
  steps: PlanStep[];
  edges: [string, string][];
  append: (rows: PlanStep[]) => void;
}) {
  const key = 'beings:work-templates:' + endpoint;
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [templates, setTemplates] = useState<Template[]>();
  function update(next: Template[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setTemplates(next);
      setName('');
      setError('');
    } catch {
      setError(t('templateError'));
    }
  }
  return (
    <>
      <WorkButton
        compact
        aria-expanded={!!templates}
        onClick={() => {
          try {
            setTemplates(templates ? undefined : load(key));
            setError('');
          } catch {
            setError(t('templateError'));
          }
        }}
      >
        {t('planTemplates')}
      </WorkButton>
      {templates && (
        <section className={styles.templates}>
          <p>{t('templateHint')}</p>
          <div>
            <input
              placeholder={t('templateName')}
              aria-label={t('templateName')}
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <WorkButton
              compact
              disabled={
                !name.trim() ||
                templates.some((row) => row.name === name.trim()) ||
                !steps.length ||
                steps.some((row) => !row.title.trim())
              }
              onClick={() => {
                const indices = new Map(steps.map((step, i) => [step.id, i]));
                update([
                  ...templates,
                  {
                    name: name.trim(),
                    steps: steps.map(templateFields),
                    edges: edges.map(([from, to]) => [indices.get(from)!, indices.get(to)!]),
                  },
                ]);
              }}
            >
              {t('saveTemplate')}
            </WorkButton>
          </div>
          {templates.map((template) => (
            <div key={template.name}>
              <span>{template.name}</span>
              <WorkButton
                compact
                onClick={() => {
                  try {
                    append(instantiate(template));
                    setTemplates(undefined);
                    setError('');
                  } catch {
                    setError(t('templateError'));
                  }
                }}
              >
                {t('addTemplate')}
              </WorkButton>
              <WorkButton
                compact
                onClick={() => update(templates.filter((row) => row !== template))}
              >
                {t('removeTemplate')}
              </WorkButton>
            </div>
          ))}
        </section>
      )}
      {error && <span role="alert">{error}</span>}
    </>
  );
}
