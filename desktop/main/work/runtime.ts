import { AgentUploads } from './agent-uploads';
import { WorkRequests } from './requests';
import type { SettingsStore } from '../app/settings';
import type { PortalSupervisor } from '../portal/supervisor';
import type { BackgroundPortal } from '../portal/background';
import { permissionSubject } from '../portal/service-record';
import { t } from '../locales/work';
import path from 'node:path';
import type { WorkResult } from '../../shared/work/domain';
import { WorkProjects, codexProjectAliases } from './projects';
import { WorkImports } from './imports';
import { WorkItems, type WorkData } from './items';
import { AgentError } from '../agent-bridge/protocol';
import { openBlockers } from './queries/tasks';
import type { WorkNetwork } from './network';
import type { RunSubmission } from './runs/requests';

export type WorkEndpoint = {
  subject?: string;
  connectionRevision?: string;
  approvalRevision?: string;
  switchingAccess?: boolean;
  directory: string;
  pid?: number;
  endpoint: string;
  workspace?: string;
};

// Connection selection and engine takeover are not atomic. Keep an unverified
// process out of reads, dispatch and callbacks until its launch owner matches.
export function currentWorkEndpoint(
  directory: string,
  store: Pick<SettingsStore, 'connection' | 'connectionRevision'> & {
    approvalRevision?: string;
    switchingAccess?: boolean;
    snapshotSettings: Pick<SettingsStore['snapshotSettings'], 'workspace'>;
  },
  portal: Pick<PortalSupervisor, 'state' | 'runningSubject'>,
  background: Pick<BackgroundPortal, 'installedService' | 'state'>,
): WorkEndpoint {
  const { connection, connectionRevision, snapshotSettings } = store;
  const endpoint = connection?.endpoint || '';
  const subject = connection ? permissionSubject(connection) : undefined;
  const { state } = portal;
  const service = background.installedService;
  const backgroundOwner =
    service &&
    service.root === state.runtimePath &&
    background.state.running &&
    background.state.pid === state.pid
      ? service.environment?.HEART_PORTAL_PERMISSION_SUBJECT
      : undefined;
  const owner = portal.runningSubject ?? backgroundOwner;
  const mismatch = state.pid && (!subject || owner !== subject || state.beingEndpoint !== endpoint);
  return {
    directory: state.runtimePath || directory,
    subject,
    workspace: snapshotSettings.workspace,
    connectionRevision,
    approvalRevision: store.approvalRevision,
    switchingAccess: store.switchingAccess,
    endpoint: mismatch ? '' : endpoint,
    pid: mismatch ? undefined : state.pid,
  };
}

export type RunVersions = Pick<WorkResult, 'planVersion' | 'goalRevision'>;
export type LaunchTransport = RunVersions & {
  submissionId?: string;
  submission?: RunSubmission;
  key?: string;
  deferCallback?: boolean;
  onCreated?: (nativeId: string) => Promise<void>;
  onRejected?: () => void;
  // Persist recovery before admission. Only the synchronous submit hook marks a possible side effect.
  onSubmit?: () => void;
  beforePortalSubmit?: (admission?: string) => Promise<void>;
};

// Work item dispatch includes the assembled plan and prerequisites.
export const workDispatchBytes = 16_000;

export function workErrorResponse(error: unknown, headers: Record<string, string>) {
  if (error instanceof AgentError)
    return new Response(error.body, {
      status: error.status,
      headers: { ...headers, 'Content-Type': error.contentType },
    });
  const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
  return Response.json(
    { error: missing ? t('continuationUnsupported') : t('workRequestFailed') },
    { status: missing ? 503 : 502, headers },
  );
}

/** Per-client stores and in-flight operations. Host callbacks are wired after construction. */
export class WorkState {
  readonly uploads = new AgentUploads();
  readonly projects: WorkProjects;
  readonly imports: WorkImports;
  readonly items: WorkItems;
  readonly answeringBlockers = new Set<string>();
  readonly startingItems = new Map<string, string | undefined>();
  readonly startingGroups = new Set<string>();
  readonly runRequests = new WorkRequests<Response>(() => t('runRequestConflict'));
  readonly resultJobs = new Map<string, Promise<void>>();
  readonly contexts = new Map<
    string,
    { endpoint: string; taskId: string; text: string; expires: number }
  >();

  checkRequest(endpoint: string, signal?: AbortSignal) {
    if (signal?.aborted || this.current().endpoint !== endpoint)
      throw new AgentError(t('cancelledOrChanged'), 409);
  }

  // Only for request-owned ledger edits. Receipts of a submitted execution
  // still belong to its original ledger after the caller disconnects.
  updateRequest<T>(endpoint: string, request: Request, edit: (data: WorkData) => T) {
    return this.items.update(endpoint, async (data) => {
      this.checkRequest(endpoint, request.signal);
      const result = await edit(data);
      this.checkRequest(endpoint, request.signal);
      return result;
    });
  }

  constructor(
    readonly host: WorkNetwork,
    readonly current: () => WorkEndpoint,
    readonly fetcher: typeof fetch,
    readonly projectDirectory: string,
    readonly subject?: string,
  ) {
    this.imports = new WorkImports(
      path.join(projectDirectory, 'imports'),
      async () => codexProjectAliases((await host.bridge?.snapshot())?.projects || []),
      async (ids) => {
        const available =
          (await host.bridge?.snapshot(ids))?.tasks.filter(
            (task) => !this.projects.isManagedDirectory(task.workdir || ''),
          ) || [];
        if (ids.some((id) => !available.some((task) => task.id === id)))
          throw new AgentError(t('importableSessionRequired'), 400);
      },
      subject,
    );
    this.items = new WorkItems(
      path.join(projectDirectory, 'items'),
      (endpoint, previous, current) => {
        host.onChanged?.(endpoint);
        if (!host.onBlockersChanged || (!previous.blockers?.length && !current.blockers?.length))
          return;
        const before = openBlockers(previous).map((row) => row.id);
        const after = openBlockers(current).map((row) => row.id);
        const added = after.some((id) => !before.includes(id));
        if (added || before.length !== after.length) host.onBlockersChanged(endpoint, added);
      },
      subject,
    );
    this.projects = new WorkProjects(
      projectDirectory,
      (endpoint) => host.onChanged?.(endpoint),
      (endpoint) => this.items.read(endpoint),
      () => current().workspace ?? path.dirname(projectDirectory),
      subject,
    );
  }
}
