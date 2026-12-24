import { t } from '../../locales/home';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type {
  HomeConnectorAPI,
  HomeConnectorCatalogItem,
  HomeConnectorInstallation,
} from '../../../shared/home/api';
import type { AppModel } from '../../app/models/app';
import type { LocalKit } from '../../../shared/host/tools';
import { publicErrorMessage } from '../../../shared/errors';
import { useModel } from '../../shared/hooks/use-model';
import { useFeishuCatalog } from './use-feishu-catalog';
import type { ConnectorResources } from '../../../shared/home/connectors';
import { localKitFor, localSourceId } from '../models/catalog';

export function useConnectorCatalog(
  model: AppModel,
  api: HomeConnectorAPI,
  onLoginChange: () => void,
  resources?: ConnectorResources,
) {
  const town = useModel(model.town);
  const [authenticated, setAuthenticated] = useState(false);
  const [authenticating, setAuthenticating] = useState(false);
  const [catalogEnabled, setCatalogEnabled] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [catalog, setCatalog] = useState<HomeConnectorCatalogItem[]>([]);
  const [localKits, setLocalKits] = useState<LocalKit[]>([]);
  const [localKitsReady, setLocalKitsReady] = useState(false);
  const [localKitsError, setLocalKitsError] = useState('');
  const [installations, setInstallations] = useState<HomeConnectorInstallation[]>([]);
  const installationsRef = useRef<HomeConnectorInstallation[]>([]);
  const [query, setQuery] = useState('');
  const [catalogQuery, setCatalogQuery] = useState('');
  const [runtimeFilter, setRuntimeFilter] = useState<'all' | 'local' | 'cloud'>('all');
  const preparingSourceId = town.tools.preparingSourceId ?? town.tools.plan?.sourceId;
  const [selected, setSelected] = useState<HomeConnectorCatalogItem>();
  const catalogRequest = useRef(0);
  const page = useRef<HomeConnectorCatalogItem | undefined>(undefined);

  const select = (kit?: HomeConnectorCatalogItem) => {
    page.current = kit;
    setSelected(kit);
  };

  const load = useMemoizedFn(async (search = query) => {
    const request = ++catalogRequest.current;
    setCatalogLoading(true);
    setCatalogError('');
    setLocalKitsError('');
    void model.api
      .localKits()
      .then((result) => {
        if (request === catalogRequest.current) {
          setLocalKits(result.kits);
          setLocalKitsReady(true);
        }
      })
      .catch((e) => {
        if (request === catalogRequest.current) {
          setLocalKits([]);
          setLocalKitsReady(false);
          setLocalKitsError(
            t('couldntReadTheLocalKitValue', {
              value: publicErrorMessage(e, t('kitSettingsInvalid')),
            }),
          );
        }
      });
    try {
      const home = await model.api.home?.state();
      if (request !== catalogRequest.current) return;
      setAuthenticated(Boolean(home?.authenticated));
      setAuthenticating(Boolean(home?.authenticating));
      if (!home?.authenticated) {
        setCatalogError(home?.error ? publicErrorMessage(home.error) : '');
        setCatalogEnabled(false);
        setCatalog([]);
        installationsRef.current = [];
        setInstallations([]);
        return;
      }
      const [kits, installed] = await Promise.all([
        (async () => {
          const result = await api.catalog(search ? { q: search } : {});
          const items = [...result.items];
          let after = result.next_after;
          while (after && request === catalogRequest.current) {
            const next = await api.catalog({ q: search, after });
            items.push(...next.items);
            after = next.next_after;
          }
          return { ...result, items };
        })(),
        (async () => {
          const result = await api.installations();
          const items = [...result.items];
          let after = result.next_after;
          while (after && request === catalogRequest.current) {
            const next = await api.installations(after);
            items.push(...next.items);
            after = next.next_after;
          }
          return items;
        })(),
      ]);
      if (request !== catalogRequest.current) return;
      installationsRef.current = installed;
      const current = page.current;
      if (current)
        select(kits.items.find((kit) => kit.release_id === current.release_id) ?? current);
      setCatalogQuery(search);
      setCatalogEnabled(kits.enabled);
      setCatalog(kits.items);
      setInstallations(installed);
      return true;
    } catch (e) {
      if (request === catalogRequest.current)
        setCatalogError(publicErrorMessage(e, t('couldntLoadTheAppCatalog')));
      return false;
    } finally {
      if (request === catalogRequest.current) setCatalogLoading(false);
    }
  });

  const previousInstallBusy = useRef(false);
  const previousLocalKitsRevision = useRef(town.tools.revision);
  useEffect(() => {
    if (
      (previousInstallBusy.current && !town.tools.installBusy && !town.tools.plan) ||
      previousLocalKitsRevision.current !== town.tools.revision
    )
      void load();
    previousInstallBusy.current = town.tools.installBusy;
    previousLocalKitsRevision.current = town.tools.revision;
  }, [town.tools.installBusy, town.tools.plan, town.tools.revision, load]);

  const cancelPrompts = useEffectEvent(onLoginChange);
  useEffect(() => {
    void load('');
    let lastAuthenticated: boolean | undefined;
    const unsubscribe = model.api.home?.subscribe((state) => {
      setAuthenticating(state.authenticating);
      if (!state.authenticated || state.authenticating) cancelPrompts();
      if (!state.authenticated && state.error) setCatalogError(publicErrorMessage(state.error));
      if (lastAuthenticated !== state.authenticated) {
        lastAuthenticated = state.authenticated;
        void load('');
      }
    });
    return () => {
      unsubscribe?.();
      catalogRequest.current += 1;
    };
  }, [api, load, model.api.home]);

  const { botEntry, visible } = useFeishuCatalog(
    authenticated && !authenticating && catalogEnabled && !catalogError ? resources : undefined,
    catalog,
    installations,
    catalogQuery,
    selected,
  );

  const installLocal = (kit: HomeConnectorCatalogItem) => {
    const sourceId = localSourceId(kit);
    if (
      !catalogEnabled ||
      kit.availability !== 'listed' ||
      !localKitsReady ||
      town.tools.installPending ||
      localKitFor(kit, localKits) ||
      !sourceId
    )
      return;
    void town.tools.prepare(sourceId, kit.release_id);
  };

  return {
    authenticated,
    authenticating,
    catalogLoading,
    catalogError,
    catalogEnabled,
    localKitsReady,
    localKitsError,
    installations,
    installationsRef,
    localKits,
    selected,
    page,
    select,
    load,
    installLocal,
    prepareBusy: town.tools.installPending,
    toolbar: { runtimeFilter, setRuntimeFilter, query, setQuery, load, catalogLoading },
    botEntry,
    list: {
      catalog: visible,
      catalogQuery,
      runtimeFilter,
      showEmpty: !catalogLoading && !catalogError,
      onClear: () => {
        setQuery('');
        setRuntimeFilter('all');
        void load('');
      },
      catalogEnabled,
      installations,
      localKits,
      localKitsReady,
      prepareBusy: town.tools.installPending,
      preparingSourceId,
      onInstallLocal: installLocal,
    },
  };
}
