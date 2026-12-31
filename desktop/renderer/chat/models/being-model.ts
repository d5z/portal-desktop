import { t } from '../../locales/chat-runtime';
import { llmCatalogPath, llmPaths, type ConfigResult, type LlmConfig } from '../../../shared/llm';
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

export async function readModelUpdate(
  response: Response,
  patch: Record<string, unknown>,
  readConfig: () => Promise<Response>,
): Promise<ConfigResult> {
  const result = await readLlmResponse<ConfigResult>(response);
  if (
    !response.ok ||
    !result.ok ||
    result.rolled_back ||
    result.needs_key ||
    patch.provider !== 'self-hosted' ||
    typeof patch.model !== 'string'
  )
    return result;

  const matches = (config?: LlmConfig) =>
    config?.provider === patch.provider && config?.model === patch.model;
  if (matches(result.config)) return result;
  // A successful write can echo the old ID. Read once without repeating the switch.
  const read = await readConfig();
  const config = await readLlmResponse<LlmConfig>(read);
  if (read.ok && matches(config)) return { ...result, config };
  return { ok: false, error: t('modelSwitchUnconfirmed') };
}

export class BeingModel extends Store {
  current: ActiveBeingModel | null | undefined;
  private read?: AbortController;
  private catalogNames = new Map<string, Map<string, string | undefined>>();
  private confirmed?: ActiveBeingModel;
  confirmedRevision = 0;

  get label() {
    return this.current?.name || this.current?.model;
  }

  setCurrent(model: ActiveBeingModel | null) {
    const previous = this.current;
    const sameModel = previous?.provider === model?.provider && previous?.model === model?.model;
    const catalogName = this.catalogNames.get(model?.provider || '')?.get(model?.model || '');
    const name =
      model?.provider === 'self-hosted'
        ? undefined
        : model?.name || catalogName || (sameModel ? previous?.name : undefined);
    if (
      previous !== undefined &&
      Boolean(previous) === Boolean(model) &&
      sameModel &&
      previous?.name === name
    )
      return;
    if (!sameModel) this.confirmed = undefined;
    this.current = model && { provider: model.provider, model: model.model, name };
    this.changed();
  }

  // Heart can return the previous self-hosted choice in routes after a successful PATCH.
  // Compare IDs only. An explicit null still clears the choice on all providers.
  reconcile(route: ActiveBeingModel | null | undefined, config?: ActiveBeingModel) {
    if (route === null) return this.setCurrent(null);
    const hosted =
      route?.provider === 'self-hosted' ||
      config?.provider === 'self-hosted' ||
      this.current?.provider === 'self-hosted';
    if (hosted && this.confirmed) {
      // A lagging config read must not undo a switch that the route also confirms.
      if (
        !config?.model ||
        !config.provider ||
        (route?.provider === this.confirmed.provider && route?.model === this.confirmed.model)
      )
        return;
    }
    const choice = hosted && config?.provider && config.model ? config : (route ?? config);
    if (choice) this.setCurrent(choice);
  }

  rememberCatalog(provider: string, models: { id: string; name?: string }[]) {
    if (provider === 'self-hosted') return;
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
    this.confirmed = this.current ?? undefined;
  }

  async refresh(request: (path: string, init?: RequestInit) => Promise<Response>) {
    this.read?.abort();
    const controller = new AbortController();
    this.read = controller;
    const { signal } = controller;
    let current: ActiveBeingModel | null | undefined;
    try {
      const routes = await request(llmPaths.routes, { signal });
      if (routes.ok) {
        const data = await readLlmResponse<{ current?: ActiveBeingModel | null }>(routes);
        current = data.current;
      } else if (!modelRoutesUnsupported(routes.status)) {
        throw new Error(t('couldNotLoadModelRoutes'));
      }
      let config: ActiveBeingModel | undefined;
      if (
        current === undefined ||
        (current &&
          (!this.current ||
            current.provider === 'self-hosted' ||
            this.current.provider === 'self-hosted'))
      ) {
        const response = await request(llmPaths.config, { signal });
        if (response.ok) config = await readLlmResponse<ActiveBeingModel>(response);
        else if (!current) throw new Error(t('couldNotLoadModelConfiguration'));
      }
      if (signal.aborted) return;
      this.reconcile(current, config);
      const { provider, model, name } = this.current || {};
      if (!provider || provider === 'self-hosted' || !model || name) return;
      const catalog = await request(llmCatalogPath(provider), { signal });
      if (!catalog.ok) return;
      const { models } = await readLlmResponse<{ models?: { id: string; name?: string }[] }>(
        catalog,
      );
      if (!signal.aborted && Array.isArray(models)) this.rememberCatalog(provider, models);
    } catch {
      if (!signal.aborted && this.current === undefined) this.setCurrent(current ?? null);
    } finally {
      if (this.read === controller) this.read = undefined;
    }
  }
}
