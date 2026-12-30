import { marked } from 'marked';
import { TOWN_ENABLED } from '../environment';
import { validTownIdentity } from '../town/identity';
import { workStages, type WorkStage } from './domain';
import {
  isWorkProjectId,
  workGoalId,
  workItemId,
  workRequestId,
  workResultId,
  workSessionId,
} from './location';

type WorkDraftAction =
  | { kind: 'read' | 'project' | 'plan' | 'continue' }
  | { kind: 'run' | 'result' | 'accept' | 'assign' | 'share'; value: string }
  | { kind: 'stage'; value: WorkStage };

export function workMentionMarkdown(label: string, href: string) {
  return `[${label.replace(/[\r\n]+/g, ' ').replace(/[\\[\]`*_~!<&]/g, '\\$&')}](${href})`;
}

export function workDraftLink(
  title: string,
  id: string,
  action: WorkDraftAction = { kind: 'read' },
) {
  const scope =
    'value' in action ? `${action.kind}=${encodeURIComponent(action.value)}` : action.kind;
  return workMentionMarkdown(`@${title.slice(0, 200)}`, `beings://work/${id}#${scope}`);
}

export function workDraftReference(raw: string): (WorkDraftAction & { id: string }) | undefined {
  const link =
    /^beings:\/\/work\/([a-zA-Z0-9_-]{1,180})#(read|project|plan|continue|run|result|accept|assign|share|stage)(?:=([a-zA-Z0-9_:%-]{1,960}))?$/.exec(
      raw,
    );
  if (!link) return;
  const [, id, kind, encoded] = link;
  if (kind === 'project' && !encoded && isWorkProjectId(id)) return { id, kind };
  const item = workItemId.test(id);
  const session = workSessionId.test(id);
  const goal = workGoalId.test(id);
  if ((kind === 'plan' || kind === 'continue') && !encoded && (item || goal)) return { id, kind };
  if (kind === 'read' && !encoded && (item || session || goal)) return { id, kind };
  if (kind === 'run' && item && encoded && workRequestId.test(encoded))
    return { id, kind, value: encoded };
  if (kind === 'stage' && item && encoded && Object.hasOwn(workStages, encoded))
    return { id, kind, value: encoded as WorkStage };
  if (
    TOWN_ENABLED &&
    (kind === 'assign' || kind === 'share') &&
    item &&
    encoded?.startsWith('t_') &&
    validTownIdentity(encoded)
  )
    return { id, kind, value: encoded };
  if (((kind === 'result' && (item || session)) || (kind === 'accept' && item)) && encoded) {
    const resultId = encoded.replace(/%3A/gi, ':');
    if (workResultId.test(resultId)) return { id, kind, value: resultId };
  }
}

export function composerWorkReferences(text: string) {
  const links = new Map<string, string>();
  if (text.includes('beings://work/')) {
    for (const block of marked.lexer(text)) {
      if (block.type !== 'paragraph' || !block.tokens) continue;
      void marked.walkTokens(block.tokens, (token) => {
        if (token.type === 'link' && token.text.startsWith('@')) links.set(token.href, token.text);
      });
    }
  }
  return Array.from(links).flatMap(([href, label]) => {
    const ref = workDraftReference(href);
    return ref ? [{ ...ref, markdown: workMentionMarkdown(label, href) }] : [];
  });
}
