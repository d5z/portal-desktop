import { t } from '../locales/subagent';
import { isDeepStrictEqual } from 'node:util';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { writeFileAtomically } from '../platform/file-operations';
import path from 'node:path';
import type { Settings } from '../../shared/types';
import { ENVIRONMENT } from '../../shared/environment';
import { homeOwner } from '../app/profile';
import type {
  SubagentSetup,
  SubagentConfig,
  SubagentProfileChange,
} from '../../shared/subagent/tasks';
import { legacyTaskRuntimeHint, portalConfig } from '../portal/config';
import { serviceDirectory } from '../portal/executable';
import type { Connection } from '../chat/connection';
import { gatewayModelIds } from './network';
import { probeSubagentModel } from './probe';
import { runSubagentInstaller } from './installer';
import { parse, stringify } from 'smol-toml';
import { privateSubagent, record, type Model, type PrivateSubagent } from './config';
import type { DefaultThinking } from '../../shared/subagent/model';
import {
  activateProfiles,
  gatewayCredential,
  gatewayModel,
  modelFields,
  publicProfiles,
  savedModelKey,
  updateProfiles,
} from './profiles';

function defaultConfigPath(directory: string, settings: Settings) {
  return settings.portalConfigPath || path.join(directory, 'desktop-portal.toml');
}

function removeLegacyRuntimeHint(
  directory: string,
  config: string,
  subagent: Record<string, unknown>,
) {
  if (subagent.append_system_prompt !== legacyTaskRuntimeHint) return false;
  // A matching prompt alone does not establish ownership of an imported TOML.
  const managed =
    config === path.join(directory, 'desktop-portal.toml') ||
    /^home-portal-[\da-f]{64}\.toml$/i.test(path.relative(directory, config)) ||
    (path.basename(config) === 'portal.toml' &&
      path.dirname(path.dirname(config)) === serviceDirectory(directory));
  if (managed) delete subagent.append_system_prompt;
  return managed;
}

