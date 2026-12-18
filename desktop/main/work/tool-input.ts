import { isDeepStrictEqual } from 'node:util';
import { Ajv, type ErrorObject, type SchemaObject } from 'ajv';
import { AgentError } from '../agent-bridge/protocol';
import { t } from '../locales/work';
import { toolInputs } from './tool-schemas';

// Only compile local, static schemas. Keep defaults, coercion and removal of fields disabled.
const validator = new Ajv({ ownProperties: true, strictTypes: false, verbose: true });
validator.addKeyword({
  keyword: 'maxUtf8Bytes',
  type: 'string',
  schemaType: 'number',
  validate: (limit: number, value: string) => Buffer.byteLength(value) <= limit,
});
validator.addFormat(
  'work-date',
  (date: string) =>
    date === '' ||
    (/^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date),
);

export function toolFields(command: string) {
  const { properties, required } = toolInputs[command];
  return Object.entries(properties)
    .map(([key, field]) => {
      const values =
        field.enum?.join(' | ') ??
        (field.maximum ? 'integer, ' + field.minimum + '–' + field.maximum : '');
      return key + (required.includes(key) ? '' : '?') + (values ? ' (' + values + ')' : '');
    })
    .join(', ');
}

const relationNames = {
  project_id: 'projectId',
  parent_id: 'parentId',
  goal_ids: 'goalIds',
} as const;

function violationMessage(error: ErrorObject, field: string, operation: string, fields: string[]) {
  const { keyword, parentSchema } = error;
  if (field === 'input' && keyword === 'type') {
    const [group, action] = operation.split('.');
    return t('invalidToolInput', { group, action });
  }
  if (operation === 'run.start' && field === 'modelSelection')
    return toolInputs.create.properties.modelSelection.description;
  if (field.startsWith('modelSelection')) return t('invalidExecutorModel') + ' ' + error.message;
  if (operation === 'project.rename' && field === 'name') return t('provideANewProjectName');
  if (operation === 'goal.create' && field === 'title' && keyword !== 'maxLength')
    return t('goalTitleRequired');
  if (field === 'deleteTasks' || field === 'deleteProjects') return t('invalidCascadeOption');
  switch (keyword) {
    case 'additionalProperties':
      return t('workInputField', { operation, field, fields: fields.join(', ') });
    case 'not':
      return t('workInputExclusive', { fields: parentSchema!.not.required.join(', ') });
    case 'maxUtf8Bytes':
      return t('workInputBytes', { field, limit: parentSchema!.maxUtf8Bytes });
    default:
      return field + ' ' + error.message;
  }
}

export function toolArguments(command: string, operation: string, input: unknown) {
  const spec = toolInputs[command];
  const invalid = (
    field: string,
    expected: SchemaObject | undefined,
    message: string,
    allowed?: string[],
  ): never => {
    throw new AgentError(
      JSON.stringify({
        error: 'invalid_parameter',
        field,
        message,
        allowed: expected?.enum ?? allowed ?? Object.keys(spec.properties),
        expected,
        suggested_call:
          field === 'scope' && (command === 'read-items' || command === 'read-attention')
            ? { operation, input: { scope: 'scene' } }
            : { operation: operation + '.help' },
      }),
      400,
    );
  };
  if (
    (command === 'create' || command === 'update') &&
    input &&
    typeof input === 'object' &&
    !Array.isArray(input)
  ) {
    const values = { ...input } as Record<string, unknown>;
    input = values;
    for (const [alias, key] of Object.entries(relationNames)) {
      if (!Object.hasOwn(values, alias)) continue;
      if (Object.hasOwn(values, key) && !isDeepStrictEqual(values[key], values[alias]))
        invalid(alias, spec.properties[key], t('workInputConflict', { alias, key }));
      values[key] = values[alias];
      delete values[alias];
    }
  }
  if (!validator.validate<Record<string, unknown>>(spec, input)) {
    const error = validator.errors![0];
    const { keyword, params } = error;
    if (command === 'automate' && error.schemaPath.startsWith('#/anyOf/'))
      return invalid('input', { anyOf: spec.anyOf }, t('automationRequired'), [
        'dependsOn',
        'wakeup',
        'handoff',
      ]);
    const path = error.instancePath.split('/').slice(1);
    const key =
      keyword === 'dependencies'
        ? params.property
        : (params.missingProperty ??
          params.additionalProperty ??
          (keyword === 'not' ? error.parentSchema!.not.required.at(-1) : undefined));
    if (key !== undefined) path.push(key);
    const field =
      path
        .map((part, i) => (/^\d+$/.test(part) ? '[' + part + ']' : (i ? '.' : '') + part))
        .join('') || 'input';
    let expected: SchemaObject | undefined = spec;
    for (const part of path) {
      expected =
        expected?.items ??
        (expected?.properties && Object.hasOwn(expected.properties, part)
          ? expected.properties[part]
          : undefined);
    }
    const fields = Object.keys(error.parentSchema?.properties ?? spec.properties);
    if (keyword === 'additionalProperties')
      expected = { type: 'object', additionalProperties: false };
    return invalid(field, expected, violationMessage(error, field, operation, fields), fields);
  }
  return input;
}
