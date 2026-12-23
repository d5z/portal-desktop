import {
  deviceCapabilities,
  siteRules,
  websiteOrigin,
  type DevicePermissions,
  type DeviceNotice,
  type CalendarStatus,
  type DeviceChange,
  type AppGrant,
  type AppScope,
  type SiteRule,
  type SystemFileSource,
} from '../../shared/devices';
import type { LocalToolKind, LocalToolPermission } from '../../shared/host/tools';
import { displayLocalPath } from '../../shared/files/local';
import type {
  FileResource,
  FolderKind,
  ResourceRule,
  WorkspaceSelection,
} from '../../shared/security';
import { stripSceneHeaders } from '../../shared/chat/portal-context';
import { bindWorkRuns } from '../work/permissions';
import type { ChatProxy } from '../chat/proxy';
import { randomUUID } from 'node:crypto';
import { isAbsolute, normalize } from 'node:path';
import { realpath } from 'node:fs/promises';
import type { RegisterHandler } from '../app/ipc';
import type { Exclusive } from '../app/mutations';
import type { SettingsStore } from '../app/settings';
import { t } from '../locales/portal';
import { portalCapability } from '../work/portal';
import type { WorkEndpoint } from '../work/runtime';
import { contentHash, permissionSubject } from './service-record';
import { TOOL_APPROVAL_TIMEOUT_MS } from '../../shared/security';

