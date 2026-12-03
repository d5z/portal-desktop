import type { Snapshot } from '../../shared/types';

const phases = {
  running: {label:'云端连接未确认', tone:'pending'},
  connected: {label:'已连接', tone:'healthy'},
  stopped: {label:'未启动', tone:'neutral'},
  starting: {label:'启动中', tone:'pending'},
  reconnecting: {label:'重连中', tone:'pending'},
  stopping: {label:'停止中', tone:'pending'},
  external: {label:'实例冲突', tone:'error'},
  error: {label:'运行异常', tone:'error'},
} as const;

export function portalStatus(snapshot?: Pick<Snapshot, 'settings' | 'portal'>) {
  const state = snapshot?.portal;
  if (!state) return { label: '读取中', tone: 'neutral', message: '' };
  if (state.phase === 'connected' && (!state.beingEndpoint || state.beingEndpoint !== snapshot.settings.endpoint)) {
    return { ...phases.running, message: '尚未确认本机 Portal 已连接到当前 Being。' };
  }
  return { ...phases[state.phase], message: state.message };
}

export function portalDisplayName(snapshot?: Snapshot) {
  const state = snapshot?.portal;
  if (state && state.phase !== 'stopped' && snapshot?.settings.endpoint && state.beingEndpoint === snapshot.settings.endpoint && state.portalName) return state.portalName;
  if (!state || ['stopped', 'error', 'external'].includes(state.phase)) return snapshot?.settings.portalName || '本机 Portal';
  return '本机 Portal（名称待确认）';
}

export function PortalStatus({status, id}: {status: ReturnType<typeof portalStatus>; id?: string}) {
  return <span id={id} className="portal-status" data-tone={status.tone}>
    <span className="portal-status-dot" aria-hidden="true" />{status.label}
  </span>;
}
