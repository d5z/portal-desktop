import type { HomeConnectorAPI, HomeConnectorTool } from '../../../shared/home/api';
import { useEffect, useRef, useState } from 'react';
import type { BotReadTool, BotToolCommand, BotTools } from '../../../shared/home/connectors';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { ConnectorToolList } from './connector-detail';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}
function text(value: unknown) {
  return typeof value === 'string' ? value : '';
}
function message(item: Record<string, unknown>) {
  const content = text(record(item.body).content);
  try {
    return text(record(JSON.parse(content)).text) || content;
  } catch {
    return content || text(item.msg_type);
  }
}
export function FeishuTools({
  tools,
  api,
  busy,
  send,
  appId,
}: {
  tools: BotTools;
  api?: HomeConnectorAPI;
  busy: boolean;
  appId?: string;
  send: (command: BotToolCommand) => Promise<BotTools | undefined>;
}) {
  const labels = {
    list_chats: t('botListChats'),
    search_chats: t('botSearchChats'),
    list_messages: t('botListMessages'),
    get_message: t('botGetMessage'),
    get_wiki_node: t('botWiki'),
    fetch_document: t('botDoc'),
  } as const;
  const prompts = {
    search_chats: t('botChatName'),
    list_messages: t('botChatId'),
    get_message: t('botMessageId'),
    get_wiki_node: t('botWikiId'),
    fetch_document: t('botDocId'),
  } as const;

  const [expanded, expand] = useState(true);
  const [selected, select] = useState<BotReadTool>();
  const [target, setTarget] = useState('');
  const [error, fail] = useState('');
  const [output, show] = useState<Record<string, unknown>>();
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected || error) preview.current?.scrollIntoView({ block: 'nearest' });
  }, [selected, output, error]);
  const data = record(output?.data);
  const items = Array.isArray(data.items) ? data.items.map(record) : undefined;
  const next = data.has_more === true ? text(data.page_token) : '';
  const installation = tools.installation_id;
  const [catalog, setCatalog] = useState<HomeConnectorTool[]>([]);
  const [saving, setSaving] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (installation && api) {
      let remaining = 10;
      const load = () =>
        api
          .tools(installation)
          .then((items) => {
            if (cancelled) return;
            const bound = items.filter(
              (item) =>
                item.connection_id === tools.channel_id &&
                item.action.startsWith('feishu_app_bot.'),
            );
            if (!bound.length) throw Error();
            setCatalog(bound);
          })
          .catch(() => {
            if (cancelled) return;
            if (remaining-- > 0) timer = setTimeout(load, 2000);
            else fail(t('botKitError'));
          });
      void load();
    }
    return () => {
      clearTimeout(timer);
      cancelled = true;
      alive.current = false;
    };
  }, [api, installation, tools]);
  async function toggle(item: HomeConnectorTool) {
    if (!api || !installation || busy || saving) return;
    const write = !item.enabled && !item.read_only;
    if (write && !window.confirm(t('enableWriteToolConfirm', { name: item.action }))) return;
    if (!alive.current) return;
    reset();
    setSaving(true);
    try {
      const updated = await api.setTool(installation, {
        component_id: item.component_id,
        connection_id: item.connection_id,
        export: item.export,
        contract_digest: item.contract_digest,
        request_id: crypto.randomUUID(),
        expected_revision: item.revision,
        enabled: !item.enabled,
        confirm_write: write,
      });
      setCatalog((rows) => rows.map((r) => (r === item ? updated : r)));
    } catch {
      fail(t('botToggleError'));
    } finally {
      setSaving(false);
    }
  }
  const canRead = (name: BotReadTool) =>
    catalog.some((i) => i.action === 'feishu_app_bot.' + name && i.available && i.enabled);
  function reset(tool?: BotReadTool, value = '') {
    select(tool);
    setTarget(value);
    show(undefined);
    fail('');
  }
  async function request(command: Extract<BotToolCommand, { read: unknown }>) {
    show(undefined);
    fail('');
    try {
      const result = await send(command);
      if (!result || ('read' in command && !result.output)) throw Error();
      show(result.output);
    } catch (e) {
      fail(
        record(e).code === 'feishu_bot_permission_denied'
          ? t('botPermission') +
              ' ' +
              {
                list_chats: 'im:chat:read',
                search_chats: 'im:chat:read',
                list_messages: 'im:message:readonly + im:message.group_msg',
                get_message: 'im:message:readonly + im:message.group_msg',
                get_wiki_node: 'wiki:node:read',
                fetch_document: 'docx:document:readonly',
              }[command.read.tool]
          : t('botQueryError'),
      );
    }
  }
  function read(tool: BotReadTool, value = '', page?: string) {
    reset(tool, value);
    void request({ read: { tool, target: value || undefined, page_token: page } });
  }
  const prompt = selected && selected !== 'list_chats' ? prompts[selected] : '';
  return (
    <section className="connector-tools-section" aria-label={commonText('tools')}>
      <div className="connector-section-heading">
        <h4>{commonText('tools')}</h4>
        {appId && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              window.open(
                'https://open.feishu.cn/app/' + appId + '/auth',
                '_blank',
                'noopener,noreferrer',
              )
            }
          >
            {t('botAppPermissions')}
          </button>
        )}
      </div>
      <p className="field-help">{t('botScopeHint')}</p>
      {!installation || !api || !catalog.length ? (
        <p role="status" className="field-help">
          {busy || (installation && api && !error) ? commonText('loading') : t('botKitError')}
        </p>
      ) : (
        <>
          <div className="connector-tools">
            <button
              type="button"
              className="connector-tools-toggle"
              aria-expanded={expanded}
              disabled={busy}
              onClick={() => {
                expand(!expanded);
                reset();
              }}
            >
              {t('enabledCount', {
                length: catalog.filter((item) => item.enabled).length,
                length2: catalog.length,
              })}
              <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
            </button>
            {expanded && (
              <ConnectorToolList
                tools={catalog}
                searchText={(item) =>
                  item.action +
                  ' ' +
                  item.description +
                  ' ' +
                  (labels[item.action.slice('feishu_app_bot.'.length) as BotReadTool] ?? '')
                }
                renderTool={(item) => {
                  const name = item.action.slice('feishu_app_bot.'.length) as BotReadTool;
                  const label = Object.hasOwn(labels, name) ? labels[name] : undefined;
                  return (
                    <div className="connector-tool" key={item.export}>
                      <span style={{ flex: 1 }}>
                        <strong>{item.action}</strong>
                        <small>
                          {t(item.read_only ? 'readOnly' : 'canModifyThirdPartyData')} ·{' '}
                          {label || item.description}
                        </small>
                      </span>
                      {label && item.read_only && (
                        <button
                          type="button"
                          disabled={!item.enabled || !item.available || busy || saving}
                          aria-label={label}
                          onClick={() => (name === 'list_chats' ? read(name) : reset(name))}
                        >
                          {t('botRead')}
                        </button>
                      )}
                      <input
                        type="checkbox"
                        role="switch"
                        checked={item.enabled}
                        disabled={busy || saving || !item.account_authorized}
                        aria-label={item.action}
                        onChange={() => void toggle(item)}
                      />
                    </div>
                  );
                }}
              />
            )}
          </div>
          <div ref={preview}>
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
            {selected && canRead(selected) && (
              <div className="connector-preview" aria-live="polite">
                <div className="connector-section-heading">
                  <strong>{labels[selected]}</strong>
                  <button disabled={busy} type="button" onClick={() => reset()}>
                    {commonText('close')}
                  </button>
                </div>
                {prompt && (
                  <form
                    className="connector-action-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      read(selected, target.trim());
                    }}
                  >
                    <input
                      required
                      aria-label={prompt}
                      placeholder={prompt}
                      value={target}
                      maxLength={selected === 'search_chats' ? 64 : 128}
                      disabled={busy}
                      onChange={(e) => reset(selected, e.target.value)}
                    />
                    <button type="submit" disabled={busy || !target.trim()}>
                      {t('botRun')}
                    </button>
                  </form>
                )}
                {busy && <p>{commonText('loading')}</p>}
                {output && (
                  <div style={{ maxHeight: 280, overflow: 'auto', overflowWrap: 'anywhere' }}>
                    {items ? (
                      items.length ? (
                        items.map((item, index) => {
                          const chat = selected === 'list_chats' || selected === 'search_chats';
                          const id = text(chat ? item.chat_id : item.message_id);
                          return (
                            <div className="connector-tool" key={id || index}>
                              <span>
                                <strong>{chat ? text(item.name) : message(item)}</strong>
                                <small>{id}</small>
                              </span>
                              {chat && id && canRead('list_messages') && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => read('list_messages', id)}
                                >
                                  {t('botHistory')}
                                </button>
                              )}
                            </div>
                          );
                        })
                      ) : (
                        <p>{t('botEmpty')}</p>
                      )
                    ) : (
                      <pre style={{ whiteSpace: 'pre-wrap' }}>
                        {text(output.markdown) || JSON.stringify(output, null, 2)}
                      </pre>
                    )}
                    {next && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => read(selected, target, next)}
                      >
                        {t('botMore')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
