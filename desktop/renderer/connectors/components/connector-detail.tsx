import { EmptyResults } from '../../shared/components/empty-results';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  HomeConnectorAccount, HomeConnectorBeingAccess, HomeConnectorCatalogItem, HomeConnectorDetail, HomeConnectorEnableState,
  HomeConnectorInstallation, HomeConnectorPreview, HomeConnectorTool, HomeLocalKitDetail,
} from '../../../shared/home';
import type { KitTool, LocalKit } from '../../../shared/types';
import { Icon } from '../../shared/icons/icon';
import { ConnectorIcon } from '../../shared/components/connector-icon';
import {
  accountInstallation, isLocalKit, isWeixinPreview, localSourceId, pendingStatuses, toolKey, type ToggleTool,
} from '../models/catalog';

const statusLabels = {
  awaiting_account: '等待账号授权', preparing: '正在准备工具', ready: '工具已就绪',
  needs_auth: '需要重新连接', paused: '工具已暂停', failed: '连接或工具准备失败',
  unknown: '结果待确认', expired: '连接已过期', cancelled: '连接已取消',
  degraded: '部分工具运行异常', waiting_device: '等待运行设备连接',
  unsupported_auth_channel: '当前运行环境不支持此认证方式', blocked: '工具运行被阻止',
  disabled: '工具已暂停', removed: '应用已移除',
} satisfies Record<HomeConnectorInstallation['status'] | HomeConnectorEnableState['status'], string>;
const statusLabel = (status: HomeConnectorInstallation['status'] | HomeConnectorEnableState['status']) => statusLabels[status] || '状态待确认';
const runtimeTabLabel = (runtime: string) => runtime === 'local' ? '本地' : '云端';

const ConnectorToolRow = memo(function ConnectorToolRow({ installationId, tool, disabled, onToggle }: {
  installationId: string; tool: HomeConnectorTool; disabled: boolean; onToggle: { current: ToggleTool };
}) {
  return <label className="connector-tool">
    <span><strong>{tool.action || tool.export.replaceAll('_', ' ')}</strong><small>{tool.read_only ? '只读' : '会修改第三方数据'} · {tool.description}</small>{!tool.account_authorized && <small>账号权限不足，需重新授权或核对安装范围。</small>}{tool.enabled && tool.account_authorized && !tool.available && <small>已开启，当前尚不可调用。</small>}</span>
    <input type="checkbox" role="switch" aria-label={tool.export} checked={tool.enabled} disabled={disabled} onChange={event => onToggle.current(installationId, tool, event.target.checked)} />
  </label>;
});

function ConnectorToolList<T>({ tools, searchText, renderTool, declared }: {
  tools: readonly T[]; searchText: (tool: T) => string; renderTool: (tool: T) => ReactNode; declared?: boolean;
}) {
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const keywords = query.toLowerCase().split(/[\s._-]+/).filter(Boolean);
  const visibleTools = keywords.length ? tools.filter(tool => {
    const text = searchText(tool).toLowerCase();
    return keywords.every(keyword => text.includes(keyword));
  }) : tools;

  return <>
    <label className="connector-search connector-tool-search">
      <Icon className="connector-line-icon" name="search-20" aria-hidden="true" />
      <input type="search" aria-label="搜索工具" placeholder="按名称或描述搜索工具" value={query} onChange={event => {
        setQuery(event.target.value);
        if (list.current) list.current.scrollTop = 0;
      }} />
    </label>
    {visibleTools.length > 0 ? <div className="connector-tool-list" ref={list} role={declared ? 'list' : undefined}>{visibleTools.map(renderTool)}</div>
      : <EmptyResults compact title={keywords.length ? '没有匹配的工具' : '暂无工具'}
        description={keywords.length ? '试试工具名称或描述里的其他关键词。' : '有可用工具时，会显示在这里。'}
        action={keywords.length ? { label: '清除搜索', onClick: () => setQuery('') } : undefined} />}
  </>;
}

