import { marked } from 'marked';
import { localFileReference } from '../../../shared/files/local';
import { localeRuntime, localized } from '../../../shared/i18n';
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

export const reworkBoundary = localized(() => ({
  receipt: workText('reworkReceipt'),
  placeholder: t('changesNeeded'),
}));

// Older drafts have no source attached. A receipt and its placeholder can
// also fall back to different languages in a partially translated pack.
const legacyBoundaries = localized(() => ({
  receipts: Object.values(localeRuntime.translations('shared.work', 'reworkReceipt')),
  placeholders: Object.values(localeRuntime.translations('renderer.work', 'changesNeeded')),
}));

function feedbackText(text: string) {
  // TipTap serializes consecutive empty paragraphs as &nbsp;.
  return text
    .replace(/&nbsp;|[\u200b-\u200d\ufeff]/g, '')
    .trim()
    .replace(/[:：]$/, '')
    .trimEnd();
}

export function missingReworkFeedback(draft: string, source?: ReturnType<typeof reworkBoundary>) {
  if (!draft) return false;
  if (source?.receipt) {
    const index = draft.lastIndexOf(source.receipt);
    if (index !== -1) {
      const feedback = feedbackText(draft.slice(index + source.receipt.length));
      return !feedback || feedback === feedbackText(source.placeholder);
    }
  }
  const { receipts, placeholders } = legacyBoundaries();
  let end = -1;
  for (const receipt of receipts) {
    const index = receipt ? draft.lastIndexOf(receipt) : -1;
    if (index !== -1) end = Math.max(end, index + receipt.length);
  }
  if (end === -1) return false;
  const feedback = feedbackText(draft.slice(end));
  return !feedback || placeholders.some((value) => feedback === feedbackText(value));
}

export function reworkDraft(
  item: Pick<WorkItem, 'title' | 'executions' | 'runRoots'>,
  run: WorkExecutionVersion,
  summary: string,
  feedback: string,
  history: readonly WorkResult[] = [],
) {
  const version = run.deliveryVersion ? ' v' + run.deliveryVersion : '';
  const { receipt, placeholder } = reworkBoundary();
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
    receipt,
    feedback ? t('reworkFeedback', { planVersion: run.planVersion, feedback }) : placeholder,
  );
  return parts.join('\n\n');
}
