import { useEffect, useRef, useState } from 'react';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import type { HomeConnectorTool } from '../../../shared/home/api';
import { feishuReadTools, type FeishuRead, type FeishuReadTool } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { t as common } from '../../shared/locales/common';
import { Dialog } from '../../shared/components/dialog';
import { Icon } from '../../shared/icons/icon';
import { useConnectorTools, type BotToolAPI } from '../hooks/use-connector-tools';
import type { BotRequest } from '../hooks/use-feishu-bot';
import { feishuError } from '../models/feishu';
import { ConnectorTools } from './connector-detail';
import styles from './feishu.module.scss';

const labels = {
  list_chats: 'fsListChats',
  search_chats: 'fsSearchChats',
  list_messages: 'fsMessagesList',
  get_message: 'fsMessage',
  get_wiki_node: 'fsWiki',
  fetch_document: 'fsDoc',
} as const;
const prompts = {
  search_chats: 'fsChatName',
  list_messages: 'fsChatId',
  get_message: 'fsMessageId',
  get_wiki_node: 'fsWikiId',
  fetch_document: 'fsDocId',
} as const;
const botActions = 'feishu_app_bot.';
const reader = (tool: HomeConnectorTool) =>
  tool.read_only && feishuReadTools.find((name) => tool.action === botActions + name);
const readable = (tool: HomeConnectorTool) =>
  tool.enabled && tool.available && tool.account_authorized;

export function FeishuTools({
  api,
  sessionVersion,
  installationId,
  channelId,
  appId,
  busy,
  request,
}: {
  api: BotToolAPI;
  sessionVersion?: () => number | undefined;
  installationId: string;
  channelId: string;
  appId?: string;
  busy: boolean;
  request: BotRequest;
}) {
  const navigation = useRef(0);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<FeishuReadTool>();
  const { tools, toolBusy, toolConfirmation, toolsLoading, toolsError, loadTools, toggleTool } =
    useConnectorTools({
      api,
      sessionVersion,
      botChannel: { id: channelId, installationId, actionPrefix: botActions },
      navigation,
      currentAccount: () => channelId,
      setError,
    });
  const history = tools?.some((tool) => reader(tool) === 'list_messages' && readable(tool));
  return (
    <>
      {toolConfirmation}
      <ConnectorTools
        installationId={installationId}
        busy={busy || toolBusy.size > 0}
        tools={tools}
        toolsLoading={toolsLoading}
        toolsError={toolsError || error}
        enablingAll={false}
        onToggleTool={toggleTool}
        toolBusy={toolBusy}
        onLoadTools={() => {
          setError('');
          void loadTools(installationId, true);
        }}
        actions={
          appId && (
            <button
              type="button"
              className={styles.link}
              onClick={() =>
                window.open(
                  'https://open.feishu.cn/app/' + appId + '/auth',
                  '_blank',
                  'noopener,noreferrer',
                )
              }
            >
              {t('fsPermissions')}
              <Icon
                className="connector-line-icon"
                name="arrow-up-right-16"
                width="16"
                height="16"
                aria-hidden="true"
              />
            </button>
          )
        }
        searchLabel={(tool) => {
          const name = reader(tool);
          return name ? t(labels[name]) : '';
        }}
        renderAction={(tool) => {
          const name = reader(tool);
          return (
            name && (
              <button
                type="button"
                className={styles.link}
                aria-label={t(labels[name])}
                title={t(labels[name])}
                disabled={busy || toolsLoading || !!toolBusy.size || !readable(tool)}
                onClick={() => setSelected(name)}
              >
                {t('fsPreview')}
              </button>
            )
          );
        }}
      >
        <p className={styles.note}>{t('fsToolsHint')}</p>
      </ConnectorTools>
      {selected && (
        <ToolPreview
          initial={selected}
          request={request}
          channelId={channelId}
          history={history}
          close={() => setSelected(undefined)}
        />
      )}
    </>
  );
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
const text = (value: unknown) => (typeof value === 'string' ? value : '');
function message(row: Record<string, unknown>) {
  const body = text(record(row.body).content);
  if (!body) return text(row.msg_type);
  try {
    return text(record(JSON.parse(body)).text) || body;
  } catch {
    return body;
  }
}

function ToolPreview({
  initial,
  request,
  channelId,
  history,
  close,
}: {
  initial: FeishuReadTool;
  request: BotRequest;
  channelId: string;
  history?: boolean;
  close: () => void;
}) {
  const [query, setQuery] = useState<FeishuRead>({ tool: initial });
  const [output, setOutput] = useState<Record<string, unknown>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const read = useMemoizedFn(async (query: FeishuRead) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setQuery(query);
    setBusy(true);
    setError('');
    setOutput(undefined);
    try {
      const result = await request(
        { tool: { channel_id: channelId, command: { read: query } } },
        controller.signal,
      );
      if (!result.tools?.output) throw new Error();
      if (!controller.signal.aborted) setOutput(result.tools.output);
    } catch (e) {
      if (!controller.signal.aborted) setError(feishuError(e, query.tool));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  });
  useEffect(() => {
    if (initial === 'list_chats') void read({ tool: initial });
    return () => active.current?.abort();
  }, [initial, read]);
  const data = record(output?.data);
  const rows = Array.isArray(data.items) ? data.items.map(record) : undefined;
  const next = data.has_more === true && text(data.page_token);
  const chat = query.tool === 'list_chats' || query.tool === 'search_chats';
  const title = t(labels[query.tool]);
  return (
    <Dialog open onClose={close} aria-label={title} className={styles.dialog}>
      <h2>{title}</h2>
      {query.tool !== 'list_chats' && (
        <form
          className={styles.query}
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && query.target?.trim())
              void read({ tool: query.tool, target: query.target.trim() });
          }}
        >
          <input
            autoFocus
            required
            disabled={busy}
            aria-label={t(prompts[query.tool])}
            placeholder={t(prompts[query.tool])}
            value={query.target ?? ''}
            onChange={(event) => {
              setQuery({ tool: query.tool, target: event.target.value });
              setOutput(undefined);
              setError('');
            }}
          />
          <button type="submit" className={styles.primary} disabled={busy || !query.target?.trim()}>
            {t('fsQuery')}
          </button>
        </form>
      )}
      {busy && <p role="status">{common('loading')}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {output && (
        <div className={styles.results}>
          {rows ? (
            rows.length ? (
              rows.map((row, index) => {
                const id = text(chat ? row.chat_id : row.message_id);
                return (
                  <div key={id || index}>
                    <span>
                      {chat ? text(row.name) : message(row)}
                      <small>{id}</small>
                    </span>
                    {chat && history && id && (
                      <button
                        type="button"
                        className={styles.link}
                        onClick={() => void read({ tool: 'list_messages', target: id })}
                      >
                        {t('fsHistory')}
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <p>{t('fsEmpty')}</p>
            )
          ) : (
            <pre>{text(output.markdown) || JSON.stringify(output, null, 2)}</pre>
          )}
        </div>
      )}
      <footer className={styles.actions}>
        {next && (
          <button
            type="button"
            className={styles.link}
            onClick={() => void read({ ...query, page_token: next })}
          >
            {t('fsNext')}
          </button>
        )}
        {error && query.tool === 'list_chats' && (
          <button type="button" className={styles.secondary} onClick={() => void read(query)}>
            {common('retry')}
          </button>
        )}
        <button type="button" className={styles.secondary} onClick={close}>
          {common('close')}
        </button>
      </footer>
    </Dialog>
  );
}
