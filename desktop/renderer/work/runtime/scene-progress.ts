import type { WorkSceneProgress } from '../../../shared/work/split';
import { workAgentRequest } from '../../../shared/work/transport';
import type { WorkModelGroup } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';

/** Publish local progress first. The optional catalog can arrive after the task list. */
export function sceneProgressReader(
  work: Pick<WorkModel, 'endpoint' | 'workRequest'>,
  sceneId: string,
  publish: (progress: WorkSceneProgress | null) => void,
) {
  const endpoint = work.endpoint;
  let request: AbortController | undefined;
  let lastLocal: WorkSceneProgress | undefined;
  let pending = false;
  let changed = false;
  const refresh = async () => {
    if (request?.signal.aborted || work.endpoint !== endpoint) return;
    if (pending) {
      changed = true;
      return;
    }
    pending = true;
    do {
      changed = false;
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      const current = () => !signal.aborted && work.endpoint === endpoint;
      // A refresh can mean a profile was removed. Keep the visible tasks,
      // but only pair them with a catalog from this request.
      if (lastLocal) {
        publish(lastLocal);
        lastLocal = undefined;
      }
      let models: WorkModelGroup[] | undefined;
      let progress: WorkSceneProgress | null = null;
      const send = () => {
        if (progress && models) {
          lastLocal = progress;
          publish({ ...progress, subagentModels: models });
        } else publish(progress);
      };
      void workAgentRequest<WorkModelGroup[]>(endpoint, '/internal/models', { signal })
        .catch(() => undefined)
        .then((groups) => {
          if (!groups || !current() || changed) return;
          models = groups;
          if (progress) send();
        });
      progress = await work
        .workRequest<WorkSceneProgress>('progress', 'GET', undefined, 'work', { sceneId, signal })
        .catch(() => null);
      if (!current()) break;
      if (!changed) send();
    } while (changed);
    pending = false;
  };
  return { refresh, dispose: () => request?.abort() };
}
