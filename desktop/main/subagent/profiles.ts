import { randomUUID } from 'node:crypto';
import { readProfiles, type Model, type PrivateSubagent, type StoredProfile } from './config';
import type { TomlTable } from 'smol-toml';
import { supportsHomePortal, type Connection } from '../chat/connection';
import { t } from '../locales/subagent';
import type { SubagentProfile, SubagentProfileChange } from '../../shared/subagent/tasks';
import {
  defaultSubagentModel,
  providerBaseUrl,
  type DefaultThinking,
} from '../../shared/subagent/model';

export function validateProfileChange(change: SubagentProfileChange, remove: boolean) {
  if (
    !change ||
    !['add', 'edit', 'default', 'remove'].includes(change.action) ||
    (change.action === 'remove') !== remove ||
    typeof change.endpoint !== 'string' ||
    (change.action === 'add'
      ? change.id !== undefined
      : !change.id || typeof change.id !== 'string') ||
    (change.name !== undefined &&
      (typeof change.name !== 'string' ||
        change.name.length > 256 ||
        /[\r\n\x00]/.test(change.name)))
  )
    throw new Error(t('invalidProfile'));
}

export function publicProfiles(
  profiles: StoredProfile[],
  defaultId?: string,
  relay = false,
): SubagentProfile[] {
  return profiles.map((p) => ({
    id: p.id,
    name: p.name,
    isDefault: p.id === defaultId,
    selfHosted: p.self_hosted,
    provider: p.provider,
    model: p.model,
    thinking: p.thinking,
    api_key_configured: (p.self_hosted && relay) || !!p.api_key,
    ...(!p.self_hosted && p.base_url ? { base_url: p.base_url, api: p.api } : {}),
  }));
}

export function modelFields(p: StoredProfile): Model {
  return {
    provider: p.provider,
    model: p.model,
    thinking: p.thinking,
    ...(p.base_url ? { base_url: p.base_url, api: p.api } : {}),
    ...(p.api_key ? { api_key: p.api_key } : {}),
  };
}

// Only the built-in gateway uses the current Relay binding. Never export it as a Loom link.
export function gatewayCredential(connection: Connection) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(connection.being)) return '';
  if (connection.authMode === 'relay_header')
    return supportsHomePortal(connection) ? connection.relaySecret : '';
  return connection.token;
}

// The gateway origin always comes from Desktop. Keep Relay credentials out of TOML.
export function gatewayModel(
  connection: Connection | undefined,
  thinking?: DefaultThinking,
  model?: string,
): Model {
  if (!connection || !gatewayCredential(connection)) throw new Error(t('defaultModelConnection'));
  return {
    ...defaultSubagentModel(connection.being, thinking, model),
    ...(connection.authMode !== 'relay_header' && { api_key: connection.token }),
  };
}

function sameRoute(a: Partial<Model>, b: Model) {
  return (
    a.provider === b.provider &&
    a.api === b.api &&
    a.base_url?.replace(/\/+$/, '') === b.base_url?.replace(/\/+$/, '')
  );
}

export function savedModelKey(
  document: TomlTable,
  endpoint: string,
  profiles: StoredProfile[],
  target: Model,
  id?: string,
) {
  const matching = profiles.filter((p) => !p.self_hosted && sameRoute(p, target));
  const saved =
    matching.find((p) => (id ? p.id === id : p.model === target.model)) ?? matching.at(-1);
  if (saved) return saved.api_key;
  // Before the catalog, Desktop indexed keys by Being and the provider's base URL.
  const keys = document.desktop_model_keys as Record<string, unknown> | undefined;
  if (!keys) return;
  const base = target.base_url || providerBaseUrl(target.provider);
  const key = keys[JSON.stringify([endpoint, base.replace(/\/+$/, '')])];
  return typeof key === 'string' ? key : undefined;
}

export function updateProfiles(
  profiles: StoredProfile[],
  currentId: string | undefined,
  change?: SubagentProfileChange,
  candidate?: Model,
  selfHosted = false,
) {
  const selected = change?.id ? profiles.find((p) => p.id === change.id) : undefined;
  if (change?.id && !selected) throw new Error(t('profileMissing'));
  if (change?.action === 'remove') {
    if (selected!.id === currentId) throw new Error(t('profileDefaultRemoval'));
    return { profiles: profiles.filter((p) => p !== selected), defaultId: currentId };
  }
  const model = candidate!;
  const same = profiles.find(
    (p) => p.self_hosted === selfHosted && sameRoute(p, model) && p.model === model.model,
  );
  if (change?.action === 'default' && selected !== same) throw new Error(t('profileMissing'));
  if (change && same && same !== selected) throw new Error(t('profileDuplicate'));
  const previous = selected ?? same;
  // A changed route is a new destination. Queued work must not silently follow it.
  const id = same?.id ?? randomUUID();
  const next: StoredProfile = {
    ...model,
    id,
    name: change?.name?.trim() || previous?.name || model.model,
    self_hosted: selfHosted,
  };
  const makeDefault =
    !currentId || !change || change.action === 'default' || previous?.id === currentId;
  return {
    profiles: previous ? profiles.map((p) => (p === previous ? next : p)) : [...profiles, next],
    defaultId: makeDefault ? id : currentId,
  };
}

// Keep inactive catalogs in the same private TOML. Only the active Being's rows are
// visible to Portal. A refreshed connection supplies its own gateway credentials.
export function activateProfiles(
  document: TomlTable,
  previous: PrivateSubagent,
  endpoint: string,
  connection?: Connection,
) {
  const previousEndpoint = previous.inherited_from ?? endpoint;
  let profiles = previous.profiles ?? [];
  let defaultId = previous.default_profile;
  if (
    !profiles.length &&
    previous.model?.model &&
    previous.model.provider &&
    (previous.model_source === 'custom' ||
      previous.model_source === 'loom' ||
      previous.inherit_model === false)
  ) {
    const model = previous.model;
    defaultId = randomUUID();
    profiles = [
      {
        ...model,
        provider: previous.model.provider,
        model: previous.model.model,
        thinking: model.thinking || 'medium',
        id: defaultId,
        name: previous.model.model,
        self_hosted: previous.model_source === 'loom',
      },
    ];
  }
  if (previousEndpoint !== endpoint) {
    const archived = (document.desktop_subagent_catalogs ?? {}) as TomlTable;
    if (profiles.length && defaultId) {
      archived[previousEndpoint] = {
        default_profile: defaultId,
        profiles: profiles.map((p) => {
          if (!p.self_hosted) return p;
          const { api_key: _, ...rest } = p;
          return rest;
        }),
      };
    }
    const restore = archived[endpoint] as TomlTable | undefined;
    profiles = readProfiles(restore?.profiles, restore?.default_profile);
    defaultId = typeof restore?.default_profile === 'string' ? restore.default_profile : undefined;
    delete archived[endpoint];
    document.desktop_subagent_catalogs = archived;
  }
  if (connection) {
    profiles = profiles.map((p) => {
      if (!p.self_hosted) return p;
      const { api_key: _, ...saved } = p;
      return { ...saved, ...gatewayModel(connection, p.thinking as DefaultThinking, p.model) };
    });
  }
  return { profiles, defaultId };
}
