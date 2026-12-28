import { useEffect, useState } from 'react';
import type { HomeConnectorCatalogItem } from '../../../shared/home/api';
import type { ConnectorResources } from '../../../shared/home/connectors';
import { feishuBotPath, type FeishuBot } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { botAccessDenied, feishuStatus } from '../models/feishu';
import { feishuEntry, isFeishuBotKit } from '../models/catalog';

// i18n-data: Search aliases match across interface languages.
const botAliases = ['feishubot', '飞书机器人', '飞书bot'];

export function useFeishuCatalog(
  resources: ConnectorResources | undefined,
  catalog: HomeConnectorCatalogItem[],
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
    t('feishuName'),
    botState === 'restricted'
      ? t('fsAccessRestricted')
      : botState
        ? feishuStatus(botState)
        : t('feishuIntro'),
    !!botState && ['connected', 'pending', 'starting', 'offline', 'disabled'].includes(botState),
  );
  const visible = resources ? catalog.filter((kit) => !isFeishuBotKit(kit)) : catalog;
  const keyword = catalogQuery.toLowerCase().replaceAll(' ', '');
  if (
    resources &&
    (botAliases.some((name) => name.includes(keyword)) || catalog.some(isFeishuBotKit))
  )
    visible.unshift(botEntry);

  return { botEntry, visible };
}