export function registerPermissionIpc(
  handle: RegisterHandler,
  exclusive: Exclusive,
  store: SettingsStore,
  current: () => WorkEndpoint,
  proxy?: ChatProxy,
  paths?: {
    accessChanged?: () => void;
    currentScene?: () => string | undefined;
    activeApproval?: () => string | undefined;
    mailStatus?: () => Promise<CalendarStatus>;
    notesStatus?: () => Promise<CalendarStatus>;
    remindersStatus?: () => Promise<CalendarStatus>;
    calendarStatus?: () => Promise<CalendarStatus>;
    workGrants?: import('../work/network').WorkNetwork['workGrants'];
    invalidateDirectory?: import('../work/network').WorkNetwork['invalidateDirectory'];
    revokeWorkGrant?: import('../work/network').WorkNetwork['revokeWorkGrant'];
    projectGrants?: import('../work/network').WorkNetwork['projectGrants'];
    revokeProjectGrant?: import('../work/network').WorkNetwork['revokeProjectGrant'];
    deviceNotice?: (notice: DeviceNotice) => void;
    endDeviceAction?: (submission?: string) => void;
    pick: (kind: 'file' | 'folder') => Promise<string | undefined>;
  },
) {
  const changed = () => new Error(t('permissionsChanged'));
  async function request(input: object, signal?: AbortSignal, validate?: () => void) {
    const runtime = current();
    const connection = store.connection;
    if (!connection || runtime.endpoint !== connection.endpoint) throw changed();
    const capability = await portalCapability(runtime);
    if (!capability || connection !== store.connection || current().pid !== runtime.pid)
      throw changed();
    validate?.();
    const response = await fetch(`http://127.0.0.1:${capability.port}/api/permissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${capability.token}`,
        'X-Portal-Subject': permissionSubject(connection),
      },
      body: JSON.stringify(input),
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(TOOL_APPROVAL_TIMEOUT_MS * 2),
    });
    if (!response.ok || connection !== store.connection || current().pid !== runtime.pid)
      throw changed();
    return response.json();
  }

  // The same local, authenticated engine owns the persisted value and all
  // active executions. Neither renderer snapshots nor tool payloads grant access.
  async function accessMode(update?: {
    scope: string;
    revision: number;
    full: boolean;
    approval?: string;
  }) {
    const connection = store.connection;
    if (!connection) throw changed();
    const scope = contentHash(permissionSubject(connection));
    if (
      update &&
      (update.scope !== scope ||
        !Number.isSafeInteger(update.revision) ||
        typeof update.full !== 'boolean')
    )
      throw changed();
    const revision = store.removalRevision;
    const result = await request(
      update
        ? { action: 'changeAccessMode', revision: update.revision, full: update.full }
        : { action: 'accessMode' },
      undefined,
      () => {
        if (
          update?.approval !== undefined &&
          (!update.approval || paths?.activeApproval?.() !== update.approval)
        )
          throw changed();
      },
    );
    if (
      connection !== store.connection ||
      revision !== store.removalRevision ||
      (!update && store.switchingAccess) ||
      typeof result?.full !== 'boolean' ||
      !Number.isSafeInteger(result.revision) ||
      (update && result.full !== update.full)
    )
      throw changed();
    if (update) {
      console.info('[access-mode]', {
        source: update.approval ? 'approval' : 'settings',
        revision: result.revision,
        full: result.full,
        stopped: result.stopped,
        unconfirmed: result.unconfirmed,
      });
    }
    store.rememberAccess(connection, result.revision, result.full);
    return { ...result, scope, being: connection.being };
  }
  handle('beings:access-mode', () => accessMode());
  handle('beings:change-access-mode', (scope, revision, full, approval) =>
    exclusive(async () => {
      store.switchingAccess = true;
      try {
        return await accessMode({ scope, revision, full, approval });
      } finally {
        // Even a lost response can mean the engine committed the change.
        store.approvalRevision = crypto.randomUUID();
        store.switchingAccess = false;
        paths?.accessChanged?.();
      }
    }),
  );

  // Keep per-run refusal and recording state separate from chat submissions.
  // Only the authenticated local engine can report live task scenes.
  const deviceTasks = new Map<string, { connection: typeof store.connection; scene: string }>();
  function deviceTask(id: string) {
    const task = deviceTasks.get(id);
    return task && task.connection === store.connection ? task : undefined;
  }
  async function devices(
    update?: {
      scope: string;
      revision: number;
      change: DeviceChange | { kind: 'rememberApp'; submission: string; grant: AppGrant };
    },
    signal?: AbortSignal,
    task?: string,
  ): Promise<DevicePermissions> {
    const connection = store.connection;
    if (!connection) throw changed();
    const scope = contentHash(permissionSubject(connection));
    if (update && (scope !== update.scope || !Number.isSafeInteger(update.revision)))
      throw changed();
    const result = await request(
      update
        ? { action: 'changeDevice', revision: update.revision, change: update.change }
        : { action: 'devices', task },
      signal,
    );
    if (connection !== store.connection) throw changed();
    const { taskScenes, ...policy } = result;
    if (task) {
      const scene = taskScenes?.[task];
      if (typeof scene !== 'string' || !scene) throw changed();
      for (const key of deviceTasks.keys()) {
        if (!Object.hasOwn(taskScenes, key)) deviceTasks.delete(key);
      }
      if (deviceTask(task)?.scene !== scene) deviceTasks.set(task, { connection, scene });
    }
    return { ...policy, scope, being: connection.being };
  }
  async function forSettings(policy: DevicePermissions) {
    const connection = store.connection;
    for (const key of ['calendar', 'reminders', 'mail', 'notes'] as const) {
      const field = `${key}Status` as const;
      const status = paths?.[field];
      if (!status || !policy.enabled.includes(key)) continue;
      policy[field] = await status().catch(() => 'unknown' as const);
      if (connection !== store.connection) throw changed();
    }
    return policy;
  }
  handle('beings:device-permissions', async () => forSettings(await devices()));
  handle('beings:change-device-permission', (scope, revision, change) =>
    exclusive(async () => {
      if (!change || typeof change !== 'object') throw changed();
      const origin = (value: string) => typeof value === 'string' && websiteOrigin(value) === value;
      switch (change.kind) {
        case 'switch':
          if (
            !deviceCapabilities.includes(change.capability) ||
            typeof change.enabled !== 'boolean'
          )
            throw changed();
          break;
        case 'appRule':
          if (typeof change.key !== 'string' || !change.key || !siteRules.includes(change.rule))
            throw changed();
          break;
        case 'site':
          if (
            !origin(change.origin) ||
            (change.original !== undefined && !origin(change.original)) ||
            !siteRules.includes(change.rule)
          )
            throw changed();
          break;
        case 'remove':
          if (!origin(change.origin)) throw changed();
          break;
        default:
          throw changed();
      }
      const updated = await devices({ scope, revision, change });
      paths?.endDeviceAction?.();
      if (change.kind === 'switch' && change.enabled)
        paths?.deviceNotice?.({ kind: 'enabled', capability: change.capability });
      return forSettings(updated);
    }),
  );

  function notifyDisabled(scene: string, missing: unknown, kind: 'message' | 'task', id: string) {
    if (paths?.currentScene?.() !== scene || !Array.isArray(missing)) return;
    const disabled = deviceCapabilities.filter((cap) => missing.includes(cap));
    if (disabled.length) paths.deviceNotice?.({ kind, id, scene, disabled });
  }

  if (proxy) {
    proxy.onSubmission = async (
      connection,
      scene,
      message,
      signal,
      continuation,
      deviceMessageId,
    ) => {
      if (connection !== store.connection || !current().pid) return;
      // Chat still works offline from Portal. Without a registration there is
      // no authority to perform local actions on behalf of this message.
      const submission = { connection, scene };
      const work = bindWorkRuns(
        submission,
        scene,
        message,
        async (path, registration) => {
          if (proxy.submissions.get(id) !== submission) throw changed();
          const status = await request(
            { action: 'taskFile', id, scene, path, registration },
            signal,
          );
          if (proxy.submissions.get(id) !== submission) throw changed();
          return status.allowed === true;
        },
        { connection, continuation },
      );
      const result = await request(
        {
          action: 'beginChat',
          scene,
          ...work.scope,
          summary: Array.from(work.label?.trim() || stripSceneHeaders(message).trim())
            .slice(0, 160)
            .join(''),
        },
        AbortSignal.any([signal, AbortSignal.timeout(2000)]),
      ).catch(() => undefined);
      if (!result || typeof result.id !== 'string') return;
      const id = result.id;
      proxy.submissions.set(id, submission);
      if (!signal.aborted && deviceMessageId)
        notifyDisabled(scene, result.disabledDevices, 'message', deviceMessageId);
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        proxy.submissions.delete(id);
        paths?.endDeviceAction?.(id);
        signal.removeEventListener('abort', close);
        void request({ action: 'endChat', id }).catch(() => {});
      };
      if (signal.aborted) close();
      else signal.addEventListener('abort', close, { once: true });
      return { id, close, ticket: work.ticket, bindSplit: work.bindSplit };
    };
  }

  async function localTools(
    kind: LocalToolKind,
    change?: { id: string; revision: number; enabled: boolean; tools?: string[] },
  ) {
    const connection = store.connection;
    if (!connection || (kind !== 'kit' && kind !== 'custom')) throw changed();
    const items: LocalToolPermission[] = await request(
      change?.tools
        ? { action: 'setKitTools', ...change }
        : { action: change ? 'setLocalTool' : 'localTools', kind, ...change },
    );
    if (connection !== store.connection) throw changed();
    // Match the native paths used by the Kit catalog, including Windows paths expanded from ~/.
    for (const item of items) {
      if (item.directory) item.directory = normalize(displayLocalPath(item.directory));
    }
    return { being: connection.being, items };
  }
  handle('beings:local-tools', (kind) => localTools(kind));
  handle('beings:set-local-tool', (kind, id, revision, enabled, tools) =>
    exclusive(async () => {
      if (
        typeof id !== 'string' ||
        !id ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        typeof enabled !== 'boolean' ||
        (tools !== undefined &&
          (kind !== 'kit' ||
            !Array.isArray(tools) ||
            !tools.length ||
            !tools.every((name) => typeof name === 'string' && name.length > 0)))
      )
        throw changed();
      return localTools(kind, { id, revision, enabled, tools });
    }),
  );

  async function workspace() {
    const connection = store.connection;
    if (!connection) throw changed();
    const { revision, entry, dedicated } = await request({ action: 'workspace' });
    if ((await realpath(entry.path)) !== (await realpath(store.settings.workspace)))
      throw changed();
    if (store.connection !== connection) throw changed();
    const object = contentHash(JSON.stringify([permissionSubject(connection), entry.object]));
    return { revision, entry, object, dedicated };
  }

  async function inspectWorkspace(path: string) {
    const {
      entry,
      revision,
      parent,
    }: { entry: Entry; revision: number; parent: ResourceRule | null } = await request({
      action: 'resource',
      path,
    });
    if (entry.rule === 'deny' || parent === 'deny') throw new Error(t('workspaceBlocked'));
    const rule: ResourceRule | null =
      entry.rule === 'deny_edit' || parent === 'deny_edit' ? 'deny_edit' : (entry.rule ?? parent);
    return { entry, revision, rule };
  }

  // A task choice never writes the default folder, registers a project or grants access.
  let taskChoice:
    | {
        key: string;
        taskId: string;
        connection: SettingsStore['connection'];
        entry: Entry;
        revision: number;
      }
    | undefined;
  handle('beings:select-task-workspace', (taskId) =>
    exclusive(async () => {
      const connection = store.connection;
      if (!connection || typeof taskId !== 'string' || !taskId) throw changed();
      taskChoice = undefined;
      const path = await paths?.pick('folder');
      if (!path) return null;
      if (connection !== store.connection) throw changed();
      const { entry, revision, rule } = await inspectWorkspace(path);
      const key = randomUUID();
      taskChoice = { key, taskId, connection, entry, revision };
      return { key, path: displayLocalPath(entry.path), rule };
    }),
  );

  let selection:
    | { object: string; path: string; revision: number; source: string; rule: ResourceRule | null }
    | undefined;
  handle('beings:select-workspace', () =>
    exclusive(async (): Promise<WorkspaceSelection | null> => {
      const connection = store.connection;
      if (!connection) throw changed();
      const path = await paths?.pick('folder');
      if (!path) return null;
      if (connection !== store.connection) throw changed();
      const { entry, revision, rule } = await inspectWorkspace(path);
      const object = contentHash(JSON.stringify([permissionSubject(connection), entry.object]));
      selection = { object, path, revision, source: store.settings.workspace, rule };
      return { path, object, revision };
    }),
  );
  async function prepareWorkspace(choice: WorkspaceSelection, path: string) {
    const connection = store.connection;
    if (
      !choice ||
      !connection ||
      !selection ||
      selection.source !== store.settings.workspace ||
      choice.path !== path ||
      selection.path !== path ||
      choice.object !== selection.object ||
      choice.revision !== selection.revision
    )
      throw changed();
    const { entry, revision, rule } = await inspectWorkspace(path);
    if (
      rule !== selection.rule ||
      revision !== choice.revision ||
      contentHash(JSON.stringify([permissionSubject(connection), entry.object])) !== choice.object
    )
      throw changed();
    return async (apply: () => Promise<void>, restore: () => Promise<void>) => {
      const id = store.stagePermissionWorkspace(path);
      try {
        await apply();
        const actual = await workspace();
        if (
          actual.object !== choice.object ||
          actual.revision !== revision ||
          actual.entry.rule !== rule ||
          store.settings.workspace !== path
        )
          throw changed();
        await request({
          action: 'commitWorkspace',
          id,
          revision,
          entry: actual.entry,
        });
      } catch (error) {
        if (!(await store.finishWorkspace(false))) {
          await restore();
          throw error;
        }
        selection = undefined;
        return;
      }
      if (!(await store.finishWorkspace(true))) throw changed();
      selection = undefined;
    };
  }

  async function saveRules(entries: Entry[], revision: number) {
    const connection = store.connection;
    const result = await request({ action: 'save', revision, entries });
    if (connection !== store.connection) throw changed();
    for (const entry of entries) await paths?.invalidateDirectory?.(entry);
    return result;
  }
  handle('beings:workspace-permission', async () => {
    const { revision, entry, object, dedicated } = await workspace();
    return { revision, object, rule: entry.rule, dedicated };
  });
  // Only the workspace, a picker selection and this subject's saved grants can be changed.
  type Entry = { object: string; path: string; rule: ResourceRule | null };
  type Target = {
    entry: Entry;
    kind: FolderKind;
    stale?: boolean;
    replaced?: Entry[];
  };
  const targets = new Map<
    string,
    Target & { connection: SettingsStore['connection']; revision: number }
  >();
  handle('beings:local-file-permissions', async (pick) => {
    const connection = store.connection;
    if (!connection || (pick !== undefined && pick !== 'file' && pick !== 'folder'))
      throw changed();
    const selected = pick && (await paths?.pick(pick));
    if (connection !== store.connection) throw changed();
    if (pick && !selected) return null;
    const { revision, entries }: { revision: number; entries: Entry[] } = await request({
      action: 'settings',
    });
    const subject = permissionSubject(connection);
    const candidates = new Map<string, FolderKind>([[store.settings.workspace, 'workspace']]);
    if (selected && !candidates.has(selected)) candidates.set(selected, 'other');
    // Ask is a legacy revocation marker. Explicit directory restrictions are editable settings.
    for (const { path, rule } of entries) {
      if ((rule === 'deny' || rule === 'read' || rule === 'edit') && !candidates.has(path))
        candidates.set(path, 'other');
    }
    const resources: FileResource[] = [];
    const currentTargets = new Map<string, Target>();
    const unavailable = (kind: FolderKind, path: string, old?: Entry) => {
      const id = contentHash(JSON.stringify([subject, old?.object ?? path]));
      if (old && kind !== 'workspace') currentTargets.set(id, { entry: old, kind, stale: true });
      resources.push({ id, kind, path, rule: old?.rule ?? null, parent: null, available: false });
    };
    const seen = new Set<string>();
    for (const [path, kind] of candidates) {
      let resource;
      try {
        resource = await request({ action: 'resource', path });
      } catch {
        if (selected === path) throw changed();
        unavailable(
          kind,
          path,
          entries.find((item) => item.path === path),
        );
        continue;
      }
      if (resource.revision !== revision || connection !== store.connection) throw changed();
      const entry: Entry = resource.entry;
      const id = contentHash(JSON.stringify([subject, entry.object]));
      if (seen.has(id)) continue;
      seen.add(id);
      const replaced = entries.filter(
        (item) => item.path === entry.path && item.object !== entry.object,
      );
      if (replaced.length && (selected !== path || kind === 'workspace')) {
        for (const old of replaced) unavailable(kind, path, old);
        if (!entry.rule || kind === 'workspace') continue;
      }
      const resourceKind = kind === 'other' && resource.directory ? 'directory' : kind;
      currentTargets.set(id, {
        entry,
        kind: resourceKind,
        replaced: selected === path ? replaced : undefined,
      });
      resources.push({
        id,
        kind: resourceKind,
        path: entry.path,
        rule: entry.rule,
        parent: resource.parent,
        dedicated: resource.dedicated,
        available: true,
      });
    }
    const workGrants = await paths?.workGrants?.();
    const projectGrants = await paths?.projectGrants?.();
    const saved = await request({ action: 'grants' });
    if (saved.revision !== revision || connection !== store.connection) throw changed();
    targets.clear();
    for (const [id, target] of currentTargets) targets.set(id, { ...target, connection, revision });
    return { ...saved, resources, workGrants, projectGrants };
  });
  handle('beings:import-workspace-file', (id, revision, source) =>
    exclusive(async () => {
      const target = targets.get(id);
      if (
        !target ||
        !store.connection ||
        target.connection !== store.connection ||
        !Number.isSafeInteger(revision) ||
        typeof source?.path !== 'string' ||
        !isAbsolute(source.path) ||
        !Number.isSafeInteger(source.size) ||
        source.size < 0 ||
        !Number.isSafeInteger(source.modified)
      )
        return 'restricted' as const;
      const { entry } = target;
      const current = await request({ action: 'resource', path: entry.path });
      if (
        !current.dedicated ||
        current.revision !== revision ||
        current.entry.object !== entry.object ||
        current.entry.rule !== 'edit' ||
        current.parent === 'deny' ||
        current.parent === 'deny_edit'
      )
        return 'restricted' as const;
      const { path, size, modified } = source;
      const status: unknown = await request({
        action: 'importWorkspaceFile',
        revision,
        object: entry.object,
        path,
        size,
        modified,
      });
      switch (status) {
        case 'copied':
        case 'conflict':
        case 'restricted':
        case 'tooLarge':
        case 'failed':
          return status;
        default:
          return 'unknown' as const;
      }
    }),
  );
  handle('beings:save-file-rule', (id, revision, rule) =>
    exclusive(async () => {
      const target = targets.get(id);
      if (
        !target ||
        !store.connection ||
        target.connection !== store.connection ||
        !Number.isSafeInteger(revision) ||
        revision !== target.revision ||
        (rule === null
          ? (!target.stale && target.kind !== 'directory') || !target.entry.rule
          : !['ask', 'read', 'edit', 'deny_edit', 'deny'].includes(rule))
      )
        throw changed();
      const { entry } = target;
      if (target.stale) {
        if (rule !== null) throw changed();
        return saveRules([{ ...entry, rule: null }], revision);
      }
      const current = await request({ action: 'resource', path: entry.path });
      if (
        current.revision !== revision ||
        current.entry.object !== entry.object ||
        current.entry.rule !== entry.rule ||
        (target.kind !== 'directory' && entry.rule === 'deny' && rule !== 'ask') ||
        (entry.rule === 'deny_edit' && rule !== null && rule !== 'ask' && rule !== 'deny') ||
        (current.parent === 'deny' && (rule === 'read' || rule === 'edit')) ||
        (current.parent === 'deny_edit' && rule === 'edit')
      )
        throw changed();
      // Only an explicit picker selection may replace an old identity.
      const removals = target.replaced?.map((old) => ({ ...old, rule: null })) ?? [];
      return saveRules([...removals, { ...entry, rule }], revision);
    }),
  );
  handle('beings:set-grant-blocked', (id, revision, blocked) =>
    exclusive(async () => {
      if (
        typeof id !== 'string' ||
        !id ||
        !Number.isSafeInteger(revision) ||
        typeof blocked !== 'boolean'
      )
        throw changed();
      return request({ action: 'setGrantBlocked', id, revision, blocked });
    }),
  );
  handle('beings:saved-file-grants', () => request({ action: 'grants' }));
  handle('beings:revoke-work-grant', (id) =>
    exclusive(async () => {
      if (!store.connection || !paths?.revokeWorkGrant || typeof id !== 'string' || !id)
        throw changed();
      await paths.revokeWorkGrant(id);
      if (current().pid) {
        return request({ action: 'revokeSandbox', id });
      }
    }),
  );
  handle('beings:revoke-project-grant', (id) =>
    exclusive(async () => {
      if (!store.connection || !paths?.revokeProjectGrant || typeof id !== 'string' || !id)
        throw changed();
      await paths.revokeProjectGrant(id);
    }),
  );
  handle('beings:revoke-file-grant', (id, revision) =>
    exclusive(async () => {
      if (typeof id !== 'string' || !id || !Number.isSafeInteger(revision)) throw changed();
      return request({ action: 'revoke', id, revision });
    }),
  );
  handle('beings:waiting-permissions', async () => (await request({ action: 'waiting' })).requests);
  handle('beings:review-permission', async (id, revision, copy) => {
    if (typeof id !== 'string' || !id || !Number.isSafeInteger(revision)) throw changed();
    if (
      copy !== undefined &&
      (!Number.isSafeInteger(copy?.number) || typeof copy.save !== 'boolean')
    )
      throw changed();
    const result = await request({ action: 'review', id, revision, copy });
    if (!copy) return;
    if (
      result.delivery === 'saved' &&
      typeof result.target === 'string' &&
      isAbsolute(result.target)
    )
      return { delivery: 'saved' as const, target: result.target };
    if (result.delivery === 'cancelled' || result.delivery === 'conflict')
      return { delivery: result.delivery };
    throw changed();
  });
  return {
    prepareWorkspace,
    async setCommands(enabled: boolean) {
      const result = await request({ action: 'setCommands', enabled });
      if (result.enabled !== enabled) throw changed();
    },
    takeTaskWorkspace(taskId: string, key: string) {
      const choice = taskChoice;
      const connection = store.connection;
      if (
        !connection ||
        !choice ||
        choice.connection !== connection ||
        choice.taskId !== taskId ||
        choice.key !== key
      )
        return;
      taskChoice = undefined;
      return {
        path: choice.entry.path,
        object: choice.entry.object,
        revision: choice.revision,
        subject: permissionSubject(connection),
      };
    },
    notifyDisabled,
    submission(id: string, scene: string, manual: boolean, task: boolean) {
      if (!proxy || paths?.currentScene?.() !== scene) return;
      const active = task ? deviceTask(id) : proxy.submissions.get(id);
      if (!active || active.connection !== store.connection || active.scene !== scene) return;
      if (
        manual &&
        Array.from(proxy.submissions.values()).some(
          (other) =>
            other !== active && other.scene === scene && other.connection === store.connection,
        )
      )
        return;
      return active;
    },
    permissions: (signal: AbortSignal, task?: string) => devices(undefined, signal, task),
    saveAppGrant: (
      policy: DevicePermissions,
      submission: string,
      grant: AppScope & { rule: SiteRule },
      signal: AbortSignal,
    ) =>
      exclusive(async () => {
        signal.throwIfAborted();
        if (!proxy?.submissions.has(submission) && !deviceTask(submission)) throw changed();
        const old = policy.appGrants?.find((entry) => entry.key === grant.key);
        const change =
          old || grant.rule === 'ask'
            ? { kind: 'appRule' as const, key: grant.key, rule: grant.rule }
            : { kind: 'rememberApp' as const, submission, grant: { ...grant, rule: grant.rule } };
        return devices({ scope: policy.scope, revision: policy.revision, change }, signal);
      }),
    async systemCopy(
      id: string,
      capability: SystemFileSource,
      revision: number,
      path: string,
      signal: AbortSignal,
    ) {
      const result = await request(
        { action: 'systemCopy', id, revision, capability, path },
        signal,
      );
      return {
        name: result.name,
        mime: result.mime,
        bytes: Uint8Array.from(Buffer.from(result.data, 'base64')),
      };
    },
  };
}
