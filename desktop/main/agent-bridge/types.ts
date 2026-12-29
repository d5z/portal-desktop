import type { ManagedCLI } from './managed-cli';
import type { NativeRequests } from './native-requests';
import type { ApprovalPrompt } from '../chat/tool-approval';
import type { PermissionMode } from '../../shared/security';
import type { SceneTask, SubagentStep, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkModelGroup, WorkProject } from '../../shared/work/types';
import type { WorkModelSelection } from '../../shared/work/domain';
import type {
  ExecutorPermission,
  WorkRunPolicy,
  WorkAgentDescriptor,
  WorkAgentRuntime,
} from '../../shared/work/executor';

export type AgentDescriptor = WorkAgentDescriptor;
export interface AgentSnapshot {
  projects: WorkProject[];
  tasks: SceneTask[];
}
export type AgentTurn = ({ turnId: string } | { requestId: string }) & {
  runPolicy?: WorkRunPolicy;
};
/** A string replays that turn, including its files. An answer only binds the predecessor. */
export type AgentTurnTarget = string | { inputTurnId: string };
export type AdmitTurn = () => Promise<void> | void;
export type AgentSessionLaunch =
  { kind: 'codex'; threadId: string } | { kind: 'work'; detail?: SubagentTaskDetail };
/** Temporary uploads are available until start or send returns. */
export interface AgentFile {
  name: string;
  filename: string;
  mediaType?: string;
  size: number;
  sha256: string;
}
export interface AgentCliTurn {
  program: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  existingId?: string;
  message: string;
  onSession(id: string): Promise<void>;
  steps: SubagentStep[];
}
export interface AgentNativeLifecycle {
  checkRequest(): void;
  created(nativeId: string): Promise<void>;
  turn(
    nativeId: string,
    submit: (deliveryDirectory?: string) => Promise<{ response: Response; receipt?: AgentTurn }>,
  ): Promise<Response>;
}
/** Native IDs are adapter-owned; the bridge only namespaces them and routes operations. */
export interface AgentAdapter {
  nativeRequests?: NativeRequests;
  readonly supportsTurnTarget?: boolean;
  /** Calls admit after its own preflight, immediately before sending the turn. */
  readonly admitsTurn?: boolean;
  readonly localHistory?: boolean;
  readonly cli?: ManagedCLI;
  readonly permissionOptions?: readonly ExecutorPermission[];
  permission?: () => ExecutorPermission;
  permissionMode?: () => PermissionMode;
  allowExec?: () => boolean;
  executionEnabled?: () => boolean;
  confirmApproval?: (request: ApprovalPrompt, followsPortal: boolean) => Promise<boolean>;
  readonly id: string;
  readonly name: string;
  status(): Promise<AgentDescriptor>;
  models?(signal: AbortSignal): Promise<WorkModelGroup[]>;
  probe?(): Promise<WorkAgentRuntime | void>;
  list(selectedIds?: Set<string>): Promise<AgentSnapshot>;
  /** Explicit import inventory for agents whose regular list reads only selected sessions. */
  discover?(): Promise<AgentSnapshot>;
  /** Read known sessions without discovering projects or unrelated history. */
  selectedTasks?(ids: Set<string>): Promise<SceneTask[]>;
  read(id: string): Promise<SubagentTaskDetail>;
  nativeSessionLaunch?(id: string): Promise<AgentSessionLaunch>;
  reconcileDetached?(id: string): Promise<SubagentTaskDetail | undefined>;
  start(
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    onCreated?: (nativeId: string, policy?: WorkRunPolicy) => Promise<void>,
    managedWorkspace?: boolean,
    files?: AgentFile[],
  ): Promise<string>;
  send(
    id: string,
    message: string,
    target?: AgentTurnTarget,
    files?: AgentFile[],
    admit?: AdmitTurn,
  ): Promise<AgentTurn | void>;
  steer?(id: string, message: string, expectedTurnId: string): Promise<void>;
  cancel(id: string): Promise<void>;
  connect?(): Promise<void>;
  native?(request: Request, lifecycle: AgentNativeLifecycle): Promise<Response>;
  close(): void;
}
