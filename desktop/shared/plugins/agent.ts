import { t } from '../locales/plugins';
import type { PluginAgentContract, PluginAgentData, PluginAgentField } from '../../../plugins/sdk';
export function agentObject(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(t('objectRequired'));
}
export function agentKeys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new Error(t('undeclaredFields'));
}
export function agentText(value: unknown, max: number, required = false): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    value.includes('\0') ||
    (required && !value.trim())
  )
    throw new Error(t('invalidText'));
}
export function agentRevision(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error(t('revisionRequired'));
}
export function parseAgentContract(raw: unknown): PluginAgentContract {
  agentObject(raw);
  agentKeys(raw, ['description', 'instructions', 'fields', 'required']);
  agentText(raw.description, 1000, true);
  agentText(raw.instructions, 6000, true);
  agentObject(raw.fields);
  const names = Object.keys(raw.fields);
  if (
    !names.length ||
    names.length > 24 ||
    names.some(
      (key) => !/^[a-z][a-zA-Z0-9_]{0,39}$/.test(key) || ['constructor', 'prototype'].includes(key),
    )
  )
    throw new Error(t('invalidFields'));
  if (
    !Array.isArray(raw.required) ||
    raw.required.some((key) => !names.includes(key)) ||
    new Set(raw.required).size !== raw.required.length
  )
    throw new Error(t('invalidRequiredFields'));
  const fields: Record<string, PluginAgentField> = {};
  for (const name of names) {
    const field = raw.fields[name];
    agentObject(field);
    agentKeys(field, ['type', 'title', 'maxLength', 'maxItems', 'enum']);
    const { type, title, maxLength, maxItems, enum: options } = field;
    if (type !== 'string' && type !== 'boolean' && type !== 'number' && type !== 'strings')
      throw new Error(t('unsupportedFieldType'));
    agentText(title, 100, true);
    if (
      maxLength !== undefined &&
      ((type !== 'string' && type !== 'strings') ||
        typeof maxLength !== 'number' ||
        !Number.isInteger(maxLength) ||
        maxLength < 1 ||
        maxLength > 6000)
    )
      throw new Error(t('invalidFieldLength'));
    if (
      maxItems !== undefined &&
      (type !== 'strings' ||
        typeof maxItems !== 'number' ||
        !Number.isInteger(maxItems) ||
        maxItems < 1 ||
        maxItems > 30)
    )
      throw new Error(t('invalidArrayLength'));
    if (options !== undefined) {
      if (
        type !== 'string' ||
        !Array.isArray(options) ||
        !options.length ||
        options.length > 30 ||
        new Set(options).size !== options.length
      )
        throw new Error(t('invalidEnum'));
      options.forEach((item) => agentText(item, maxLength ?? 1000, true));
    }
    fields[name] = {
      type,
      title,
      ...(maxLength !== undefined && { maxLength }),
      ...(maxItems !== undefined && { maxItems }),
      ...(options && { enum: options }),
    };
  }
  return {
    description: raw.description,
    instructions: raw.instructions,
    fields,
    required: [...raw.required],
  };
}
export function validateAgentData(
  contract: PluginAgentContract,
  value: unknown,
  partial = false,
): asserts value is PluginAgentData {
  agentObject(value);
  agentKeys(value, Object.keys(contract.fields));
  if (JSON.stringify(value).length > 12000) throw new Error(t('recordTooLarge'));
  if (!partial && contract.required.some((key) => !Object.hasOwn(value, key)))
    throw new Error(t('missingFields'));
  for (const [key, item] of Object.entries(value)) {
    const field = contract.fields[key];
    if (field.type === 'string') {
      agentText(item, field.maxLength || 1000, contract.required.includes(key));
      if (field.enum && !field.enum.includes(item)) throw new Error(t('invalidEnumValue', { key }));
    } else if (field.type === 'strings') {
      if (!Array.isArray(item) || item.length > (field.maxItems || 12))
        throw new Error(t('invalidArray', { key }));
      item.forEach((text) => agentText(text, field.maxLength || 1000, true));
    } else if (
      field.type === 'boolean'
        ? typeof item !== 'boolean'
        : typeof item !== 'number' || !Number.isFinite(item)
    )
      throw new Error(t('invalidType', { key }));
  }
}