export function ConnectorDetailView({ kit, detail, autoChannel, localKit, localDetail, localKitsReady, localKitsError, localInstallAvailable, localPreparing, onInstallLocal, onDeleteLocal, installations, accountId, onAccount, preview, flow, method, values, adopt, busy, toolBusy, toolToggleRef, onConnect, onValue, onAdopt, onConfirm, onAdvance, onCancel, onOpenAuthorization, beingAccess, onRestoreConnection, tools, toolsLoading, toolsError, toolConfirmation, enablingAll, onEnableAll, onLoadTools, removalPending, onRemove, onDisconnect }: {
  kit: HomeConnectorCatalogItem; detail: HomeConnectorDetail; autoChannel?: ReactNode; localKit?: LocalKit; localDetail?: HomeLocalKitDetail; localKitsReady: boolean; localKitsError: string; localInstallAvailable: boolean; localPreparing: boolean; onInstallLocal: () => void; onDeleteLocal: (kit: LocalKit) => void; installations: HomeConnectorInstallation[]; accountId?: string; onAccount: (account: HomeConnectorAccount) => void;
  preview?: HomeConnectorPreview; flow?: HomeConnectorEnableState; method?: string; values: Record<string, string>; adopt: boolean; busy: boolean; toolBusy: Set<string>; toolToggleRef: { current: ToggleTool };
  onConnect: (account?: HomeConnectorAccount, method?: string) => void; onValue: (name: string, value: string) => void; onAdopt: (value: boolean) => void;
  onConfirm: () => void; onAdvance: () => void; onCancel: () => void; onOpenAuthorization: () => void;
  beingAccess?: HomeConnectorBeingAccess; onRestoreConnection: (id: string) => void; tools?: HomeConnectorTool[]; toolsLoading: boolean; toolsError: string; toolConfirmation?: ReactNode; enablingAll: boolean; onEnableAll?: () => void;
  onLoadTools: (id: string, force?: boolean) => void; removalPending: boolean; onRemove: (account: HomeConnectorAccount) => void; onDisconnect: () => void;
}) {
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [skillsExpanded, setSkillsExpanded] = useState(false);
  const account = detail.accounts.find(item => item.id === accountId);
  const installation = accountInstallation(account, installations);
  const installationId = installation?.id;
  const connected = Boolean(installation);
  const hasOAuth2 = detail.methods.some(item => item.method === 'oauth2');
  const fields = detail.pairing === 'weixin_qr' ? [] : detail.methods.find(item => item.method === method)?.fields || [];
  const fallbackMethods = ['api_key', 'custom_credential'].flatMap(method => detail.methods.filter(item => item.method === method));
  const credentialPreview = preview && !isWeixinPreview(preview) ? preview : undefined;
  const showFallback = detail.pairing !== 'weixin_qr' && !hasOAuth2 && (!account || method === '');
  const flowError = flow && ['failed', 'needs_auth', 'expired'].includes(flow.status);
  const skills = detail.skills || [];
  const visibleSkills = skillsExpanded ? skills : skills.slice(0, 5);
  const localTools = localKit?.tools ?? localDetail?.tools ?? [];
  useEffect(() => {
    setSkillsExpanded(false);
  }, [kit.release_id, accountId, installationId]);
  if (isLocalKit(kit)) return <div className="connector-detail connector-local-detail">
    <div className="connector-detail-heading">
      <ConnectorIcon name={kit.name} iconURL={kit.icon_url} />
      <div className="connector-detail-name"><h3>{kit.name}</h3><div className="connector-runtime-tabs" aria-label="运行环境"><span className="connector-runtime-tab">本地</span></div></div>
      <div className="connector-detail-actions">
        {localKit ? <button className="danger" type="button" onClick={() => onDeleteLocal(localKit)} disabled={busy}>卸载本机 Kit</button> : <button type="button" onClick={onInstallLocal} disabled={busy || localPreparing || !localKitsReady || !localInstallAvailable}>{localPreparing ? '正在准备…' : '安装'}</button>}
      </div>
    </div>
    {kit.description && <p className="connector-detail-description">{kit.description}</p>}
    {localKit?.problem && <p className="form-error" role="alert">{localKit.problem}</p>}
    {!localKit && !localInstallAvailable && <p className="field-help" role="status">{kit.unavailable_reason || (localDetail?.bundle ? '此应用当前不可安装。' : '此 Kit 暂无可用的安装包。')}</p>}
    <section className="connector-tools-section" aria-label="工具">
      <h4>工具</h4>
      {!localKit && Boolean(localDetail?.tools.length) && <p className="field-help">以下为发布的工具声明，安装到本机后可使用。</p>}
      {localTools.length ? <div className="connector-tools">
        <button className="connector-tools-toggle" type="button" aria-expanded={toolsExpanded} onClick={() => setToolsExpanded(value => !value)}><span>{localTools.length} 个工具</span><Icon className="connector-line-icon" name="chevron-down" aria-hidden="true" style={{ transform: toolsExpanded ? 'rotate(180deg)' : undefined }} /></button>
        {toolsExpanded && <ConnectorToolList<Pick<KitTool, 'name' | 'description'>> key={kit.release_id} tools={localTools} declared
          searchText={tool => `${tool.name} ${tool.description ?? ''}`}
          renderTool={tool => <div className="connector-tool" role="listitem" key={tool.name}><span><strong>{tool.name}</strong>{tool.description && <small>{tool.description}</small>}</span></div>} />}
      </div> : <p className="field-help">{!localKitsReady ? localKitsError ? '暂时无法显示本机工具。' : '正在读取本机状态…' : localKit ? '此 Kit 未声明工具。' : '安装后可查看此 Kit 提供的本地工具。'}</p>}
    </section>
    <section className="connector-info-section"><h4>信息</h4><dl className="connector-info">
      <div><dt>安装状态</dt><dd>{!localKitsReady ? localKitsError ? '本机状态不可用' : '正在读取…' : localKit ? localKit.problem ? '本机文件异常' : '已安装到本机' : '尚未安装'}</dd></div>
      {(localKit?.version || kit.version) && <div><dt>版本</dt><dd>{localKit?.version || kit.version}</dd></div>}
      {kit.category && <div><dt>分类</dt><dd>{kit.category === 'other' ? '其他' : kit.category}</dd></div>}
    </dl></section>
  </div>;
  return <div className="connector-detail">
    <div className="connector-detail-heading">
      <ConnectorIcon name={detail.name} iconURL={detail.icon_url} /><div className="connector-detail-name"><h3>{detail.name}</h3>{!!kit.runtimes?.length && <div className="connector-runtime-tabs" aria-label="运行环境">{[...new Set(kit.runtimes.map(runtimeTabLabel))].map(label => <span className="connector-runtime-tab" key={label}>{label}</span>)}</div>}</div>
      <div className="connector-detail-actions">
        {!isLocalKit(kit) && <button className="connector-refresh" type="button" aria-label="刷新连接状态" onClick={onAdvance} disabled={busy}><Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" /></button>}
        {localSourceId(kit) && <>{localKit ? <button className="danger" type="button" onClick={() => onDeleteLocal(localKit)} disabled={busy}>卸载本机 Kit</button> : <button type="button" onClick={onInstallLocal} disabled={busy || localPreparing || !localKitsReady || !localInstallAvailable}>{localPreparing ? '正在准备…' : '安装'}</button>}</>}
        {(detail.accounts.length > 0 || removalPending) && <button className="danger" type="button" onClick={onDisconnect} disabled={busy}>断开</button>}
        {!detail.accounts.length && !removalPending && !credentialPreview && (!flow || !pendingStatuses.includes(flow.status)) && detail.methods.length > 0 && <button type="button" onClick={() => onConnect()} disabled={busy}>连接</button>}
      </div>
    </div>
    {kit.description && <p className="connector-detail-description">{kit.description}</p>}
    {detail.reason && <p className="field-help" role="status">{detail.reason === 'kit_connector_full_plan_required' ? '此应用需要完整安装流程，暂不支持快捷连接。' : detail.reason === 'kit_connector_management_disabled' ? '当前环境未开放应用快捷连接。' : '当前没有适用于此应用的认证方式，请检查服务端配置。'}</p>}
    {detail.accounts.length > 0 && <section className="connector-account"><h4>账户</h4><div className="connector-accounts">{detail.accounts.map(item => {
      const installed = accountInstallation(item, installations);
      const accessDisabled = item.id === accountId && beingAccess?.enabled === false;
      const active = item.status !== 'reauth_required' && item.usable && installed?.desired_state === 'enabled' && ['ready', 'degraded'].includes(installed.status) && !accessDisabled;
      const label = active ? '已连接' : item.status === 'reauth_required' ? '需重新连接' : !item.usable ? '未连接' : !installed ? '待启用' : installed.desired_state === 'disabled' || accessDisabled ? '待连接' : statusLabel(installed.status);
      return <div className="connector-account-entry" key={item.id}>
        <button type="button" className="connector-account-row" aria-label={`${item.display_name || 'default'} ${label}`} aria-pressed={item.id === accountId} disabled={busy} onClick={() => onAccount(item)}><span className="connector-account-name"><span>{item.display_name || 'default'}</span></span><strong className={active ? undefined : 'is-disconnected'}>{label}</strong></button>
        {((!item.usable || item.status === 'reauth_required') && detail.methods.length > 0 || item.usable && !installed) && <button type="button" className="connector-account-connect" onClick={() => onConnect(item)} disabled={busy}>{item.usable && item.status !== 'reauth_required' ? '连接账号' : '重新连接'}</button>}
        {item.usable && installed && (installed.desired_state === 'disabled' || accessDisabled) && <button type="button" className="connector-account-connect" onClick={() => onRestoreConnection(installed.id)} disabled={busy || toolsLoading}>连接账号</button>}
        {detail.pairing === 'weixin_qr' && item.usable && item.status !== 'reauth_required' && installed?.desired_state === 'enabled' && !accessDisabled && <button type="button" className="connector-account-connect" onClick={() => onConnect(item)} disabled={busy}>重新连接</button>}
        <button type="button" className="connector-account-connect" aria-label={`移除 ${item.display_name || 'default'}`} onClick={() => onRemove(item)} disabled={busy}>移除</button>
      </div>;
    })}{detail.methods.length > 0 && <button type="button" className="connector-account-add" onClick={() => onConnect()} disabled={busy}><Icon className="connector-line-icon" name="plus" aria-hidden="true" /><span>添加其他账户</span></button>}</div></section>}
    {autoChannel}
    {showFallback && !preview && (!flow || !pendingStatuses.includes(flow.status)) && <div className="connector-connect-panel">{fallbackMethods.map(item => <button className="connector-option" key={item.method} type="button" onClick={() => onConnect(undefined, item.method)} disabled={busy}>{item.method === 'api_key' ? 'API Key' : '自定义凭据'}</button>)}</div>}
    {credentialPreview && <div className="connector-preview"><p>连接成功后，工具会自动准备就绪。</p>{credentialPreview.requires_adoption && <p>接管后，此账号的旧工具入口会停用。</p>}<details open><summary>权限与工具范围</summary><p>初始只读工具：{credentialPreview.read_actions.join('、') || '无'}</p><p>需要明确开启的写工具：{credentialPreview.write_actions.join('、') || '无'}</p><p>第三方授权范围：{credentialPreview.scopes.join('、') || '无额外声明'}</p>{credentialPreview.permission_notes.map(note => <pre key={note}>{note}</pre>)}</details>{fields.map(field => <label className="connector-field" key={field.name}><span>{field.label || field.name}{field.required ? ' *' : ''}</span><input type={field.secret ? 'password' : field.type === 'number' ? 'number' : 'text'} required={field.required} disabled={busy} placeholder={field.placeholder || undefined} autoComplete="off" value={values[field.name] || ''} onChange={event => onValue(field.name, event.target.value)} /><small>{field.description}</small></label>)}{credentialPreview.requires_adoption && <label className="connector-adopt"><input type="checkbox" disabled={busy} checked={adopt} onChange={event => onAdopt(event.target.checked)} />接管并启用</label>}<div className="connector-action-row"><button className="primary" type="button" disabled={busy || credentialPreview.requires_adoption && !adopt || fields.some(field => field.required && !values[field.name]?.trim())} onClick={onConfirm}>连接并启用</button><button type="button" disabled={busy} onClick={onCancel}>取消授权</button></div></div>}
    {!preview && flow && (!account || flow.connection_id === account.id || !detail.accounts.some(item => item.id === flow.connection_id)) && <div className="connector-flow"><p className={flowError ? 'form-error' : undefined} role={flowError ? 'alert' : 'status'}>{statusLabel(flow.status)}</p>{pendingStatuses.includes(flow.status) && <div className="connector-action-row"><button type="button" onClick={onAdvance} disabled={busy}>刷新状态</button>{flow.status === 'awaiting_account' && flow.authorization_url && <button type="button" onClick={onOpenAuthorization} disabled={busy}>继续授权</button>}{!flow.installation_id && <button type="button" onClick={onCancel} disabled={busy}>取消授权</button>}</div>}</div>}
    {connected && installationId && <section className="connector-tools-section" aria-label="工具">
      <div className="connector-section-heading">
        <h4>工具</h4>
        <div className="connector-action-row">
          {(onEnableAll || enablingAll) && <button type="button" disabled={busy || toolsLoading || enablingAll || toolBusy.size > 0} onClick={onEnableAll}>{enablingAll ? '正在开启…' : '全部开启'}</button>}
          <button type="button" className="connector-refresh" aria-label="刷新工具" onClick={() => onLoadTools(installationId, true)} disabled={busy || toolsLoading || enablingAll}><Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" /></button>
        </div>
      </div>
      {toolConfirmation}
      {!account?.usable && <p className="field-help">账号授权已失效，请重新连接。工具偏好已保留。</p>}
      {installation && installation.desired_state !== 'enabled' && <p className="field-help" role="status">连接已停用，请在账号旁重新连接。</p>}
      <div className="connector-tools"><button className="connector-tools-toggle" type="button" aria-expanded={toolsExpanded} onClick={() => setToolsExpanded(value => !value)}><span className={!tools && !toolsLoading ? 'form-error' : undefined}>{tools ? `已启用 ${tools.filter(tool => tool.enabled).length}/${tools.length} 个` : toolsLoading ? '加载中…' : '加载失败'}</span><Icon className="connector-line-icon" name="chevron-down" aria-hidden="true" style={{ transform: toolsExpanded ? 'rotate(180deg)' : undefined }} /></button>
        {toolsError && <p className="form-error" role="alert">{toolsError}</p>}
        {toolsExpanded && tools?.some(tool => tool.enabled && !tool.available) && <p className="field-help">部分已启用的工具暂不可用，请检查账号连接和运行状态。</p>}
        {toolsExpanded && tools && tools.length > 0 && <ConnectorToolList key={installationId} tools={tools}
          searchText={tool => `${tool.action} ${tool.export} ${tool.description}`}
          renderTool={tool => <ConnectorToolRow key={toolKey(tool)} installationId={installationId} tool={tool} disabled={busy || enablingAll || toolBusy.has(toolKey(tool)) || !tool.enabled && !tool.account_authorized} onToggle={toolToggleRef} />} />}
      </div>
    </section>}
    <section className="connector-info-section"><h4 className="connector-apps-heading">应用 <span>1</span></h4><div className="connector-app-summary"><span>{kit.name}</span><small>连接器</small></div></section>
    {skills.length > 0 && <section className="connector-skills-section" aria-label="技能">
      <h4>技能 <span>{skills.length}</span></h4>
      <div className="connector-skill-list">{visibleSkills.map(skill => <article className="connector-skill-row" key={skill.export}>
        <div className="connector-skill-copy"><Icon name="skill" width="28" height="28" aria-hidden="true" /><div><h5>{skill.name}</h5><p>{skill.description}</p></div></div>
      </article>)}
      {!skillsExpanded && skills.length > visibleSkills.length && <button className="connector-skills-more" type="button" aria-expanded={false} onClick={() => setSkillsExpanded(true)}>另有 {skills.length - visibleSkills.length} 个</button>}
      {skillsExpanded && skills.length > 5 && <button className="connector-skills-more" type="button" aria-expanded={true} onClick={() => setSkillsExpanded(false)}>收起</button>}
      </div>
    </section>}
    <section className="connector-info-section"><h4>信息</h4><dl className="connector-info"><div><dt>功能</dt><dd>1 个应用</dd></div>{kit.version && <div><dt>版本</dt><dd>{kit.version}</dd></div>}{kit.category && <div><dt>分类</dt><dd>{kit.category}</dd></div>}</dl></section>
  </div>;
}
