import { Ajv, type SchemaObject } from 'ajv';
import type {
  CapabilityArguments,
  CapabilityCall,
  CapabilityReceipt,
} from '../../shared/capabilities/types';

export interface InvocationContext {
  readonly endpoint: string;
  readonly sceneId?: string;
  readonly taskId?: string;
  readonly submission?: {
    id: string;
    summary: string;
    manual: boolean;
    completion?: { taskId: string; subject: string };
  };
  readonly generation: number;
  readonly signal: AbortSignal;
  readonly caller: 'heart' | 'subagent';
}

// A domain that supplies its own confirmation UI may skip it only when the
// trusted policy has explicitly granted full access for this invocation.
export type ExecutionContext = InvocationContext & {
  readonly fullAccess: boolean;
  waitForApproval<T>(answer: Promise<T>): Promise<T>;
};

export type Effect = 'discover' | 'read' | 'write' | 'execute' | 'destructive';
export interface Invocation {
  operation: string;
  effect: Effect;
  input?: unknown;
  businessConfirmation?: boolean | 'domain';
  timeout?: number | 'interactive';
  timeoutMessage?: string;
  execute(context: ExecutionContext): Promise<string>;
}
export interface Capability {
  name: string;
  description: string;
  tool?: string;
  audience?: readonly InvocationContext['caller'][];
  prepare(call: CapabilityArguments & { command?: string }): Invocation | { help: string };
}
export interface CapabilityPlan {
  capability: string;
  tool: string;
  operation: string;
  effect: Effect;
  input?: unknown;
  businessConfirmation: boolean | 'domain';
  allowExec: boolean;
  supervised: boolean;
}

