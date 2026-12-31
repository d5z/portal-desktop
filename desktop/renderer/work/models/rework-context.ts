import { marked } from 'marked';
import { localFileReference } from '../../../shared/files/local';
import { lexFileMarkdown } from '../../../shared/files/markdown';
import { localeRuntime, localized } from '../../../shared/i18n';
import { legacyReworkReceipts } from '../../../shared/work/prompts';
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
  marked.walkTokens(lexFileMarkdown(summary), (token) => {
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

export function reworkBoundary(draft: string) {
  const placeholder = t('changesNeeded');
  if (draft === placeholder || draft.endsWith('\n\n' + placeholder))
    return { placeholder, before: draft.slice(0, -placeholder.length) };
}

// Older drafts have no source attached. A receipt and its placeholder can
// also fall back to different languages in a partially translated pack.
const legacyBoundaries = localized(() => ({
  receipts: [
    ...Object.values(localeRuntime.translations('shared.work', 'reworkReceipt')),
    ...legacyReworkReceipts,
  ],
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
  if (source) {
    const text = feedbackText(draft);
    return (
      text === feedbackText(source.before) ||
      text.split('\n').at(-1) === feedbackText(source.placeholder)
    );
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

export interface ReworkCheck {
  resultId: string;
  deliveryVersion?: number;
  index: number;
  criterion: string;
  evidence: string;
}

export function reworkBullet({ criterion, evidence }: ReworkCheck) {
  return `- ${criterion}\n  ${evidence}`;
}

export function pendingReworkChecks(
  draft: string,
  previous: readonly ReworkCheck[],
  requested: readonly ReworkCheck[],
  serialize?: (markdown: string) => string,
) {
  // Consume complete items in a comparison copy only. One occurrence cannot
  // satisfy two checks, even if both their labels and their evidence match.
  // Tiptap encodes hard breaks with two trailing spaces and can add or
  // remove the blank line before a list. Keep all text and paragraph breaks.
  const comparable = (text: string) =>
    text.replace(/ {2}\n/g, '\n').replace(/\n\n(?=(?:- |\d+\. ))/g, '\n');
  let remaining = '\n' + comparable(draft) + '\n';
  function consume(markdown: string) {
    const block = '\n' + comparable(markdown) + '\n';
    const start = remaining.indexOf(block);
    if (start < 0) return false;
    remaining = remaining.slice(0, start) + '\n' + remaining.slice(start + block.length);
    return true;
  }
  function take(check: ReworkCheck) {
    const raw = reworkBullet(check);
    // The editor can drop the first indent, escape text or turn a URL into a link.
    // Only serialize generated feedback, never round-trip the user's draft.
    return (
      consume(raw) ||
      consume(`- ${check.criterion}\n${check.evidence}`) ||
      (serialize && consume(serialize(raw)))
    );
  }
  const same = (a: ReworkCheck, b: ReworkCheck) =>
    a.resultId === b.resultId &&
    a.deliveryVersion === b.deliveryVersion &&
    a.index === b.index &&
    a.criterion === b.criterion &&
    a.evidence === b.evidence;
  const pending = requested.filter(
    (check) => !previous.some((row) => same(row, check)) || !take(check),
  );
  const retained = previous.filter(
    (row) => !requested.some((check) => same(row, check)) && take(row),
  );
  return { sources: [...requested, ...retained], pending };
}

export function reworkDraft(
  item: Pick<WorkItem, 'title' | 'executions' | 'runRoots'>,
  run: WorkExecutionVersion,
  summary: string,
  feedback: string | null,
  history: readonly WorkResult[] = [],
) {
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
  const files = paths.map((path) => `- \`${path}\``).join('\n');
  // Structured checks are appended individually by SessionRuns.
  if (feedback === null) return files;
  return [files, feedback || t('changesNeeded')].filter(Boolean).join('\n\n');
}
