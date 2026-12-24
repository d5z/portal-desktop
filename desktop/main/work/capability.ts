import type { Capability, Effect, ExecutionContext } from '../capabilities/runtime';
import { t } from '../locales/work';
import { workCliCommand, workCommandPayload, workCommands } from './commands';

type WorkHandler = (
  command: string,
  signal: AbortSignal,
  sceneId?: string,
  input?: Record<string, unknown>,
  submission?: ExecutionContext['submission'],
  waitForApproval?: ExecutionContext['waitForApproval'],
  fullAccess?: boolean,
) => Promise<string>;

// Commands outside the Work HTTP method table are local domain operations.
const local: Record<string, { effect: Effect; interactive?: boolean }> = {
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
  'request-status': { effect: 'read' },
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

export function workCapability(run: WorkHandler): Capability {
  return {
    name: 'work',
    tool: 'portal_work',
    description:
      'Use portal_work {} for goals, projects, tasks, execution and delivery. Reuse the existing task and session for follow-ups.',
    prepare(call) {
      const raw = call.command?.trim();
      let parsed;
      if (raw === undefined) parsed = workCliCommand(call, true);
      else if (raw === 'cli' || raw.startsWith('cli ')) parsed = workCliCommand(raw.slice(3));
      else if (raw.startsWith('tool ')) parsed = workCliCommand(raw.slice(5), true);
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
        (method?.execute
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
      return {
        operation: parsed.operation ?? (key || 'overview'),
        effect,
        businessConfirmation,
        input: workInput ?? command,
        timeout: method?.confirm || action?.interactive ? 'interactive' : undefined,
        timeoutMessage: key === 'create' ? t('createTaskTimeout') : undefined,
        execute: ({ signal, sceneId, submission, waitForApproval, fullAccess }) =>
          run(
            command,
            signal,
            sceneId,
            workInput,
            effect === 'discover' ? undefined : submission,
            waitForApproval,
            fullAccess && (effect === 'write' || effect === 'execute') && !businessConfirmation,
          ),
      };
    },
  };
}
