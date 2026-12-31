import type { DeliveryArchive } from './deliveries';
import { AgentUploads } from './agent-uploads';
import { WorkRequests } from './requests';
import { t } from '../locales/work';
import path from 'node:path';
import { shouldPromptWorkBlocker, type WorkResult } from '../../shared/work/domain';
import { WorkProjects, codexProjectAliases } from './projects';
import { WorkImports } from './imports';
import { WorkItems, type WorkData } from './items';
import { AgentError, TurnNotSubmitted } from '../agent-bridge/protocol';
import { openBlockers } from './queries/tasks';
import { choiceTarget, type ChoiceGrant } from './delegation';
import type { WorkNetwork } from './network';
import type { RunSubmission } from './runs/requests';

export type WorkEndpoint = {
  directory: string;
  workspace?: string;
  pid?: number;
  endpoint: string;
};
export type RunVersions = Pick<WorkResult, 'planVersion' | 'goalRevision' | 'deliveryDirectory'>;
export type LaunchTransport = RunVersions & {
  submission?: RunSubmission;
  key?: string;
  deferCallback?: boolean;
  onCreated?: (nativeId: string) => Promise<void>;
  onRejected?: () => void;
  onPortalSend?: (admission?: string) => Promise<void>;
};

// Work item dispatch includes the assembled plan and prerequisites.
export const workDispatchBytes = 16_000;

export function workErrorResponse(error: unknown, headers: Record<string, string>) {
  if (error instanceof TurnNotSubmitted) error = error.cause;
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
  readonly choiceGrants = new Map<string, ChoiceGrant>();
  readonly startingItems = new Map<string, { id: string; answersLocked: boolean } | undefined>();
  readonly startingGroups = new Set<string>();
  readonly runRequests = new WorkRequests<Response>(() => t('runRequestConflict'));
  readonly resultJobs = new Map<string, Promise<void>>();
  runActivity?: { endpoint: string; tasks: Map<string, { revision: string; at: number }> };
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
  updateRequest<T>(
    endpoint: string,
    request: Request,
    edit: (data: WorkData) => T,
    archive?: DeliveryArchive,
  ) {
    return this.items.update(
      endpoint,
      async (data) => {
        this.checkRequest(endpoint, request.signal);
        const result = await edit(data);
        this.checkRequest(endpoint, request.signal);
        return result;
      },
      true,
      archive,
    );
  }

  constructor(
    readonly host: WorkNetwork,
    readonly current: () => WorkEndpoint,
    readonly fetcher: typeof fetch,
    readonly projectDirectory: string,
  ) {
    this.imports = new WorkImports(
      path.join(projectDirectory, 'imports'),
      async () => codexProjectAliases((await host.bridge?.snapshot())?.projects || []),
      async (ids) => {
        const available =
          (await host.bridge?.snapshot(ids, { discover: true }))?.tasks.filter(
            (task) => !this.projects.isManagedDirectory(task.workdir || ''),
          ) || [];
        if (ids.some((id) => !available.some((task) => task.id === id)))
          throw new AgentError(t('importableSessionRequired'), 400);
      },
    );
    this.items = new WorkItems(
      path.join(projectDirectory, 'items'),
      (endpoint, previous, current) => {
        for (const [id, grant] of this.choiceGrants) {
          if (grant.endpoint !== endpoint) continue;
          const item = current.items.find((row) => row.id === grant.itemId);
          if (
            !item ||
            choiceTarget(this, current, item, grant.questionId)?.sceneId !== grant.sceneId
          )
            this.choiceGrants.delete(id);
        }
        if (host.onAccessTaskEnded) {
          const active = new Set(
            current.items
              .filter((item) => item.stage !== 'done' && item.stage !== 'cancelled')
              .map((item) => item.id),
          );
          for (const item of previous.items)
            if (item.stage !== 'done' && item.stage !== 'cancelled' && !active.has(item.id))
              host.onAccessTaskEnded(endpoint, item.id);
        }
        host.onChanged?.(endpoint);
        if (!previous.blockers?.length && !current.blockers?.length) return;
        const before = openBlockers(previous);
        const after = openBlockers(current);
        const previousById = new Map(before.map((row) => [row.id, row]));
        const added = after.filter((row) => !previousById.has(row.id));
        // A failure updates the in-app dialog without taking focus. Otherwise the
        // next background failure in a separate commit looks like foreground work.
        let showWindow = false;
        for (const blocker of added) {
          const { itemId, launchId } = blocker;
          if (itemId && launchId && !blocker.checkOnly) {
            // Only a confirmed rejection of the automatic backup ends the switch.
            const launch = current.items.find((row) => row.id === itemId)?.launches?.at(-1);
            if (launch?.replaces && launch.id === launchId && launch.status === 'failed') {
              if (
                !before.some(
                  (row) => row.itemId === itemId && row.launchId === launchId && !row.checkOnly,
                )
              )
                host.onRunFailed?.(endpoint, blocker.sceneId, {
                  itemId,
                  launchId,
                  blockerId: blocker.id,
                });
              continue;
            }
          }
          const id = blocker.inputTurnId ?? blocker.taskId;
          const result = id && current.results.find((row) => row.id === id);
          if (result && result.status !== 'done' && result.status !== 'cancelled') {
            // Rebinding a fast result to its owner can replace the blocker.
            if (!previous.results.some((row) => row.id === id))
              host.onRunFailed?.(endpoint, result.sceneId, {
                taskId: result.taskId,
                resultId: result.id,
              });
          } else if (shouldPromptWorkBlocker(blocker)) showWindow = true;
        }
        // Late activity can clarify an open decision without creating a new one.
        if (
          before.length !== after.length ||
          after.some((row) => {
            const old = previousById.get(row.id);
            return !old || old.reason !== row.reason || old.sizeFailure !== row.sizeFailure;
          })
        )
          host.onBlockersChanged?.(endpoint, showWindow);
      },
    );
    this.projects = new WorkProjects(
      projectDirectory,
      (endpoint) => host.onChanged?.(endpoint),
      (endpoint) => this.items.read(endpoint),
      () => current().workspace ?? path.dirname(projectDirectory),
    );
  }
}
