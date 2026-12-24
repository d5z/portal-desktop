import { useEffect, useState } from 'react';
import type { HomeConnectorCatalogItem, HomeConnectorInstallation } from '../../../shared/home/api';
import type { ConnectorResources } from '../../../shared/home/connectors';
import { feishuBotPath, type FeishuBot } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { botAccessDenied, feishuStatus } from '../models/feishu';
import { feishuEntry, isFeishuKit } from '../models/catalog';

export function useFeishuCatalog(
  resources: ConnectorResources | undefined,
  catalog: HomeConnectorCatalogItem[],
  installations: HomeConnectorInstallation[],
  catalogQuery: string,
  selected?: HomeConnectorCatalogItem,
) {
  const [botState, setBotState] = useState<FeishuBot['state'] | 'restricted'>();
  useEffect(() => {
    if (!resources || selected) return;
    const controller = new AbortController();
    const { signal } = controller;
    void resources
      .context()
      .then(async (context) => {
        if (signal.aborted) return;
        const bot = await resources.request<FeishuBot>(
          context,
          feishuBotPath,
          'GET',
          undefined,
          signal,
        );
        if (!signal.aborted) setBotState(bot.state);
      })
      .catch((error) => {
        if (!signal.aborted) setBotState(botAccessDenied(error) ? 'restricted' : undefined);
      });
    return () => controller.abort();
  }, [resources, catalog, selected]);

  const botEntry = feishuEntry(
    catalog,
    installations,
    t('feishuName'),
    botState === 'restricted'
      ? t('fsAccessRestricted')
      : botState
        ? feishuStatus(botState)
        : t('feishuIntro'),
    !!botState && ['connected', 'starting', 'offline', 'disabled'].includes(botState),
  );
  const visible = resources ? catalog.filter((kit) => !isFeishuKit(kit)) : catalog;
  const keyword = catalogQuery.toLowerCase().replaceAll(' ', '');
  if (
    resources &&
    (['feishubot', '飞书机器人', '飞书bot'].some((name) => name.includes(keyword)) ||
      catalog.some(isFeishuKit))
  )
    visible.unshift(botEntry);

  return { botEntry, visible, restricted: botState === 'restricted' };
}
