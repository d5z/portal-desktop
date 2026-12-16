import { useEffect, useState } from 'react';
import type { WorkDeliveryFile } from '../../../shared/work/domain';
import { t } from '../../locales/work';
import { markdownText } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { WorkModel } from '../models/work';

export function useDeliverySummary(work: WorkModel, deliveryId?: string) {
  const latestResult = deliveryId
    ? work.results.entries.find((result) => result.id === deliveryId)
    : undefined;
  const missingResultId = latestResult ? undefined : deliveryId;
  const endpoint = work.endpoint;
  const [archivedResult, setArchivedResult] = useState<{
    endpoint: string;
    id: string;
    summary?: string;
    failed?: boolean;
  }>();
  useEffect(() => {
    if (!endpoint || !missingResultId) return;
    let active = true;
    void work
      .workRequest<{ summary: string }>('results/' + encodeURIComponent(missingResultId))
      .then(
        ({ summary }) => {
          if (active) setArchivedResult({ endpoint, id: missingResultId, summary });
        },
        () => {
          if (active) setArchivedResult({ endpoint, id: missingResultId, failed: true });
        },
      );
    return () => {
      active = false;
    };
  }, [endpoint, missingResultId, work]);
  const archived =
    archivedResult?.endpoint === endpoint && archivedResult.id === missingResultId
      ? archivedResult
      : undefined;
  const latestSummary = cleanContent((latestResult || archived)?.summary || '').trim();
  const notice =
    missingResultId && (!archived || archived.failed)
      ? archived?.failed
        ? t('summaryLoadFailed')
        : t('loadingResultSummary')
      : undefined;
  return { result: latestResult, summary: latestSummary, notice };
}

export function deliveryText(
  summary: string,
  files: WorkDeliveryFile[] | undefined,
  mode: 'lead' | 'body',
) {
  if (!summary) return '';
  const body = summary
    .replace(/^(?:#{1,6}\s*)?(?:result|执行结果|结果|交付文件)[:：]?(?:\s*\n|$)/i, '')
    .trim();
  if (mode === 'body' && (!files?.length || body.includes('\n'))) return body;
  const first = markdownText(body.split(/\n\s*\n/, 1)[0]).trim();
  const singleLink = /^\[[^\]]+\]\(([^\n]+)\)$/.exec(body)?.[1];
  if (
    files?.some((file) =>
      [file.source, file.path, file.name].some(
        (name) =>
          name === first ||
          name === singleLink ||
          (first.startsWith(name) &&
            /^\s+[\d,.]+\s*(?:字节|bytes?)$/i.test(first.slice(name.length))),
      ),
    )
  )
    return '';
  return mode === 'lead' ? first : body;
}
