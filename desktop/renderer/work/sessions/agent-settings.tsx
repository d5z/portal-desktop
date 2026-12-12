import { useEffect, useState } from 'react';
import { workAgentGuides, type WorkAgentConnection } from '../../../shared/work/executor';
import { workAgentRequest } from '../../../shared/work/transport';
import { Icon } from '../../shared/icons/icon';
import { SettingsItem } from '../../shared/components/settings-surface';
import type { AppModel } from '../../app/models/app';
import { WorkExecutorMark } from './executor-mark';
import styles from './agent-settings.module.scss';

function connectionStatus(agent: WorkAgentConnection) {
  if (agent.installing) return { label: '安装中', tone: 'muted' };
  if (agent.diagnostic === 'error') return { label: '连接失败', tone: 'error' };
  if (agent.canInstall) return { label: '未安装', tone: 'muted' };
  if (!agent.available) return { label: '未就绪', tone: 'muted' };
  if (agent.enabled === false) return { label: '已关闭执行', tone: 'muted' };
  if (agent.canExecute === false) return { label: agent.capabilities?.historyImport === false ? '执行受限' : '仅同步', tone: 'muted' };
  return { label: '可执行', tone: 'ready' };
}

export function WorkAgentSettings({ app, endpoint }: { app: AppModel; endpoint: string }) {
  const [agents, setAgents] = useState<WorkAgentConnection[]>([]);
  const [selected, setSelected] = useState('internal');
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState(true);
  const [updating, setUpdating] = useState<{ id: string; action: 'install' | 'connect' | 'enable' }>();
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  useEffect(() => {
    const controller = new AbortController();
    let poll: ReturnType<typeof setTimeout> | undefined;
    setChecking(true);
    void workAgentRequest<WorkAgentConnection[]>(endpoint, '', { signal: controller.signal }).then(rows => {
      if (controller.signal.aborted) return;
      setAgents(rows);
      if (rows.some(row => row.installing)) poll = setTimeout(() => setRevision(value => value + 1), 1500);
    }, error => {
      if (!controller.signal.aborted) app.toastError(error);
    }).finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => { clearTimeout(poll); controller.abort(); };
  }, [app, endpoint, revision]);
  const agent = agents.find(row => row.id === selected) || agents[0];
  const installing = agent && (agent.installing || updating?.id === agent.id && updating.action === 'install');
  const status = agent && connectionStatus({ ...agent, installing });
  const guide = agent && workAgentGuides[agent.id];
  const loginCommand = agent?.runtime?.loginCommand;
  const busy = checking || !!updating;
  const copyCommand = (id: string, command: string, text: string) => {
    void app.api.copyText(command).then(() => setNotice({ id, text })).catch(app.toastError);
  };
  const update = async (connection: WorkAgentConnection, action: 'install' | 'connect' | 'enable', enabled?: boolean) => {
    setUpdating({ id: connection.id, action });
    setNotice(undefined);
    try {
      if (action !== 'enable') {
        await workAgentRequest(endpoint, `/${connection.id}/${action}`, { method: 'POST' });
        setNotice({ id: connection.id, text: action === 'install' ? 'CLI 已安装。请复制登录命令，在终端完成登录后重新检测。'
          : `连接组件已配置。请重启 ${connection.name}，然后重新检测。` });
      } else {
        await workAgentRequest(endpoint, `/${connection.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) });
        setAgents(current => current.map(row => row.id === connection.id ? { ...row, enabled } : row));
      }
      if (endpoint && app.work.endpoint === endpoint) void app.work.refresh({ changed: true });
    } catch (error) { app.toastError(error); }
    finally {
      setChecking(true);
      setRevision(value => value + 1);
      setUpdating(undefined);
    }
  };
  return <section className={styles.connections} aria-label="本机执行器">
    <div className={styles.toolbar}>
      <h3>本机执行器</h3>
      <button type="button" disabled={busy} onClick={() => { setNotice(undefined); setChecking(true); setRevision(value => value + 1); }}>
        <Icon name="lucide-refresh-cw" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" />
        {checking ? '正在诊断…' : '重新诊断'}
      </button>
    </div>
    {agent && status ? <div className={styles.layout}>
      <div className={styles.list} role="group" aria-label="执行器列表">
        <div className={styles.columnLabels} aria-hidden="true"><span>执行器</span><span>状态</span></div>
        {agents.map(row => {
          const { label, tone } = connectionStatus({ ...row, installing: row.installing || updating?.id === row.id && updating.action === 'install' });
          return <button type="button" key={row.id} aria-pressed={row.id === agent.id} onClick={() => setSelected(row.id)}>
            <span aria-hidden="true"><WorkExecutorMark executor={row.id} /></span>
            <strong>{row.name}</strong>
            <span className={styles.status} data-tone={tone}>{label}</span>
          </button>;
        })}
      </div>
      <section className={styles.inspector} aria-labelledby="work-agent-inspector-title">
        <header><h3 id="work-agent-inspector-title"><span aria-hidden="true"><WorkExecutorMark executor={agent.id} /></span>{agent.name}</h3>
          <span className={styles.status} data-tone={status.tone} role="status">{status.label}</span></header>
        {agent.runtime && <dl className={styles.runtime}>
          <div><dt>调用方式</dt><dd>{agent.runtime.name}</dd></div>
          {agent.runtime.version && <div><dt>当前版本</dt><dd translate="no">{agent.runtime.version}</dd></div>}
        </dl>}
        {agent.message && (agent.enabled !== false || !agent.available) && <p>{agent.message}</p>}
        <div className={styles.actions}>
          {(agent.canInstall || installing) && <button className={styles.action} type="button" disabled={busy || installing} onClick={() => void update(agent, 'install')}>
            <Icon name="update-download" width="16" height="16" />{installing ? '正在安装…' : '一键安装'}</button>}
          {loginCommand && <button className={styles.action} type="button" onClick={() => copyCommand(agent.id, loginCommand, '登录命令已复制。')}>
            复制登录命令
          </button>}
          {agent.id === 'internal' && <button className={styles.action} type="button" onClick={() => app.openSubagentSettings()}>配置 Subagent 模型</button>}
          {!agent.available && agent.capabilities?.connect && <button className={styles.action} type="button" disabled={busy} onClick={() => void update(agent, 'connect')}>配置本机连接</button>}
        </div>
        {agent.enabled !== undefined && <SettingsItem label="允许执行" description={agent.capabilities?.historyImport === false
          ? '关闭后仍可查看事项中的执行记录，并停止正在运行的任务。' : '关闭后仍可同步历史和停止已在运行的任务。'} htmlFor="work-agent-enabled" descriptionId="work-agent-effect">
          <input type="checkbox" role="switch" id="work-agent-enabled" aria-label="允许执行" aria-describedby="work-agent-effect" checked={agent.enabled} disabled={busy || installing} onChange={event => void update(agent, 'enable', event.target.checked)} />
        </SettingsItem>}
        {guide && <details className={styles.guide} key={agent.id} open={!agent.available || undefined}>
          <summary>安装与登录</summary>
          <a href={guide.url} target="_blank" rel="noreferrer">官方安装指引<Icon name="chat-external-link" width="14" height="14" /></a>
          {guide.commands?.map(row => <div className={styles.command} key={row.label}>
            <strong>{row.label}</strong><code translate="no">{row.command}</code>
            <button className={styles.action} type="button" aria-label={`复制${row.label}安装命令`} onClick={() => copyCommand(agent.id, row.command, '安装命令已复制。')}>复制命令</button>
          </div>)}
          <p>{guide.setup}</p>
        </details>}
        {notice?.id === agent.id && <p role="status">{notice.text}</p>}
      </section>
    </div> : <p className={styles.placeholder} role="status">{checking ? '正在检测本机连接…' : '暂时无法读取执行器。'}</p>}
  </section>;
}
