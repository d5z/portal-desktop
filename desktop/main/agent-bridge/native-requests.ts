import type { NativeQuestion, NativeWait } from '../../shared/subagent/tasks';
import type { WorkQuestion } from '../../shared/work/domain';
import { AgentError } from './protocol';
import { t } from '../locales/subagent';

type Owner = { endpoint: string; itemId: string };
type Pending = {
  taskId: string;
  wait: NativeWait;
  input?: {
    owner: Owner;
    check: () => void;
    answers: Map<string, string>;
    submit?: (answers: Map<string, string>) => Promise<void>;
    resolve: (answers?: Map<string, string>) => void;
  };
};

/** The response resolver belongs to a single live RPC call. It is never persisted or replayed. */
export class NativeRequests {
  owner?: (taskId: string) => Promise<Owner | undefined>;
  private pending = new Set<Pending>();
  constructor(private changed: () => void) {}

  waiting(taskId: string, turnId?: string) {
    for (const row of this.pending)
      if (row.taskId === taskId && (!turnId || row.wait.turnId === turnId)) return row.wait;
  }

  private track(row: Pending, signal: AbortSignal) {
    const release = () => {
      signal.removeEventListener('abort', release);
      if (!this.pending.delete(row)) return;
      row.input?.resolve();
      this.changed();
    };
    this.pending.add(row);
    signal.addEventListener('abort', release, { once: true });
    this.changed();
    return release;
  }

  approval(taskId: string, turnId: string, id: string | number, signal: AbortSignal) {
    if (signal.aborted) return;
    return this.track(
      {
        taskId,
        wait: { kind: 'approval', turnId, requestId: String(id), since: Date.now() },
      },
      signal,
    );
  }

  async ask(
    taskId: string,
    turnId: string,
    id: string | number,
    questions: NativeQuestion[],
    signal: AbortSignal,
    check: () => void,
    submit?: (answers: Map<string, string>) => Promise<void>,
  ) {
    if (!questions.length || new Set(questions.map((q) => q.id)).size !== questions.length) return;
    const owner = await this.owner?.(taskId);
    if (!owner || signal.aborted) return;
    check();
    const wait: NativeWait = {
      kind: 'input',
      turnId,
      requestId: String(id),
      since: Date.now(),
      questions,
    };
    let release: () => void;
    return new Promise<Map<string, string> | undefined>((resolve) => {
      release = this.track(
        { taskId, wait, input: { owner, check, answers: new Map(), resolve, submit } },
        signal,
      );
    }).finally(() => release());
  }

  /** Validate under the Work ledger lock, then send only after the answer was saved. */
  prepareAnswer(
    endpoint: string,
    itemId: string,
    resume: NonNullable<WorkQuestion['resume']>,
    answer: string,
  ) {
    const native = resume.native!;
    const row = [...this.pending].find(
      ({ taskId, wait, input }) =>
        input?.owner.endpoint === endpoint &&
        input.owner.itemId === itemId &&
        taskId === resume.taskId &&
        wait.turnId === native.turnId &&
        wait.requestId === native.requestId,
    );
    const question = row?.wait.questions?.find((q) => q.id === native.questionId);
    if (!row?.input || !question) throw new AgentError(t('nativeRequestExpired'), 409);
    if (question.optionsOnly && !question.options.includes(answer))
      throw new AgentError(t('nativeOptionRequired'), 400);
    const input = row.input;
    input.check();
    return async () => {
      if (!this.pending.has(row)) return false;
      input.answers.set(question.id, answer);
      if (input.answers.size !== row.wait.questions!.length) return true;
      if (input.submit) {
        try {
          await input.submit(input.answers);
        } catch {
          input.resolve();
          return false;
        }
      }
      input.resolve(input.answers);
      return true;
    };
  }
}
