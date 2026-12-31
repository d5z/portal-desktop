import { useEffect, useState } from 'react';
import type { HomeConnectorCatalogItem } from '../../../shared/home/api';
import type { ConnectorResources } from '../../../shared/home/connectors';
import {
  personalPath,
  localPersonalPath,
  type PersonalView,
} from '../../../shared/home/feishu-cli';
import { feishuBotPath, type FeishuBot } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { botAccessDenied, feishuStatus } from '../models/feishu';
import { feishuEntry, isFeishuBotKit } from '../models/catalog';

// i18n-data: Search aliases include product names regardless of the current language.
const feishuAliases = [
  'feishubotandaccount',
  '飞书·bot与cli',
  '飞书机器人与账号',
  '飞书bot',
  '飞书cli',
  'feishucli',
  '我的飞书账号',
  '个人账号',
  'personalaccount',
];

export function useFeishuCatalog(
  resources: ConnectorResources | undefined,
  catalog: HomeConnectorCatalogItem[],
  catalogQuery: string,
  selected?: HomeConnectorCatalogItem,
) {
  const [personalConnected, setPersonalConnected] = useState(false);
  const [bot, setBot] = useState<Pick<FeishuBot, 'state' | 'publication_status'> | 'restricted'>();
  const botState = bot === 'restricted' ? bot : bot?.state;
  const publication = bot === 'restricted' ? undefined : bot?.publication_status;
  useEffect(() => {
    if (!resources || selected) return;
    const controller = new AbortController();
    const { signal } = controller;
    void resources
      .context()
      .then(async (context) => {
        if (signal.aborted) return;
        const paths = resources.localFeishu ? [personalPath, localPersonalPath] : [personalPath];
        void Promise.allSettled(
          paths.map((path) =>
            resources.request<PersonalView>(context, path, 'GET', undefined, signal),
          ),
        ).then((results) => {
          if (!signal.aborted)
            setPersonalConnected(
              results.some(
                (entry) => entry.status === 'fulfilled' && entry.value?.state === 'connected',
              ),
            );
        });
        const bot = await resources.request<FeishuBot>(
          context,
          feishuBotPath,
          'GET',
          undefined,
          signal,
        );
        if (!signal.aborted)
          setBot({ state: bot.state, publication_status: bot.publication_status });
      })
      .catch((error) => {
        if (!signal.aborted) setBot(botAccessDenied(error) ? 'restricted' : undefined);
      });
    return () => controller.abort();
  }, [resources, selected]);

  const botLabel =
    botState === 'restricted'
      ? t('fsAccessRestricted')
      : botState && feishuStatus(botState, publication);
  const botEntry = feishuEntry(
    catalog,
    t('feishuName'),
    [botLabel, personalConnected && t('fcActive')].filter(Boolean).join(' · ') || t('feishuIntro'),
    personalConnected ||
      (!!botState &&
        ['connected', 'pending', 'starting', 'offline', 'disabled'].includes(botState)),
  );
  if (resources?.localFeishu) botEntry.runtimes = ['local', 'cloud'];
  const visible = resources ? catalog.filter((kit) => !isFeishuBotKit(kit)) : catalog;
  const keyword = catalogQuery.toLowerCase().replaceAll(' ', '');
  if (
    resources &&
    (feishuAliases.some((name) => name.includes(keyword)) || catalog.some(isFeishuBotKit))
  )
    visible.unshift(botEntry);

  return { botEntry, visible };
}