type Operation = Pick<Invocation, 'effect' | 'timeout' | 'businessConfirmation'> & {
  description: string;
  inputSchema: SchemaObject;
  example?: Record<string, unknown>;
  idField?: string;
  requiresExecution?(input: Record<string, unknown>): boolean;
  execute(
    input: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<string | CapabilityReceipt>;
};
const validator = new Ajv({ ownProperties: true });

function invalid(error: string, capability: string, operation?: string, message?: string) {
  return new Error(
    JSON.stringify({
      error,
      message,
      retryable: false,
      suggested_call: { capability, operation: operation && operation + '.help' },
    }),
  );
}

/** Compile only host-owned schemas. The same definitions drive help and invocation. */
export function defineCapability(
  spec: Omit<Capability, 'prepare'> & {
    operations: Record<string, Operation>;
    parseCommand?(command: string): CapabilityArguments;
  },
): Capability {
  const methods = new Map(
    Object.entries(spec.operations).map(([name, action]) => {
      if (!/^[a-z]+\.[a-z]+(?:-[a-z]+)*$/.test(name) || name.endsWith('.help'))
        throw new Error('Invalid capability operation: ' + name);
      return [name, { action, validate: validator.compile(action.inputSchema) }] as const;
    }),
  );
  return {
    name: spec.name,
    description: spec.description,
    audience: spec.audience,
    tool: spec.tool,
    prepare(call) {
      if (call.command !== undefined) {
        if (!spec.parseCommand) throw invalid('unknown_operation', spec.name);
        call = spec.parseCommand(call.command);
      }
      const operation = call.operation ?? '';
      const help = operation.endsWith('.help');
      const key = help ? operation.slice(0, -5) : operation;
      const method = methods.get(key);
      if (!operation.includes('.') || help) {
        const actions = Array.from(methods)
          .filter(([name]) => !key || (help ? name === key : name.startsWith(key + '.')))
          .map(([name, { action }]) => ({
            operation: name,
            description: action.description,
            effect: action.effect,
            required: action.inputSchema.required ?? [],
            ...(help
              ? {
                  inputSchema: action.inputSchema,
                  toolExample: {
                    capability: spec.name,
                    operation: name,
                    input: action.example ?? {},
                  },
                }
              : {}),
          }));
        if (!actions.length) throw invalid('unknown_operation', spec.name);
        return { help: JSON.stringify({ capability: spec.name, actions }) };
      }
      if (!method) throw invalid('unknown_operation', spec.name);
      const { action, validate } = method;
      if (call.id && !action.idField)
        throw invalid('invalid_parameter', spec.name, key, 'Use input');
      const input = call.id && action.idField ? { [action.idField]: call.id } : (call.input ?? {});
      if (!validate(input))
        throw invalid('invalid_parameter', spec.name, key, validator.errorsText(validate.errors));
      return {
        operation,
        input,
        effect: action.requiresExecution?.(input) ? 'execute' : action.effect,
        timeout: action.timeout,
        businessConfirmation: action.businessConfirmation,
        execute: async (context) => {
          const result = await action.execute(input, context);
          return typeof result === 'string' ? result : JSON.stringify(result);
        },
      };
    },
  };
}

export class ClientCapabilityRuntime {
  private readonly registry = new Map<string, Capability>();
  constructor(
    capabilities: Capability[],
    private readonly authorize: (
      context: InvocationContext,
      plan: CapabilityPlan,
    ) => Promise<void | 'full-access'>,
  ) {
    for (const capability of capabilities) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(capability.name) || this.registry.has(capability.name))
        throw new Error('Invalid or duplicate capability: ' + capability.name);
      this.registry.set(capability.name, capability);
    }
  }
  has(name: string) {
    return this.registry.has(name);
  }
  async invoke(call: CapabilityCall, context: InvocationContext) {
    const visible = (capability: Capability) =>
      capability.audience?.includes(context.caller) ?? context.caller === 'heart';
    context.signal.throwIfAborted();
    if (call.capability === undefined) {
      const available = Array.from(this.registry.values()).filter(visible);
      return JSON.stringify({
        capabilities: available.map((c) => c.name),
        tools: Object.fromEntries(available.map((c) => [c.name, c.tool ?? 'portal_client'])),
        services: Object.fromEntries(available.map((c) => [c.name, c.description])),
        usage:
          'Follow tools[capability]. For portal_client use {capability} for actions, {capability, operation:"group.action.help"} for inputSchema and toolExample, then {capability, operation:"group.action", input:{...}}.' +
          (context.caller === 'heart' && available.some((c) => c.name === 'computer')
            ? ' If only portal_client is exposed, use capability=computer with the same computer.* operations.'
            : ''),
      });
    }
    const provider = this.registry.get(call.capability);
    if (!provider || !visible(provider))
      throw new Error(JSON.stringify({ error: 'unknown_capability', suggested_call: {} }));
    const { operation: requested, input: parameters, id, command } = call;
    const invocation = provider.prepare({ operation: requested, input: parameters, id, command });
    if ('help' in invocation) return invocation.help;
    const { operation, effect, input, businessConfirmation = false, timeout = 8000 } = invocation;
    const cancellation = new AbortController();
    const signal = AbortSignal.any([context.signal, cancellation.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Register before dispatch so a handler finishing during abort cannot win the race.
    const stopped = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const run = async () => {
      const decision = await this.authorize(context, {
        capability: provider.name,
        tool: provider.tool ?? 'portal_client',
        operation,
        effect,
        input,
        businessConfirmation,
        allowExec: call.allowExec,
        supervised: call.supervised,
      });
      signal.throwIfAborted();
      // A domain can ask for approval during execution. Only charge active work
      // against the original budget. Cancellation remains live while the card is open.
      let remaining = timeout;
      let started: number;
      const resume = () => {
        if (remaining === 'interactive' || signal.aborted) return;
        started = performance.now();
        timer = setTimeout(() => {
          cancellation.abort(
            new Error(
              invocation.timeoutMessage ??
                JSON.stringify({
                  error: 'timeout',
                  operation,
                  status: effect === 'read' ? 'failed' : 'unknown',
                  retryable: effect === 'read',
                }),
            ),
          );
        }, remaining);
      };
      resume();
      return invocation.execute({
        ...context,
        signal,
        fullAccess: decision === 'full-access',
        async waitForApproval(answer) {
          if (remaining === 'interactive' || !timer) return answer;
          clearTimeout(timer);
          timer = undefined;
          remaining -= performance.now() - started;
          try {
            return await answer;
          } finally {
            resume();
          }
        },
      });
    };
    try {
      return await Promise.race([stopped, run()]);
    } finally {
      clearTimeout(timer);
      cancellation.abort();
    }
  }
}