async function readStoredSubagent(file: string): Promise<PrivateSubagent> {
  try {
    return privateSubagent(parse(await readFile(file, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(t('configReadFailed'));
  }
}

function changesDefault(profile: SubagentProfileChange | undefined, defaultId?: string) {
  return (
    !profile ||
    !defaultId ||
    profile.action === 'default' ||
    (profile.action === 'edit' && profile.id === defaultId)
  );
}

/** Portal reloads model profiles per task, but reads the capability switch only at startup. */
export async function canUpdateProfileLive(settings: Settings, profile: SubagentProfileChange) {
  if (!settings.portalConfigPath) return false;
  const previous = await readStoredSubagent(settings.portalConfigPath);
  if (
    (!previous.model?.model &&
      !(previous.model_source === 'loom' && previous.model?.model === '')) ||
    (previous.inherited_from && previous.inherited_from !== settings.endpoint)
  )
    return false;
  return !(previous.desktop_retry_sync && changesDefault(profile, previous.default_profile));
}

function matchesRelayBinding(connection: Connection, settings: Settings) {
  return (
    connection.endpoint === settings.endpoint &&
    connection.being === settings.being &&
    !!gatewayCredential(connection)
  );
}

/** Read only the public fields; never return a stored key to a renderer. */
export async function readSubagentConfig(
  directory: string,
  settings: Settings,
  connection?: Connection | null,
): Promise<SubagentConfig> {
  const relay = connection?.authMode === 'relay_header';
  if (connection === null || (relay && !matchesRelayBinding(connection, settings)))
    return {
      enabled: false,
      profiles: [],
      inherit_model: false,
      provider: '',
      model: '',
      thinking: 'medium',
      api_key_configured: false,
    };
  const subagent = await readStoredSubagent(defaultConfigPath(directory, settings));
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
            relay,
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
    api_key_configured:
      relay && subagent.model_source === 'loom'
        ? sameOwner && !!subagent.validated_at
        : Boolean(string('api_key')),
    ...(sameOwner && subagent?.validated_at ? { validated_at: subagent.validated_at } : {}),
    ...(string('base_url') ? { base_url: string('base_url'), api: string('api') } : {}),
  };
}

type SubagentPreferences = {
  signal?: AbortSignal;
  profile?: SubagentProfileChange;
  selfHostedModel?: string;
  defaultThinking?: DefaultThinking;
  maxConcurrent?: number;
};

// Relay models contain no saved key to compare. Revalidate after sign-in or rotation.
const verifiedRelayModels = new WeakMap<Connection, Model>();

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
    sync,
    signal,
    profile,
    selfHostedModel,
    defaultThinking,
    maxConcurrent,
  }: SubagentPreferences & { sync?: 'startup' | 'enable' } = {},
) {
  const relay = connection?.authMode === 'relay_header';
  if (relay && !matchesRelayBinding(connection, settings))
    throw new Error(t('defaultModelConnection'));
  const config = defaultConfigPath(directory, settings);
  let contents: string;
  try {
    contents = await readFile(config, 'utf8');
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
  signal?.throwIfAborted();
  const previous = privateSubagent(document);
  const explicitlyDisabled =
    connection?.homeAccountId && previous.enabled === false && !previous.desktop_retry_sync;
  if (sync === 'startup' && explicitlyDisabled) return { configPath: config, changed: false };
  const removedRuntimeHint = removeLegacyRuntimeHint(directory, config, previous);
  const { profiles, defaultId } = activateProfiles(
    document,
    previous,
    settings.endpoint,
    connection,
  );
  const active = profiles.find((p) => p.id === defaultId);
  // A temporary catalog outage must not erase a verified preference. An explicitly
  // saved gateway default has no fallback reference and stays empty on recovery.
  const preferred =
    sync && active?.self_hosted && !active.model && active.desktop_fallback_from
      ? profiles.find((p) => p.self_hosted && p.id === active.desktop_fallback_from && p.model)
      : undefined;
  const retained = sync ? (preferred ?? active) : undefined;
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
  const selfHosted = retained?.self_hosted ?? !custom;
  if (sync && selfHosted && candidate?.model && connection) {
    const ids = await gatewayModelIds(connection, request, signal);
    signal?.throwIfAborted();
    if (!ids?.length || (preferred && !ids.includes(preferred.model))) candidate.model = '';
    else if (!retained && !ids.includes(candidate.model)) candidate.model = ids[0];
  }
  const catalog =
    sync && active && active.model === candidate?.model
      ? { profiles, defaultId }
      : updateProfiles(profiles, defaultId, profile, candidate, selfHosted);
  const primary = catalog.profiles.find((p) => p.id === catalog.defaultId)!;
  if (retained?.model && !primary.model) primary.desktop_fallback_from = retained.id;
  const selected = modelFields(primary);
  // A custom-only catalog still needs one private route for all live gateway IDs.
  const gateway =
    connection && gatewayCredential(connection) && !catalog.profiles.some((p) => p.self_hosted)
      ? gatewayModel(connection, previous.default_thinking)
      : undefined;
  const wasVerified = (model: Model) =>
    previous.enabled !== false &&
    previous.validated_at &&
    previous.inherited_from === settings.endpoint &&
    (!relay ||
      !primary.self_hosted ||
      isDeepStrictEqual(verifiedRelayModels.get(connection), model)) &&
    isDeepStrictEqual({ ...previous.model }, model);
  const verified = wasVerified(selected);
  if (
    sync &&
    !removedRuntimeHint &&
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
  // A legacy custom profile without a verification time cannot activate managed Pi.
  const shouldVerify =
    !sync || (!verified && (retained?.self_hosted !== false || (relay && !previous.validated_at)));
  if (candidate && shouldVerify) {
    try {
      await probeSubagentModel(
        {
          ...candidate,
          self_hosted: selfHosted,
          ...(relay && selfHosted && { api_key: gatewayCredential(connection) }),
        },
        request,
        signal,
      );
    } catch (error) {
      // A failed automatic switch can keep the verified route only for the same identity.
      if (
        sync === 'startup' &&
        active?.self_hosted &&
        active.model !== candidate.model &&
        wasVerified(modelFields(active))
      )
        return { configPath: config, changed: false };
      throw error;
    }
  }
  // A successful probe includes the whole response body, not only its headers.
  signal?.throwIfAborted();
  const defaultUpdated = changesDefault(profile, active?.id);
  const { self_hosted_gateway: _, desktop_retry_sync, ...previousSettings } = previous;
  const enabled =
    previous.enabled !== false ||
    sync === 'enable' ||
    (!explicitlyDisabled &&
      (!profile || !active || (desktop_retry_sync === true && defaultUpdated)));
  document.subagent = {
    ...previousSettings,
    ...(primary.self_hosted ? { default_thinking: primary.thinking } : {}),
    ...(maxConcurrent !== undefined && { max_concurrent: maxConcurrent }),
    ...(defaultUpdated && shouldVerify ? { validated_at: Date.now() } : {}),
    enabled,
    ...(!enabled && desktop_retry_sync && { desktop_retry_sync }),
    auto_install: true,
    inherit_model: true,
    model_source: primary.self_hosted ? 'loom' : 'custom',
    inherited_from: settings.endpoint,
    ...(relay && ENVIRONMENT === 'cn' && { desktop_home_owner: homeOwner(connection) }),
    model: selected,
    ...(gateway && { self_hosted_gateway: gateway }),
    default_profile: primary.id,
    profiles: catalog.profiles,
  };
  const next = stringify(document);
  if (next !== contents) await writeFileAtomically(config, next);
  if (relay && primary.self_hosted && defaultUpdated && shouldVerify)
    verifiedRelayModels.set(connection, selected);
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
  sync: 'startup' | 'enable' = 'startup',
  signal?: AbortSignal,
): Promise<boolean> {
  return (
    await writeSubagentPreferences(directory, settings, undefined, connection, request, {
      sync,
      signal,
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
  enabled: boolean | 'sync-failed',
  signal?: AbortSignal,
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
  const { desktop_retry_sync: _, ...previous } = record(document.subagent);
  removeLegacyRuntimeHint(directory, config, previous);
  document.subagent = {
    ...previous,
    enabled: enabled === true,
    ...(enabled === 'sync-failed' && { desktop_retry_sync: true }),
  };
  signal?.throwIfAborted();
  await writeFileAtomically(config, stringify(document));
  return config;
}
