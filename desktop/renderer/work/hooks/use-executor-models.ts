import { useEffect, useState } from 'react';
import { workAgentRequest, workExecutors } from '../../../shared/work/transport';
import type { WorkModelGroup } from '../../../shared/work/types';

export function useExecutorModels(
  endpoint: string,
  executor: string,
): { groups?: WorkModelGroup[]; failed?: boolean } {
  const [catalog, setCatalog] = useState<{
    endpoint: string;
    executor: string;
    groups?: WorkModelGroup[];
    failed?: boolean;
  }>();
  useEffect(() => {
    if (!endpoint || !executor) return;
    let request: AbortController;
    const refresh = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      const native = workExecutors(endpoint);
      const models = Object.hasOwn(native, executor)
        ? native[executor].models(signal)
        : workAgentRequest<WorkModelGroup[]>(
            endpoint,
            '/' + encodeURIComponent(executor) + '/models',
            { signal },
          );
      void models.then(
        (groups) => {
          if (!signal.aborted) setCatalog({ endpoint, executor, groups });
        },
        () => {
          if (!signal.aborted) setCatalog({ endpoint, executor, failed: true });
        },
      );
    };
    refresh();
    const stop =
      executor === 'internal'
        ? window.beings?.onWorkChanged?.((changed) => {
            if (endpoint !== changed) return;
            setCatalog(undefined);
            refresh();
          })
        : undefined;
    return () => {
      stop?.();
      request.abort();
    };
  }, [endpoint, executor]);
  return catalog?.endpoint === endpoint && catalog.executor === executor ? catalog : {};
}
