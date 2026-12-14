import { useEffect, useRef, useState } from 'react';
import { llmCatalogPath, llmPaths } from '../../../shared/llm';
import { t } from '../../locales/chat';
import { useModel } from '../../shared/hooks/use-model';
import { readLlmResponse } from '../../shared/services/being-model';
import type { ChatRuntime, ChatState } from '../models/chat';
import { modelRoutesUnsupported, type ActiveBeingModel } from '../models/being-model';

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
  const routeRead = useRef<AbortController | null>(null);
  const modelRead = useRef<AbortController | null>(null);
  const active = beingModel.current === undefined ? state.config : beingModel.current;
  const activeProvider = active?.provider || '';
  const activeModel = active?.model || '';
  const currentRoute = routes.find((item) => item.id === activeProvider);
  const current = cache.current.get(activeProvider)?.models.find((item) => item.id === activeModel);
  const currentName = beingModel.label || current?.name || activeModel;
  const currentHasKey = currentRoute
    ? Boolean(currentRoute.has_key || currentRoute.keyless_in_loom)
    : state.config.has_api_key;
  const catalogRoute = selectedRoute ?? activeProvider;
  const route = routes.find((item) => item.id === catalogRoute);
  const list = (catalogResult?.route === catalogRoute
    ? catalogResult.list
    : cache.current.get(catalogRoute)) || { models: [] };
  const loading = catalogResult?.route !== catalogRoute && !cache.current.has(catalogRoute);

  useEffect(() => {
    if (!open || legacy) return;
    void runtime.loadLlmConfig();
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
        if (data.current !== undefined && revision === beingModel.confirmedRevision)
          beingModel.setCurrent(data.current);
      })
      .catch((error) => {
        if (!signal.aborted) setRouteError(error.message);
      })
      .finally(() => {
        if (!signal.aborted) setRouteLoading(false);
      });
    return () => controller.abort();
  }, [open, runtime, legacy, reloadRoutes, beingModel]);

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
            .slice()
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
