import { t } from '../../locales/plugins';
import { Service, type Context } from '@deepseek-ai/cordis';
import type { DshCommand } from '../../../shared/plugins/dsh';

type Command = DshCommand & { handler(input: { rawInput: string }): unknown };

/** Plugin commands execute locally; no synthetic Harness session or agent. */
export class LocalCommands extends Service {
  private entries = new Map<string, Command>();
  constructor(ctx: Context) {
    super(ctx, 'commands');
  }
  register(command: Command) {
    if (!/^[\w-]+$/.test(command.name) || typeof command.handler !== 'function')
      throw new Error(t('invalidCommand'));
    if (this.entries.has(command.name))
      throw new Error(t('duplicateCommand', { name: command.name }));
    this.entries.set(command.name, command);
    return this.ctx.effect(() => () => {
      this.entries.delete(command.name);
    });
  }
  list() {
    return [...this.entries.values()].map(({ name, description, input }) => ({
      name,
      description,
      input,
    }));
  }
  async execute(_sessionId: unknown, input: unknown, attachments: unknown = []) {
    if (typeof input !== 'string' || !Array.isArray(attachments) || attachments.length)
      throw new Error(t('commandTextRequired'));
    const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
    const command = match && this.entries.get(match[1]);
    if (!command) throw new Error(t('unknownCommand'));
    return command.handler({ rawInput: match?.[2] ?? '' });
  }
}
