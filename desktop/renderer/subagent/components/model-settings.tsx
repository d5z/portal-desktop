import { llmPaths } from '../../../shared/llm';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { SettingsItem, type SettingsDetail } from '../../shared/components/settings-surface';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import { ChatSettings } from '../../chat/components/settings';
import { ChatState, type ChatRuntime, type ConfigResult, type LlmConfig } from '../../chat/models/chat';
import { errorText } from '../../shared/models/store';
import { workRunGroupLimit } from '../../../shared/work/executor';
import type { SubagentConfig, SubagentSetup, SubagentStatus } from '../../../shared/subagent';
import type { AppModel } from '../../app/models/app';
import { beingModelRequest } from '../services/being-model-network';
import { readLlmResponse } from '../../chat/services/llm-response';
import { defaultThinkingLevels, type DefaultThinking } from '../../../shared/subagent-model';

const thinkingLabels: Record<string, string> = { off: '关闭', minimal: '最低', low: '低', medium: '中等', high: '高', xhigh: '很高', max: '最高' };
const emptyCustom: SubagentSetup = { provider: 'portal-custom', model: '', base_url: '', api: 'openai-completions', api_key: '', thinking: 'medium' };

export function SubagentModelSettings({ app, embedded = false, onBusyChange, onDetailChange }: {
  app: AppModel;
  embedded?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onDetailChange?: (detail: SettingsDetail | null) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const sourceField = useRef<HTMLSelectElement>(null);
  const returnFocus = useRef(false);
  const [width, setWidth] = usePanelWidth('being', 320);
  const [beingBusy, setBeingBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const busy = beingBusy || applying;
  const requestedTarget = app.modelSettingsTarget;
  const [target, setTarget] = useState<'Heart' | 'subagent'>(requestedTarget || 'Heart');
  const targetId = useId();
  const [editing, setEditing] = useState(false);
  const [config, setConfig] = useState<SubagentConfig | null>(null);
  const [configError, setConfigError] = useState('');
  const configRevision = useRef(0);
  const [mode, setMode] = useState<'inherit' | 'custom'>('inherit');
  const [concurrency, setConcurrency] = useState('');
  const [defaultThinking, setDefaultThinking] = useState<DefaultThinking>('medium');
  const [status, setStatus] = useState<SubagentStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const statusRevision = useRef(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [custom, setCustom] = useState(emptyCustom);
  useEffect(() => { closeButton.current?.focus(); }, []);
  useEffect(() => { if (requestedTarget) setTarget(requestedTarget); }, [requestedTarget]);
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const refreshStatus = useCallback(async () => {
    const revision = ++statusRevision.current;
    try {
      if (!app.api.subagentStatus) throw new Error('状态接口尚未加载，请重启客户端以加载更新。');
      const next = await app.api.subagentStatus();
      if (revision === statusRevision.current) {
        setStatus(next);
        setStatusError('');
      }
    } catch (error) {
      if (revision === statusRevision.current) setStatusError(errorText(error));
    }
  }, [app]);
  const refreshConfig = useCallback(async () => {
    const revision = ++configRevision.current;
    try {
      const next = await app.api.subagentConfig();
      if (revision === configRevision.current) { setConfig(next); setConfigError(''); }
    } catch (error) {
      if (revision === configRevision.current) { setConfig(null); setConfigError(errorText(error)); }
    }
  }, [app]);
  useEffect(() => {
    void refreshConfig();
    void refreshStatus();
    const unsubscribeTasks = app.api.onSceneTasks?.(() => { void refreshStatus(); });
    const unsubscribePortal = app.api.onPortal?.(() => { void refreshConfig(); void refreshStatus(); });
    return () => { configRevision.current += 1; statusRevision.current += 1; unsubscribeTasks?.(); unsubscribePortal?.(); };
  }, [app, refreshConfig, refreshStatus]);

  const leaveEditor = useCallback(() => {
    setEditing(false);
    setCustom(current => ({ ...current, api_key: '' }));
    setError('');
    returnFocus.current = true;
  }, []);
  useLayoutEffect(() => {
    if (target !== 'subagent' || !editing) return;
    onDetailChange?.({ id: 'subagent/editor', title: '更换 subagent 模型', back: leaveEditor });
    return () => onDetailChange?.(null);
  }, [editing, leaveEditor, onDetailChange, target]);
  useEffect(() => {
    if (target === 'subagent' && editing) sourceField.current?.focus({ preventScroll: true });
  }, [editing, target]);
  useEffect(() => {
    if (target === 'subagent' && !busy && !editing && returnFocus.current && changeButton.current) {
      changeButton.current.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [busy, editing, target]);

  const canConfigureBeing = app.hasToken;
  const endpoint = canConfigureBeing ? app.snapshot?.settings.endpoint : undefined;
  const beingModel = app.beingModel;
  const being = useMemo(() => {
    const state = new ChatState(beingModel);
    let revision = 0;
    const runtime: Pick<ChatRuntime, 'loadLlmConfig' | 'applyConfigChange'> & Partial<Pick<ChatRuntime, 'request'>> = {
      request: (path, init) => beingModelRequest(endpoint, path, init),
      async loadLlmConfig() {
        const request = ++revision;
        state.configLoading = true;
        state.configStatus = '';
        state.changed();
        try {
          if (!app.hasToken) throw new Error('当前连接无法配置 Being 模型。');
          const response = await beingModelRequest(endpoint, llmPaths.config);
          const config = await readLlmResponse<LlmConfig>(response);
          if (!response.ok) throw new Error(config.error || '无法读取 Being 模型配置。');
          if (request === revision) {
            state.config = config;
            if (state.beingModel.current === undefined) state.beingModel.setCurrent(config);
          }
        } catch (error) {
          if (request === revision) { state.configStatus = errorText(error); state.configStatusClass = 'error'; }
        } finally {
          if (request === revision) { state.configLoading = false; state.changed(); }
        }
      },
      async applyConfigChange(patch) {
        ++revision;
        state.configLoading = false;
        try {
          if (!app.hasToken) throw new Error('当前连接无法配置 Being 模型。');
          const response = await beingModelRequest(endpoint, llmPaths.config, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
          });
          const data = await readLlmResponse<ConfigResult>(response);
          const result = { ...data, ok: response.ok && data.ok && !data.needs_key, http_status: data.http_status || response.status };
          if ((result.ok || result.rolled_back) && result.config) {
            state.config = result.config;
            if (typeof patch.model === 'string') state.beingModel.confirm(result.config);
          }
          state.configStatus = result.ok ? (result.rolled_back ? '已恢复上次可用配置' : 'Being 模型已更新') : result.error || '设置未能保存';
          state.configStatusClass = result.ok ? 'success' : 'error';
          return result;
        } catch (error) {
          state.configStatus = errorText(error);
          state.configStatusClass = 'error';
          return { ok: false };
        } finally { state.changed(); }
      },
    };
    return { state, runtime, dispose: () => { ++revision; } };
  }, [app, endpoint, beingModel]);

  useEffect(() => () => being.dispose(), [being]);
  const close = () => { if (!busy) app.closeSubagentSettings(); };
  const openEditor = () => {
    if (!config) return;
    setMode(config.inherit_model ? 'inherit' : 'custom');
    setConcurrency(String(config.max_concurrent ?? workRunGroupLimit));
    setDefaultThinking(config.default_thinking ?? 'medium');
    setCustom(config.inherit_model ? emptyCustom : {
      provider: config.provider || emptyCustom.provider, model: config.model, base_url: config.base_url,
      api: config.api || emptyCustom.api, thinking: config.thinking, api_key: '',
    });
    setNotice('');
    setEditing(true);
  };
  const save = async () => {
    if (busy || !app.snapshot) return;
    setApplying(true); setError(''); setNotice('');
    try {
      const next = await app.api.save({ ...app.snapshot.settings, subagentConcurrency: Number(concurrency),
        ...(mode === 'custom' ? { subagentSetup: custom, subagentInherit: false } : { subagentInherit: true, subagentDefaultThinking: defaultThinking }) });
      app.applySnapshot(next, true);
      await Promise.all([refreshConfig(), refreshStatus()]);
      leaveEditor();
      setNotice('模型验证成功，已应用并重启 Portal。');
    } catch (error) { setError(errorText(error)); }
    finally { setApplying(false); }
  };
  const configured = Boolean(config?.provider && config.model);
  const ready = Boolean(configured && config?.enabled !== false && config?.api_key_configured && status?.ready && !statusError);
  const source = config?.inherit_model ? '自部署模型（默认）' : config?.provider === 'portal-custom' ? '自定义接口' : config?.provider;
  const thinking = config?.inherit_model ? config.default_thinking ?? config.thinking : config?.thinking;
  const credentials = config?.inherit_model
    ? config.api_key_configured ? 'Being 自动认证' : '连接凭据未就绪'
    : config?.api_key_configured ? 'API 密钥已保存' : '未保存 API 密钥';
  const updateCustom = (patch: Partial<SubagentSetup>) => setCustom(current => ({ ...current, ...patch }));
  const Panel = embedded ? 'div' : WorkspaceDrawer;
  return <Panel id="subagent-model-panel" ref={panel} className={embedded ? 'embedded-model-settings' : undefined} style={embedded ? undefined : { width, flexBasis: width }}>
    {!embedded && <PanelResizeHandle panel={panel} label="调整模型设置宽度" width={width} onResize={setWidth} initial={320} min={240} max={640} reserve={396} />}
    <aside id="settings-panel" aria-label="模型设置" onKeyDown={event => { if (!embedded && event.key === 'Escape') { event.stopPropagation(); close(); } }}>
      <div className="settings-header panel-header" hidden={embedded}>
        <div><div className="settings-title-line"><h2>模型设置</h2></div><p>Being 与 subagent 模型</p></div>
        <button ref={closeButton} type="button" className="btn-close" aria-label="关闭模型设置" disabled={busy} onClick={close}>✕</button>
      </div>
      <SegmentedTabs className="model-targets" label="模型配置对象" value={target}
        options={([['Heart', 'Being 模型'], ['subagent', 'subagent']] as const)
          .map(([value, label]) => ({ value, label, disabled: busy, id: `${targetId}-${value}`, controls: `${targetId}-${value}-panel` }))}
        onChange={setTarget} />
      <div id={`${targetId}-Heart-panel`} role="tabpanel" aria-labelledby={`${targetId}-Heart`} hidden={target !== 'Heart'}>
        {canConfigureBeing ? <ChatSettings state={being.state} runtime={being.runtime} onDetailChange={target === 'Heart' ? onDetailChange : undefined}
        open contentOnly target="Heart" staged={false} pending={false} close={close} onBusy={setBeingBusy} /> :
          <div className="settings-section-card">
            <SettingsItem label="模型配置暂不可用"
              description={app.beingConnected ? '当前连接可收发消息。更换模型需要 Being 的直连凭据。' : '连接 Being 后即可配置模型。'}>
              {app.beingConnected && <button type="button" className="button" disabled={!!app.homeBusy}
                onClick={() => void app.homeAction('retry-being')}>
                {app.homeBusy === 'retry-being' ? '正在检查…' : '检查连接'}
              </button>}
            </SettingsItem>
          </div>}
      </div>
      <div id={`${targetId}-subagent-panel`} role="tabpanel" aria-labelledby={`${targetId}-subagent`} hidden={target !== 'subagent'}>
      <div className="settings-body llm-route-settings" aria-busy={applying}>
      {!editing ? <>
        <section className="llm-current" aria-label="当前 subagent 模型">
          <div className="llm-current-top">
            <div className="current-model-caption">
              <span className={`model-indicator${ready ? '' : ' missing-key'}`} aria-hidden="true" />
              {ready ? '当前使用' : config?.enabled === false ? '未启用' : configured ? '已保存' : '模型配置'}
            </div>
            <button ref={changeButton} type="button" className="llm-custom-link" disabled={busy || !config && !configError}
              onClick={configError ? () => { void refreshConfig(); void refreshStatus(); } : openEditor}>
              {configError ? '重试' : configured ? '更换' : '配置'}
            </button>
          </div>
          <h3 className="model-name">{config?.model || (configError ? '无法读取模型配置' : config ? '尚未配置模型' : '正在读取模型…')}</h3>
          {configured && <>
            <div className="model-detail">{[source, config?.inherit_model ? undefined : config?.api].filter(Boolean).join(' · ')}</div>
            <p className="hint">{[thinking && `思考强度 ${thinkingLabels[thinking] || thinking}`, config?.max_concurrent && `最多并发 ${config.max_concurrent} 项`, credentials].filter(Boolean).join(' · ')}</p>
          </>}
        </section>
        {notice && <p role="status">{notice}</p>}
        {(configError || statusError || status && status.health !== 'ok') && <section
          className={`subagent-health-status${configError || statusError || status?.health === 'error' ? ' error' : ''}`}
          aria-label="subagent 状态" role="alert">
          {!configError && <strong>{statusError ? '无法读取运行状态' : status?.health === 'warning' ? '执行环境尚未就绪' : '运行状态异常'}</strong>}
          <p>{configError || statusError || status?.message}</p>
          {!configError && !statusError && status?.lastTask?.error && <p>{status.lastTask.error}</p>}
        </section>}
      </> : <form className="subagent-custom-editor" aria-label="subagent 配置" onSubmit={event => { event.preventDefault(); void save(); }}>
        <label className="field-label" htmlFor="subagent-source">模型来源</label>
        <select ref={sourceField} id="subagent-source" className="field-input" value={mode} onChange={event => { setMode(event.target.value as typeof mode); setError(''); }} disabled={busy}>
          <option value="inherit">自部署模型（默认）</option><option value="custom">自定义 subagent</option>
        </select>
        <p className="field-help">{mode === 'inherit' ? '使用 glm5.3flash，通过当前 Being 连接自动认证，无需填写模型密钥。' : '只影响 subagent，不改动 Being 模型。密钥留空时，沿用本机为同一 Being、同一接口保存的密钥。'}</p>
        {mode === 'custom' && <>
          <label className="field-label" htmlFor="subagent-custom-provider">服务商</label>
          <select id="subagent-custom-provider" className="field-input" value={custom.provider || 'portal-custom'} onChange={event => updateCustom({ provider: event.target.value, api_key: '' })} disabled={busy}>
            {['portal-custom', 'openrouter', 'openai', 'anthropic', 'google', 'groq', 'xai'].map(value => <option key={value} value={value}>{value === 'portal-custom' ? '自定义接口' : value}</option>)}
          </select>
          <label className="field-label" htmlFor="subagent-custom-model">模型名称</label>
          <input id="subagent-custom-model" className="field-input" required value={custom.model} onChange={event => updateCustom({ model: event.target.value })} disabled={busy} />
          {custom.provider === 'portal-custom' && <>
            <label className="field-label" htmlFor="subagent-custom-url">接口地址</label>
            <input id="subagent-custom-url" className="field-input" required type="url" value={custom.base_url || ''} onChange={event => updateCustom({ base_url: event.target.value, api_key: '' })} disabled={busy} spellCheck={false} />
            <label className="field-label" htmlFor="subagent-custom-api">接口协议</label>
            <select id="subagent-custom-api" className="field-input" value={custom.api || 'openai-completions'} onChange={event => updateCustom({ api: event.target.value })} disabled={busy}>
              {['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'].map(value => <option key={value}>{value}</option>)}
            </select>
          </>}
          <label className="field-label" htmlFor="subagent-custom-key">API 密钥</label>
          <input id="subagent-custom-key" className="field-input" type="password" autoComplete="off" placeholder="输入新密钥；留空沿用同接口凭据" value={custom.api_key} onChange={event => updateCustom({ api_key: event.target.value })} disabled={busy} />
        </>}
        <label className="field-label" htmlFor="subagent-custom-thinking">思考强度</label>
        <select id="subagent-custom-thinking" className="field-input" value={mode === 'inherit' ? defaultThinking : custom.thinking}
          onChange={event => { if (mode === 'inherit') setDefaultThinking(event.target.value as DefaultThinking); else updateCustom({ thinking: event.target.value }); setNotice(''); }} disabled={busy}>
          {(mode === 'inherit' ? defaultThinkingLevels : ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).map(value => <option key={value} value={value}>{thinkingLabels[value]}</option>)}
        </select>
        <label className="field-label" htmlFor="subagent-concurrency">最大并发任务数</label>
        <input id="subagent-concurrency" className="field-input" type="number" min={1} step={1} required
          value={concurrency} onChange={event => setConcurrency(event.target.value)} disabled={busy} />
        <p className="field-help">本机所有对话共享。超出名额的事项会排队，空位释放后自动启动。</p>
        <p className="field-help">验证成功后会重启 Portal，运行中的任务可能中断。验证失败时保留原配置。</p>
        {error && <section className="subagent-health-status error" role="alert"><strong>subagent 配置未应用</strong><p>{error}</p></section>}
        <div className="settings-actions">
          <button type="button" className="llm-custom-link" disabled={busy} onClick={leaveEditor}>取消</button>
          <button type="submit" className="btn-apply" disabled={busy}>{applying ? '正在验证并应用…' : '验证并应用 subagent 配置'}</button>
        </div>
      </form>}
      </div></div>
    </aside>
  </Panel>;
}
