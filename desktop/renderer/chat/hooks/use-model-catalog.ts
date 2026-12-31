import { useEffect, useMemo, useRef, useState } from 'react';
import { llmCatalogPath, llmPaths } from '../../../shared/llm';
import { t } from '../../locales/chat';
import { useModel } from '../../shared/hooks/use-model';
import { readLlmResponse } from '../../shared/services/being-model';
import type { ChatRuntime, ChatState } from '../models/chat';
import { modelRoutesUnsupported, type ActiveBeingModel } from '../models/being-model';
import { customModelId, modelHistory } from '../models/model-history';

interface Route {
  id: string;
  name?: string;
  base_url?: string;
  has_key?: boolean;
  keyless_in_loom?: boolean;
  key_hint?: string;
}
export interface CatalogModel {
  id: string;
  name?: string;
  context?: number;
  reasoning?: boolean;
  tool_call?: boolean;
  release_date?: string;
  source?: string;
}
interface ModelRoutes {
  routes: Route[];
  current?: ActiveBeingModel | null;
}
interface ModelList {
  models: CatalogModel[];
  reason?: string;
}

// A settings session owns its route reads and caches each provider until its key changes.
export function useModelCatalog(
  state: ChatState,
  runtime: Pick<ChatRuntime, 'loadLlmConfig'> & Partial<Pick<ChatRuntime, 'request'>>,
  open: boolean,
  selectedRoute?: string,
) {
  const [legacy, setLegacy] = useState(false);
  const beingModel = useModel(state.beingModel);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState('');
  const [catalogResult, setCatalogResult] = useState<{ route: string; list: ModelList }>();
  const [slowRoute, setSlowRoute] = useState('');
  const [reloadRoutes, setReloadRoutes] = useState(0);
  const [reloadModels, setReloadModels] = useState(0);
  const cache = useRef(new Map<string, ModelList>());
  const configRead = useRef<Promise<void> | null>(null);
  const routeRead = useRef<AbortController | null>(null);
  const modelRead = useRef<AbortController | null>(null);
  const active = beingModel.current === undefined ? state.config : beingModel.current;
  const activeProvider = active?.provider || '';
  const activeModel = active?.model || '';
  const history = useMemo(
    () => modelHistory(state.config.history, routes),
    [state.config.history, routes],
  );
  const currentCustom =
    state.config.provider === activeProvider && state.config.model === activeModel
      ? history.custom.get(customModelId(state.config))
      : undefined;
  const currentRoute = currentCustom
    ? undefined
    : routes.find((item) => item.id === activeProvider);
  const current = currentCustom
    ? undefined
    : cache.current.get(activeProvider)?.models.find((item) => item.id === activeModel);
  const currentName = currentCustom?.model || beingModel.label || current?.name || activeModel;
  const currentHasKey = currentRoute
    ? Boolean(currentRoute.has_key || currentRoute.keyless_in_loom)
    : state.config.has_api_key;
  const catalogRoute = selectedRoute ?? (currentCustom ? 'custom' : activeProvider);
  const route = routes.find((item) => item.id === catalogRoute);
  const list = (catalogResult?.route === catalogRoute
    ? catalogResult.list
    : cache.current.get(catalogRoute)) || { models: [] };
  const loading = catalogResult?.route !== catalogRoute && !cache.current.has(catalogRoute);

  useEffect(() => {
    if (!open || legacy) return;
    configRead.current = runtime.loadLlmConfig();
  }, [open, runtime, legacy]);
  useEffect(() => {
    cache.current.clear();
    setCatalogResult(undefined);
    setSlowRoute('');
    setRoutes([]);
    setLegacy(false);
  }, [open, runtime]);
  useEffect(() => {
    if (!open || legacy) return;
    const controller = new AbortController();
    routeRead.current = controller;
    const { signal } = controller;
    const revision = beingModel.confirmedRevision;
    setRouteLoading(true);
    setRouteError('');
    runtime.request!(llmPaths.routes, { cache: 'no-store', signal })
      .then(async (response) => {
        if (signal.aborted) return;
        if (modelRoutesUnsupported(response.status)) {
          setLegacy(true);
          return;
        }
        const data = await readLlmResponse<ModelRoutes>(response);
        if (signal.aborted) return;
        if (!response.ok) throw new Error(data.error || t('couldNotLoadRoutes'));
        if (!Array.isArray(data.routes)) throw new Error(t('invalidRouteListTryAgain'));
        setRoutes(data.routes);
        await configRead.current;
        if (!signal.aborted && revision === beingModel.confirmedRevision)
          beingModel.reconcile(data.current, state.config);
      })
      .catch((error) => {
        if (!signal.aborted) setRouteError(error.message);
      })
      .finally(() => {
        if (!signal.aborted) setRouteLoading(false);
      });
    return () => controller.abort();
  }, [open, runtime, legacy, reloadRoutes, beingModel, state]);

  useEffect(() => {
    if (
      !open ||
      legacy ||
      !catalogRoute ||
      catalogRoute === 'custom' ||
      cache.current.has(catalogRoute)
    )
      return;
    const controller = new AbortController();
    modelRead.current = controller;
    const { signal } = controller;
    const slow = setTimeout(() => setSlowRoute(catalogRoute), 5000);
    runtime.request!(llmCatalogPath(catalogRoute), {
      cache: 'no-store',
      signal,
    })
      .then(async (response) => {
        const data = await readLlmResponse<ModelList>(response);
        if (signal.aborted) return;
        if (!response.ok) throw new Error(data.error || t('couldNotLoadModels'));
        const value: ModelList = {
          models: (Array.isArray(data.models) ? data.models : [])
            // Self-hosted names can be another model's ID, including in search and history.
            .map((model) =>
              catalogRoute === 'self-hosted' ? { ...model, name: undefined } : model,
            )
            .sort(
              (a, b) =>
                (b.release_date || '').localeCompare(a.release_date || '') ||
                a.id.localeCompare(b.id),
            ),
          reason: data.reason,
        };
        cache.current.set(catalogRoute, value);
        beingModel.rememberCatalog(catalogRoute, value.models);
        setCatalogResult({ route: catalogRoute, list: value });
      })
      .catch((error) => {
        if (!signal.aborted)
          setCatalogResult({ route: catalogRoute, list: { models: [], reason: error.message } });
      })
      .finally(() => {
        clearTimeout(slow);
        if (!signal.aborted) setSlowRoute('');
      });
    return () => {
      clearTimeout(slow);
      controller.abort();
    };
  }, [open, legacy, catalogRoute, runtime, reloadModels, beingModel]);

  function refreshRoutes() {
    routeRead.current?.abort();
    setReloadRoutes((value) => value + 1);
  }

  function refreshModels(provider: string) {
    modelRead.current?.abort();
    cache.current.delete(provider);
    setCatalogResult((result) => (result?.route === provider ? undefined : result));
    setSlowRoute('');
    setReloadModels((value) => value + 1);
  }

  function keySaved(id: string) {
    setRoutes((items) => items.map((item) => (item.id === id ? { ...item, has_key: true } : item)));
    refreshModels(id);
    refreshRoutes();
  }
  return {
    legacy,
    routes,
    routeLoading,
    routeError,
    route,
    currentRoute,
    currentCustom,
    history,
    current,
    currentName,
    activeProvider,
    activeModel,
    currentHasKey,
    refreshRoutes,
    keySaved,
    catalog: {
      routeId: catalogRoute,
      name: route?.name || catalogRoute,
      list,
      loading,
      slow: slowRoute === catalogRoute,
      refresh: () => refreshModels(catalogRoute),
    },
  };
}
