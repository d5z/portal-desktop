import type { SubagentConfig } from '../../shared/subagent/tasks';
import type { WorkModelGroup } from '../../shared/work/types';
import { workModelGroup, type WorkModelSelection } from '../../shared/work/domain';
import type { WorkAgentDescriptor } from '../../shared/work/executor';
import { AgentError } from '../agent-bridge/protocol';
import { t } from '../locales/work';
import type { WorkState } from './runtime';

export function subagentModelGroups(
  { profiles = [] }: SubagentConfig,
  hosted: string[] | null = null,
  purpose: 'list' | 'validate' = 'list',
) {
  const custom = profiles.filter((p) => !p.selfHosted);
  const groups: WorkModelGroup[] = custom.map(({ id, name, model }, index) => {
    const label = name === model ? model : name + ' · ' + model;
    const duplicate = custom.some((p) => p.id !== id && p.name === name && p.model === model);
    return {
      id,
      name: t('customModels'),
      models: [{ id: model, name: duplicate ? `${label} (${index + 1})` : label }],
    };
  });
  // Keep saved IDs for old tasks even when the gateway cannot list any models.
  if (!hosted?.length && purpose === 'list') return groups;
  const saved = new Map(profiles.filter((p) => p.selfHosted && p.model).map((p) => [p.model, p]));
  const models = [...new Set([...(hosted ?? []), ...saved.keys()])].map((id) => {
    const profile = saved.get(id);
    return { id, name: id, ...(profile && { savedProvider: profile.id }) };
  });
  if (models.length) groups.unshift({ id: 'self-hosted', name: t('selfHostedModels'), models });
  return groups;
}

export async function subagentModels(
  ctx: WorkState,
  endpoint: string,
  purpose: 'list' | 'validate' = 'list',
) {
  if (!endpoint || ctx.current().endpoint !== endpoint)
    throw new AgentError(t('beingChanged'), 409);
  const groups = (await ctx.host.subagentModels?.(purpose)) ?? [];
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
  return groups;
}

/** Keep the serialized field order stable for creation receipts, even offline. */
export function workModelFields(
  input: unknown,
  executor: string,
): WorkModelSelection | null | undefined {
  if (input === null || input === undefined) return input;
  const { provider, model } = input as Partial<WorkModelSelection>;
  if (executor === 'internal') {
    if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model)
      throw new AgentError(t('subagentModelUnavailable'), 400);
    return { provider, model };
  }
  if (
    typeof model !== 'string' ||
    !model.trim() ||
    model.length > 256 ||
    (executor === 'deepseek'
      ? typeof provider !== 'string' || !provider.trim() || provider.length > 256
      : provider !== undefined)
  )
    throw new AgentError(t('invalidExecutorModel'), 400);
  return { model, ...(provider !== undefined ? { provider } : {}) };
}

/** A saved task can outlive its profile. Resolve again when dispatching to Portal. */
export async function requireWorkModel(
  ctx: WorkState,
  endpoint: string,
  selection: WorkModelSelection,
  executor: string,
  agent?: WorkAgentDescriptor,
  groups?: WorkModelGroup[],
) {
  if (executor === 'internal') {
    if (!workModelGroup(groups ?? (await subagentModels(ctx, endpoint, 'validate')), selection))
      throw new AgentError(t('subagentModelUnavailable'), 400);
  } else if (!agent?.capabilities?.models) {
    throw new AgentError(t('invalidExecutorModel'), 400);
  }
}

export async function workModelSelection(
  ctx: WorkState,
  endpoint: string,
  input: unknown,
  executor: string,
  agents?: readonly WorkAgentDescriptor[],
) {
  const selection = workModelFields(input, executor);
  if (selection)
    await requireWorkModel(
      ctx,
      endpoint,
      selection,
      executor,
      agents?.find((row) => row.id === executor),
    );
  return selection;
}
