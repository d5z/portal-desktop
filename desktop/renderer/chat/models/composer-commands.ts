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
  cloud: ['云电脑', '电脑'],
  'computer-use': ['computer use', '本机操作'],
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
        id: 'cloud',
        label: t('useCloudComputer'),
        description: t('computerDescription'),
        aliases: commandAliases.cloud,
      },
      {
        id: 'computer-use',
        label: t('computerUse'),
        description: t('computerUseDescription'),
        aliases: commandAliases['computer-use'],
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

// i18n-data: Retired slash tokens only label earlier messages, in any locale.
const historyCommandIds = new Map<string, ComposerCommandId>([
  ['/computer', 'cloud'],
  ['/电脑操作', 'computer-use'],
]);

export function composerCommandSource(id: ComposerToolId) {
  return id === 'computer-use' ? '/computer use' : '/' + id;
}

export function leadingComposerToken(text: string) {
  return /^(\/computer[ \t]+use|\/[^\s/]+)(\s+|$)/iu.exec(text);
}

export function matchesComposerToken(
  command: { readonly id: string; readonly aliases: readonly string[] },
  token: string,
) {
  const name = token.toLowerCase().replace(/[ \t]+/g, ' ');
  return [command.id, ...command.aliases].some((alias) => '/' + alias.toLowerCase() === name);
}

/** Only leading, complete tokens are commands. Paths, prose and code stay literal. */
export function parseComposerCommands(
  text: string,
  source: 'draft' | 'history' | 'legacy-queue' = 'draft',
): {
  commands: ComposerCommandId[];
  rest: string;
  prefix: string;
} {
  const commands: ComposerCommandId[] = [];
  let rest = text.trimStart();
  let prefix = text.slice(0, text.length - rest.length);
  while (rest.startsWith('/')) {
    // In older queued messages, "use" always started the user's task text.
    const match =
      source === 'legacy-queue' ? /^(\/[^\s/]+)(\s+|$)/u.exec(rest) : leadingComposerToken(rest);
    if (!match) break;
    const id =
      (source !== 'draft' ? historyCommandIds.get(match[1].toLowerCase()) : undefined) ??
      composerCommands().find((command) => matchesComposerToken(command, match[1]))?.id;
    if (!id) break;
    if (!commands.includes(id)) commands.push(id);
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
  // A complete multi-word command can be submitted with no trailing space.
  const match = /^(.*?)\/(computer[ \t]+us?|[^\s/]*)$/isu.exec(text);
  if (!match || parseComposerCommands(match[1]).rest.trim()) return null;
  return match[2].toLowerCase().replace(/[ \t]+/g, ' ');
}

export function availableComposerCommands(
  desktop: boolean,
  feedback = false,
  computerUse = desktop,
) {
  const commands = composerCommands().filter(
    (command) =>
      (desktop || command.id !== 'work') &&
      ((desktop && computerUse) || command.id !== 'computer-use'),
  );
  return desktop && feedback ? [...commands, feedbackCommand()] : commands;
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

export function matchingComposerCommands(
  query: string,
  desktop = true,
  feedback = false,
  computerUse = desktop,
) {
  return availableComposerCommands(desktop, feedback, computerUse).filter((command) => {
    // The English cloud label also contains "computer".
    if (query === 'computer') return command.id === 'computer-use';
    return [command.id, command.label, ...command.aliases].some((value) =>
      value.toLowerCase().includes(query),
    );
  });
}

export function insertComposerCommand(text: string, id: ComposerToolId): string {
  const query = composerCommandQuery(text);
  const base = query === null ? text : text.slice(0, text.lastIndexOf('/'));
  if (id === 'feed')
    return feedbackCommandDraft(base) === undefined ? '/feed ' + base.trimStart() : base;
  const parsed = parseComposerCommands(base);
  if (parsed.commands.includes(id)) return base.trimEnd() + ' ';
  return `${parsed.prefix}${parsed.prefix && !/\s$/.test(parsed.prefix) ? ' ' : ''}${composerCommandSource(id)} ${parsed.rest}`;
}
