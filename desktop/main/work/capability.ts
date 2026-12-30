import { workTool } from '../../shared/security';
import type { Capability, Effect } from '../capabilities/runtime';
import { t } from '../locales/work';
import { describeWorkChange, type LoadApprovalData } from './approval';
import { workCliCommand, workCommandPayload, workCommands } from './commands';
import { isChoiceGrant } from './delegation';

type WorkHandler = (
  command: string,
  signal: AbortSignal,
  sceneId?: string,
  input?: Record<string, unknown>,
) => Promise<string>;

// Commands outside the Work HTTP method table are local domain operations.
const local: Record<string, { effect: Effect; interactive?: boolean; scheduling?: true }> = {
  '': { effect: 'read' },
  sessions: { effect: 'read' },
  contacts: { effect: 'read' },
  results: { effect: 'read' },
  result: { effect: 'read' },
  'recent-artifacts': { effect: 'read' },
  directory: { effect: 'read' },
  plan: { effect: 'discover' },
  help: { effect: 'discover' },
  '--help': { effect: 'discover' },
  goal: { effect: 'read' },
  goals: { effect: 'read' },
  project: { effect: 'read' },
  projects: { effect: 'read' },
  'create-status': { effect: 'read' },
  'request-status': { effect: 'read', scheduling: true },
  models: { effect: 'read' },
  context: { effect: 'read' },
  share: { effect: 'read' },
  agents: { effect: 'read' },
  'delivery-file': { effect: 'read', interactive: true },
  'reveal-file': { effect: 'write', interactive: true },
  'add-project': { effect: 'write', interactive: true },
  'attach-directory': { effect: 'write', interactive: true },
  'start-with-files': { effect: 'execute', interactive: true },
  'send-with-files': { effect: 'execute', interactive: true },
  'steer-with-files': { effect: 'execute', interactive: true },
  'open-codex': { effect: 'execute' },
};

export function workCapability(
  run: WorkHandler,
  mentionsWorkItem?: (endpoint: string, sceneId: string, itemId: string) => boolean,
  loadApprovalData?: LoadApprovalData,
): Capability {
  return {
    name: 'work',
    tool: workTool,
    description:
      'Use portal_work {} for goals, projects, tasks, execution and delivery. Reuse the existing task and session for follow-ups.',
    prepare(call, context) {
      const raw = call.command?.trim();
      let parsed;
      if (raw === undefined) parsed = workCliCommand(call, true);
      else if (raw === 'cli' || raw.startsWith('cli ')) parsed = workCliCommand(raw.slice(3));
      else if (raw.startsWith('tool ')) parsed = workCliCommand(raw.slice(5), true);
      else if (raw.startsWith('answer '))
        parsed = {
          command: 'answer',
          operation: undefined,
          workInput: workCommandPayload(raw.slice(7)),
        };
      else if (raw.startsWith('add-project ')) {
        const input = workCommandPayload(raw.slice('add-project '.length));
        parsed = workCliCommand({ operation: 'project.add', input }, true);
      } else parsed = { command: raw, operation: undefined, workInput: undefined };
      if ('help' in parsed) return parsed;
      const { command, workInput } = parsed;
      const key = command.split(/\s+/, 1)[0];
      const method = Object.hasOwn(workCommands(), key) ? workCommands()[key] : undefined;
      const action = Object.hasOwn(local, key) ? local[key] : undefined;
      const effect =
        action?.effect ??
        (method?.execute || (key === 'answer' && isChoiceGrant(workInput?.id))
          ? 'execute'
          : method?.method === 'DELETE'
            ? 'destructive'
            : method?.method === 'GET'
              ? 'read'
              : 'write');
      const businessConfirmation =
        !!method?.confirm ||
        key === 'attach-directory' ||
        (key === 'add-project' && workInput?.directory !== undefined);
      let readApproval;
      if (key === 'read-item' && typeof workInput?.item_id === 'string') {
        const { item_id, section } = workInput;
        readApproval = {
          itemId: item_id,
          message:
            section === 'requirements'
              ? t('allowReadRequirements')
              : section
                ? t('allowReadSubtasks')
                : t('allowReadTaskSummary'),
          requested:
            Object.keys(workInput).length === 1 &&
            context?.caller === 'heart' &&
            !context.taskId &&
            !!context.sceneId &&
            mentionsWorkItem?.(context.endpoint, context.sceneId, item_id),
        };
      }
      return {
        operation: parsed.operation ?? (key || 'overview'),
        effect,
        readApproval,
        describeChange:
          workInput && context && (effect === 'write' || effect === 'execute')
            ? () => describeWorkChange(key, workInput, context.endpoint, loadApprovalData)
            : undefined,
        // Only a validated dispatch failure has the source-scene and receipt checks.
        scheduling:
          method?.scheduling ||
          action?.scheduling ||
          (key === 'decline' && !!workInput?.dispatch_id && !!workInput.error),
        businessConfirmation,
        input: workInput ?? command,
        timeout: method?.confirm || action?.interactive ? 'interactive' : undefined,
        timeoutMessage: key === 'create' ? t('createTaskTimeout') : undefined,
        execute: ({ signal, sceneId }) => run(command, signal, sceneId, workInput),
      };
    },
  };
}
