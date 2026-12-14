import { t } from '../../locales/chat-runtime';
import { llmCatalogPath, llmPaths } from '../../../shared/llm';
import { Store } from '../../shared/models/store';
import { readLlmResponse } from '../../shared/services/being-model';

export interface ActiveBeingModel {
  provider?: string;
  model?: string;
  name?: string;
}

export function modelRoutesUnsupported(status: number) {
  return [404, 405, 501].includes(status);
}

export class BeingModel extends Store {
  current: ActiveBeingModel | null | undefined;
  private read?: AbortController;
  private catalogNames = new Map<string, Map<string, string | undefined>>();
  confirmedRevision = 0;

  get label() {
    return this.current?.name || this.current?.model;
  }

  setCurrent(model: ActiveBeingModel | null) {
    const previous = this.current;
    const sameModel = previous?.provider === model?.provider && previous?.model === model?.model;
    const catalogName = this.catalogNames.get(model?.provider || '')?.get(model?.model || '');
    const name = model?.name || catalogName || (sameModel ? previous?.name : undefined);
    if (
      previous !== undefined &&
      Boolean(previous) === Boolean(model) &&
      sameModel &&
      previous?.name === name
    )
      return;
    this.current = model && { provider: model.provider, model: model.model, name };
    this.changed();
  }

  rememberCatalog(provider: string, models: { id: string; name?: string }[]) {
    const names = new Map(models.map((model) => [model.id, model.name]));
    this.catalogNames.set(provider, names);
    if (this.current?.provider === provider) {
      this.setCurrent({ ...this.current, name: names.get(this.current.model || '') });
    }
  }

  confirm(model: ActiveBeingModel) {
    this.confirmedRevision++;
    this.read?.abort();
    this.setCurrent(model);
  }

  async refresh(request: (path: string, init?: RequestInit) => Promise<Response>) {
    this.read?.abort();
    const controller = new AbortController();
    this.read = controller;
    const { signal } = controller;
    try {
      const routes = await request(llmPaths.routes, { signal });
      let current: ActiveBeingModel | null | undefined;
      if (routes.ok) {
        const data = await readLlmResponse<{ current?: ActiveBeingModel | null }>(routes);
        current = data.current;
      } else if (!modelRoutesUnsupported(routes.status)) {
        throw new Error(t('couldNotLoadModelRoutes'));
      }
      if (current === undefined) {
        const config = await request(llmPaths.config, { signal });
        if (!config.ok) throw new Error(t('couldNotLoadModelConfiguration'));
        current = await readLlmResponse<ActiveBeingModel>(config);
      }
      if (signal.aborted) return;
      this.setCurrent(current);
      const { provider, model, name } = this.current || {};
      if (!provider || !model || name) return;
      const catalog = await request(llmCatalogPath(provider), { signal });
      if (!catalog.ok) return;
      const { models } = await readLlmResponse<{ models?: { id: string; name?: string }[] }>(
        catalog,
      );
      if (!signal.aborted && Array.isArray(models)) this.rememberCatalog(provider, models);
    } catch {
      if (!signal.aborted && this.current === undefined) this.setCurrent(null);
    } finally {
      if (this.read === controller) this.read = undefined;
    }
  }
}
