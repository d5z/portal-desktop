import { useState } from 'react';
import { t } from '../../locales/work';
import { t as preset } from '../../locales/work-templates';
import type { PlanStep } from '../../../shared/work/plan';
import { WorkButton } from '../components/controls';
import styles from './editor.module.scss';

interface TemplateStep extends Pick<
  PlanStep,
  'title' | 'role' | 'description' | 'specification' | 'acceptanceCriteria' | 'executor'
> {
  parent?: number;
}

interface Template {
  name: string;
  steps: TemplateStep[];
  edges: [number, number][];
}

export function builtInTemplates(): Template[] {
  const step = (title: string, role: string, specification: string, criterion: string) => ({
    title,
    role,
    specification,
    acceptanceCriteria: [criterion],
    description: '',
    executor: '',
  });
  return [
    {
      name: preset('research'),
      steps: [
        step(preset('needs'), preset('researcher'), preset('needsOutput'), preset('needsCheck')),
        step(preset('options'), preset('analyst'), preset('optionsOutput'), preset('optionsCheck')),
        step(
          preset('findings'),
          preset('editor'),
          preset('findingsOutput'),
          preset('findingsCheck'),
        ),
      ],
      edges: [
        [0, 2],
        [1, 2],
      ],
    },
    {
      name: preset('development'),
      steps: [
        step(
          preset('implement'),
          preset('developer'),
          preset('implementOutput'),
          preset('implementCheck'),
        ),
        step(preset('review'), preset('reviewer'), preset('reviewOutput'), preset('reviewCheck')),
        step(preset('deliver'), preset('owner'), preset('deliverOutput'), preset('deliverCheck')),
      ],
      // Delivery needs the implementation files as well as the review.
      edges: [
        [0, 1],
        [0, 2],
        [1, 2],
      ],
    },
  ];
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
}: TemplateStep) {
  return { title, role, description, specification, acceptanceCriteria, executor };
}

export function planTemplate(name: string, steps: PlanStep[], edges: [string, string][]): Template {
  const indices = new Map(steps.map((step, index) => [step.id, index]));
  const links: [number, number][] = [];
  for (const [from, to] of edges) {
    const source = indices.get(from);
    const target = indices.get(to);
    if (source !== undefined && target !== undefined) links.push([source, target]);
  }
  return {
    name,
    steps: steps.map((step) => ({
      ...templateFields(step),
      parent: indices.get(step.parentId || ''),
    })),
    edges: links,
  };
}

// Never carry task identities, permissions, launch rules or review decisions into another plan.
export function instantiate(template: Template): PlanStep[] {
  const ids = template.steps.map(() => 'work_' + crypto.randomUUID());
  const dependencies = ids.map((): string[] => []);
  const valid = (index: number) => Number.isInteger(index) && index >= 0 && index < ids.length;
  for (const [from, to] of template.edges) {
    if (!valid(from) || !valid(to) || from === to) throw Error(t('templateError'));
    dependencies[to].push(ids[from]);
  }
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
    const ancestors = new Set([index]);
    for (let parent = row.parent; parent !== undefined; parent = template.steps[parent].parent) {
      if (!valid(parent) || ancestors.has(parent)) throw Error(t('templateError'));
      ancestors.add(parent);
    }
    return {
      ...fields,
      id: ids[index],
      ...(row.parent !== undefined && { parentId: ids[row.parent] }),
      wakeup: null,
      handoff: null,
      dependsOn: dependencies[index],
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
  function apply(template: Template) {
    try {
      append(instantiate(template));
      setTemplates(undefined);
      setError('');
    } catch {
      setError(t('templateError'));
    }
  }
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
          <div className={styles.tools}>
            {builtInTemplates().map((template) => (
              <WorkButton
                key={template.name}
                compact
                variant="secondary"
                icon="add"
                onClick={() => apply(template)}
              >
                {template.name}
              </WorkButton>
            ))}
          </div>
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
              onClick={() => update([...templates, planTemplate(name.trim(), steps, edges)])}
            >
              {t('saveTemplate')}
            </WorkButton>
          </div>
          {templates.map((template) => (
            <div key={template.name}>
              <span>{template.name}</span>
              <WorkButton compact onClick={() => apply(template)}>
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
