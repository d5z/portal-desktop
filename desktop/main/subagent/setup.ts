import { t } from '../locales/subagent';
import { isDeepStrictEqual } from 'node:util';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { writeFileAtomically } from '../platform/file-operations';
import path from 'node:path';
import type { Settings } from '../../shared/types';
import type {
  SubagentSetup,
  SubagentConfig,
  SubagentProfileChange,
} from '../../shared/subagent/tasks';
import { portalConfig, taskRuntimeHint } from '../portal/config';
import type { Connection } from '../chat/connection';
import { probeSubagentModel } from './probe';
import { runSubagentInstaller } from './installer';
import { parse, stringify } from 'smol-toml';
import { privateSubagent, record, type Model } from './config';
import type { DefaultThinking } from '../../shared/subagent/model';
import {
  activateProfiles,
  gatewayModel,
  modelFields,
  publicProfiles,
  savedModelKey,
  updateProfiles,
} from './profiles';

function defaultConfigPath(directory: string, settings: Settings) {
  return settings.portalConfigPath || path.join(directory, 'desktop-portal.toml');
}

/** Read only the public fields; never return a stored key to a renderer. */
export async function readSubagentConfig(
  directory: string,
  settings: Settings,
): Promise<SubagentConfig> {
  const config = defaultConfigPath(directory, settings);
  try {
    const document = parse(await readFile(config, 'utf8'));
    const subagent = privateSubagent(document);
    const sameOwner =
      subagent.inherited_from === undefined || subagent.inherited_from === settings.endpoint;
    const model = sameOwner ? subagent.model || {} : {};
    const string = (key: keyof typeof model) => model[key] || '';
    return {
      enabled: subagent?.enabled !== false,
      ...(settings.endpoint || subagent.profiles?.length
        ? {
            profiles: publicProfiles(
              sameOwner ? (subagent.profiles ?? []) : [],
              subagent.default_profile,
            ),
          }
        : {}),
      ...(subagent.max_concurrent !== undefined && {
        max_concurrent: Math.max(1, subagent.max_concurrent),
      }),
      inherit_model:
        !sameOwner || (subagent?.model_source !== 'custom' && subagent?.inherit_model !== false),
      provider: string('provider'),
      model: string('model'),
      thinking: string('thinking') || 'medium',
      ...(sameOwner && subagent.default_thinking
        ? { default_thinking: subagent.default_thinking }
        : {}),
      api_key_configured: Boolean(string('api_key')),
      ...(sameOwner && subagent?.validated_at ? { validated_at: subagent.validated_at } : {}),
      ...(string('base_url') ? { base_url: string('base_url'), api: string('api') } : {}),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return {
        enabled: true,
        ...(settings.endpoint && { profiles: [] }),
        inherit_model: true,
        provider: '',
        model: '',
        thinking: 'medium',
        api_key_configured: false,
      };
    throw new Error(t('configReadFailed'));
  }
}

type SubagentPreferences = {
  profile?: SubagentProfileChange;
  selfHostedModel?: string;
  defaultThinking?: DefaultThinking;
  freshConfig?: boolean;
  maxConcurrent?: number;
};

/** Desktop owns both modes; the engine reloads the selected model before each task. */
export async function saveSubagentPreferences(
  directory: string,
  settings: Settings,
  custom?: SubagentSetup,
  connection?: Connection,
  request: typeof fetch = fetch,
  options: SubagentPreferences = {},
): Promise<string> {
  return (await writeSubagentPreferences(directory, settings, custom, connection, request, options))
    .configPath;
}

async function writeSubagentPreferences(
  directory: string,
  settings: Settings,
  custom?: SubagentSetup,
  connection?: Connection,
  request: typeof fetch = fetch,
  {
    onlyIfChanged,
    profile,
    selfHostedModel,
    defaultThinking,
    freshConfig,
    maxConcurrent,
  }: SubagentPreferences & { onlyIfChanged?: boolean } = {},
) {
  const config = defaultConfigPath(directory, settings);
  let contents: string;
  try {
    contents = freshConfig ? portalConfig(settings) : await readFile(config, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    contents = portalConfig(settings);
  }
  let document;
  try {
    document = parse(contents);
  } catch {
    // Parser diagnostics may contain credentials from the failing TOML line.
    throw new Error(t('configReadFailed'));
  }
  const previous = privateSubagent(document);
  const needsRuntimeHint =
    config === path.join(directory, 'desktop-portal.toml') && !('append_system_prompt' in previous);
  const { profiles, defaultId } = activateProfiles(
    document,
    previous,
    settings.endpoint,
    connection,
  );
  const active = profiles.find((p) => p.id === defaultId);
  const retained = onlyIfChanged ? active : undefined;
  let candidate: Model | undefined;
  if (profile?.action !== 'remove') {
    if (custom) {
      candidate = {
        provider: custom.provider,
        model: custom.model.trim(),
        thinking: custom.thinking,
        ...(custom.provider === 'portal-custom'
          ? { base_url: custom.base_url!.trim(), api: custom.api! }
          : {}),
      };
      const key =
        custom.api_key.trim() ||
        savedModelKey(document, settings.endpoint, profiles, candidate, profile?.id);
      if (key) candidate.api_key = key;
    } else if (retained) {
      candidate = modelFields(retained);
    } else {
      const sameBeing = !previous.inherited_from || previous.inherited_from === settings.endpoint;
      const thinking = defaultThinking ?? (sameBeing ? previous.default_thinking : undefined);
      candidate = gatewayModel(connection, thinking, selfHostedModel);
    }
  }
  const catalog = retained
    ? { profiles, defaultId }
    : updateProfiles(profiles, defaultId, profile, candidate, !custom);
  const primary = catalog.profiles.find((p) => p.id === catalog.defaultId)!;
  const selected = modelFields(primary);
  // A custom-only catalog still needs one private route for all live gateway IDs.
  const gateway =
    connection?.token && !catalog.profiles.some((p) => p.self_hosted)
      ? gatewayModel(connection, previous.default_thinking)
      : undefined;
  const verified =
    previous.enabled !== false &&
    previous.validated_at &&
    previous.inherited_from === settings.endpoint &&
    isDeepStrictEqual({ ...previous.model }, selected);
  if (
    onlyIfChanged &&
    !needsRuntimeHint &&
    verified &&
    isDeepStrictEqual(
      previous.self_hosted_gateway && { ...previous.self_hosted_gateway },
      gateway,
    ) &&
    isDeepStrictEqual(
      previous.profiles?.map((p) => ({ ...p })),
      catalog.profiles.map((p) => ({ ...p })),
    )
  )
    return { configPath: config, changed: false };
  const shouldVerify = !onlyIfChanged || (!verified && retained?.self_hosted !== false);
  if (candidate && shouldVerify) await probeSubagentModel(candidate, request);
  const defaultUpdated =
    !profile ||
    profile.action === 'default' ||
    !active ||
    (profile.action === 'edit' && profile.id === active.id);
  const { self_hosted_gateway: _, ...previousSettings } = previous;
  document.subagent = {
    ...previousSettings,
    ...(needsRuntimeHint && { append_system_prompt: taskRuntimeHint }),
    ...(primary.self_hosted ? { default_thinking: primary.thinking } : {}),
    ...(maxConcurrent !== undefined && { max_concurrent: maxConcurrent }),
    ...(defaultUpdated && shouldVerify ? { validated_at: Date.now() } : {}),
    enabled: profile && active ? previous.enabled !== false : true,
    auto_install: true,
    inherit_model: true,
    model_source: primary.self_hosted ? 'loom' : 'custom',
    inherited_from: settings.endpoint,
    model: selected,
    ...(gateway && { self_hosted_gateway: gateway }),
    default_profile: primary.id,
    profiles: catalog.profiles,
  };
  const next = stringify(document);
  if (next !== contents) await writeFileAtomically(config, next);
  return { configPath: config, changed: next !== contents };
}

export function validateSubagentSetup(input: SubagentSetup) {
  if (input?.enabled !== undefined && typeof input.enabled !== 'boolean')
    throw new Error(t('checkEnabled'));
  if (
    !input ||
    ![
      'anthropic',
      'openrouter',
      'openai',
      'gemini',
      'groq',
      'xai',
      'google',
      'portal-custom',
    ].includes(input.provider) ||
    typeof input.model !== 'string' ||
    !input.model.trim() ||
    /\s|[\x00-\x1f]/.test(input.model.trim()) ||
    input.model.length > 256 ||
    typeof input.api_key !== 'string' ||
    input.api_key.length > 8192 ||
    /[\r\n\x00]/.test(input.api_key) ||
    !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(input.thinking)
  )
    throw new Error(t('checkProvider'));
  if (input.provider === 'portal-custom') {
    if (typeof input.base_url !== 'string') throw new Error(t('enterEndpoint'));
    let url: URL;
    try {
      url = new URL(input.base_url || '');
    } catch {
      throw new Error(t('enterEndpoint'));
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      ![
        'openai-completions',
        'openai-responses',
        'anthropic-messages',
        'google-generative-ai',
      ].includes(input.api || '')
    )
      throw new Error(t('checkEndpoint'));
  }
}

/** Refresh the default gateway identity at startup; explicit custom models stay selected. */
export async function syncSubagentModel(
  directory: string,
  settings: Settings,
  connection: Connection,
  request: typeof fetch = fetch,
): Promise<boolean> {
  return (
    await writeSubagentPreferences(directory, settings, undefined, connection, request, {
      onlyIfChanged: true,
    })
  ).changed;
}

/** Accept input validated by portal/ipc. */
export async function setupSubagent(
  directory: string,
  settings: Settings,
  input: SubagentSetup,
): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const config = defaultConfigPath(directory, settings);
  if (!settings.portalConfigPath) {
    try {
      await readFile(config, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await writeFile(config, portalConfig(settings), { mode: 0o600, flag: 'wx' });
    }
  }
  await runSubagentInstaller(config, settings, input);
  await setSubagentEnabled(
    directory,
    { ...settings, portalConfigPath: config },
    input.enabled !== false,
  );
  return config;
}

/** Toggle only the capability; preserve model, credentials and other Portal settings. */
export async function setSubagentEnabled(
  directory: string,
  settings: Settings,
  enabled: boolean,
): Promise<string> {
  const config = defaultConfigPath(directory, settings);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let contents: string;
  try {
    contents = await readFile(config, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    contents = portalConfig(settings);
  }
  const document = parse(contents);
  const previous = document.subagent;
  document.subagent = { ...record(previous), enabled };
  await writeFileAtomically(config, stringify(document));
  return config;
}
