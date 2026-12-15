import { marked } from 'marked';
import { localFileReference } from '../../../shared/files/local';
import { t as workText } from '../../../shared/locales/work';
import {
  workDirectoryKey,
  workRunRoot,
  type WorkExecutionVersion,
  type WorkItem,
  type WorkResult,
} from '../../../shared/work/domain';
import { t } from '../../locales/work';

// A location in a receipt is a hint for the same session, never permission to read or archive it.
function reportedLocations(summary: string) {
  const paths = new Set<string>();
  const record = (path?: string) => {
    if (path && /^(?:~?\/(?!\/)|[a-z]:[\\/])[^<>"|?*`\x00-\x1f\x7f]+$/i.test(path)) paths.add(path);
  };
  marked.walkTokens(marked.lexer(summary), (token) => {
    // Links and inline code can name a directory, without a file extension.
    if (token.type === 'link') record(localFileReference(token.href, true) || token.href);
    if (token.type === 'codespan') record(localFileReference(token.text) || token.text);
    if (token.type === 'text')
      for (const line of token.text.split('\n')) {
        const value = line.trim().replace(/^[^/\\]+(?:：\s*|:\s+)(?=~?\/|[a-z]:[\\/])/i, '');
        // A standalone absolute directory can also be the only location in the receipt.
        const directory = /(?:目录|路径|folder|directory|path|location)\s*[:：]/i.test(line);
        record(
          localFileReference(value) ||
            (directory || /^[^\s，。；]+$/.test(value) ? value : undefined),
        );
      }
  });
  return [...paths];
}

export function missingReworkFeedback(draft: string) {
  const receipt = workText('reworkReceipt');
  const index = draft.lastIndexOf(receipt);
  if (index === -1) return false;
  // TipTap serializes consecutive empty paragraphs as &nbsp;.
  const feedback = draft
    .slice(index + receipt.length)
    .replace(/&nbsp;|[\u200b-\u200d\ufeff]/g, '')
    .trim()
    .replace(/[:：]$/, '')
    .trimEnd();
  return !feedback || feedback === t('changesNeeded').replace(/[:：]$/, '');
}

export function reworkDraft(
  item: Pick<WorkItem, 'title' | 'executions' | 'runRoots'>,
  run: WorkExecutionVersion,
  summary: string,
  feedback: string,
  history: readonly WorkResult[] = [],
) {
  const version = run.deliveryVersion ? ' v' + run.deliveryVersion : '';
  const locations = (execution: WorkExecutionVersion) => {
    if (execution.files?.length) return execution.files.map((file) => file.source);
    const result = history.find((row) => row.id === execution.resultId);
    // Clarifications often mention the empty working directory where the executor looked.
    return reportedLocations(execution === run ? summary : result?.summary || '').filter(
      (path) => !result?.workdir || workDirectoryKey(path) !== workDirectoryKey(result.workdir),
    );
  };
  let paths = locations(run);
  // Older clients saved clarification-only turns as deliveries. Stay in this worker session.
  const root = workRunRoot(item, run.taskId);
  const executions = item.executions ?? [];
  for (let i = executions.length - 1; !paths.length && i >= 0; i--) {
    const earlier = executions[i];
    if (
      !earlier.deliveryVersion ||
      earlier.deliveryVersion >= (run.deliveryVersion ?? 0) ||
      workRunRoot(item, earlier.taskId) !== root
    )
      continue;
    paths = locations(earlier);
  }
  const parts = [t('reworkRequest', { title: item.title, version })];
  if (paths.length)
    parts.push(
      t('reworkLocations', { locations: paths.map((path) => `- \`${path}\``).join('\n') }),
    );
  parts.push(
    workText('reworkReceipt'),
    feedback ? t('reworkFeedback', { planVersion: run.planVersion, feedback }) : t('changesNeeded'),
  );
  return parts.join('\n\n');
}
