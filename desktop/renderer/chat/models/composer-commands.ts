import { localized } from '../../../shared/i18n';
import { t as commonText } from '../../shared/locales/common';
import { t } from '../../locales/chat-runtime';
import { messages as feedbackMessages, t as feedbackText } from '../../locales/feedback';

// i18n-data: Slash commands in saved drafts and chat history must parse in every language.
const commandAliases = {
  feed: ['反馈', '问题反馈'],
  connector: ['应用', '连接器'],
  work: ['事项', '工作', '项目', '任务'],
  scene: ['对话', '场景', '对话场景'],
  image: ['出图', '图片', 'imagegen'],
  ui: ['智能UI', '智能ui', '界面'],
  doc: ['文档', 'html', 'md', 'markdown', 'document'],
  computer: ['云电脑', '电脑', 'cloud'],
  subagent: ['子代理', 'agent'],
} as const;

export const composerCommands = localized(
  () =>
    [
      {
        id: 'connector',
        label: t('connectors'),
        description: t('connectorDescription'),
        aliases: commandAliases.connector,
      },
      {
        id: 'work',
        label: t('work'),
        description: t('describeTheOutcomeBeingWillPlan'),
        aliases: commandAliases.work,
      },
      {
        id: 'scene',
        label: t('conversations'),
        description: t('findOrSwitchConversationsCreateRename'),
        aliases: commandAliases.scene,
      },
      {
        id: 'image',
        label: t('generateImage'),
        description: t('imageDescription'),
        aliases: commandAliases.image,
      },
      {
        id: 'ui',
        label: t('intelligentUi'),
        description: t('createOrEditAnInteractiveInterface'),
        aliases: commandAliases.ui,
      },
      {
        id: 'doc',
        label: t('createDocument'),
        description: t('createAnHtmlPageOrMarkdown'),
        aliases: commandAliases.doc,
      },
      {
        id: 'computer',
        label: t('useCloudComputer'),
        description: t('computerDescription'),
        aliases: commandAliases.computer,
      },
      {
        id: 'subagent',
        label: 'Subagent',
        description: t('delegateTasksToSubagentsAndSummarize'),
        aliases: commandAliases.subagent,
      },
    ] as const,
);
export type ComposerCommand = ReturnType<typeof composerCommands>[number];
export type ComposerCommandId = ComposerCommand['id'];
export type ComposerToolId = ComposerCommandId | 'feed';

function findCommand(token: string) {
  return composerCommands().find((command) =>
    [command.id, ...command.aliases].some((name) => name.toLowerCase() === token.toLowerCase()),
  );
}

/** Only leading, complete tokens are commands. Paths, prose and code stay literal. */
export function parseComposerCommands(text: string): {
  commands: ComposerCommandId[];
  rest: string;
  prefix: string;
} {
  const commands: ComposerCommandId[] = [];
  let rest = text.trimStart();
  let prefix = text.slice(0, text.length - rest.length);
  while (rest.startsWith('/')) {
    const match = /^\/([^\s/]+)(\s+|$)/u.exec(rest);
    const command = match && findCommand(match[1]);
    if (!match || !command) break;
    if (!commands.includes(command.id)) commands.push(command.id);
    prefix += match[0];
    rest = rest.slice(match[0].length);
  }
  return { commands, rest, prefix };
}

export function appendComposerDraft(previous: string, addition: string) {
  if (!previous.trim()) return addition;
  const original = previous.trimEnd();
  if (!addition.startsWith('/work ')) return original + '\n\n' + addition;
  const prefix = parseComposerCommands(original).commands.includes('work') ? '' : '/work ';
  return prefix + original + '\n\n' + addition.slice('/work '.length);
}

export function composerCommandQuery(text: string): string | null {
  // The final token remains a query until a space commits it.
  const match = /^(.*?)\/([^\s/]*)$/su.exec(text);
  if (!match || parseComposerCommands(match[1]).rest.trim()) return null;
  return match[2].toLowerCase();
}

export function availableComposerCommands(desktop: boolean, feedback = false) {
  const commands = composerCommands();
  if (!desktop) return commands.filter((command) => command.id !== 'work');
  return feedback ? [...commands, feedbackCommand()] : commands;
}

// Feedback consumes the whole description, including any other slash tokens.
const feedbackCommand = localized(
  () =>
    ({
      id: 'feed',
      label: commonText('feedback'),
      description: feedbackText('commandHint'),
      aliases: commandAliases.feed,
    }) as const,
);

export function feedbackCommandDraft(text: string) {
  const match = /^\s*\/([^\s/]+)(?:\s+|$)/u.exec(text);
  if (!match) return;
  const command = feedbackCommand();
  if (![command.id, ...command.aliases].some((name) => name === match[1].toLowerCase())) return;
  const notes = text.slice(match[0].length);
  return Object.values(feedbackMessages.draftRequest).some((request) => notes === request)
    ? ''
    : notes;
}

export function matchingComposerCommands(query: string, desktop = true, feedback = false) {
  return availableComposerCommands(desktop, feedback).filter((command) =>
    [command.id, command.label, ...command.aliases].some((value) =>
      value.toLowerCase().includes(query),
    ),
  );
}

export function insertComposerCommand(text: string, id: ComposerToolId): string {
  const query = composerCommandQuery(text);
  const base = query === null ? text : text.slice(0, text.lastIndexOf('/'));
  if (id === 'feed')
    return feedbackCommandDraft(base) === undefined ? '/feed ' + base.trimStart() : base;
  const parsed = parseComposerCommands(base);
  if (parsed.commands.includes(id)) return base.trimEnd() + ' ';
  return `${parsed.prefix}${parsed.prefix && !/\s$/.test(parsed.prefix) ? ' ' : ''}/${id} ${parsed.rest}`;
}
