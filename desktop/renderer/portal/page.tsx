import { Icon } from '../shared/icons/icon';
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useModel } from "../shared/hooks/use-model";
import type { AppModel } from "../app/models/app";
import { PortalStatus, portalDisplayName, portalStatus } from './status';
export function Portal({ model, embedded = false, configuration }: { model: AppModel; embedded?: boolean; configuration?: ReactNode }) {
  const app = useModel(model),
    snapshot = app.snapshot,
    state = snapshot?.portal;
  const status = portalStatus(snapshot);
  const [logsOpen, setLogsOpen] = useState(false);
  const log = useRef<HTMLPreElement>(null),
    atBottom = useRef(true);
  useLayoutEffect(() => {
    if (atBottom.current && log.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [state?.logs, logsOpen]);
  const stopped =
    !state || ["stopped", "error", "external"].includes(state.phase);
  return (
    <section id={embedded ? "portal-settings-page" : "portal-view"} className={embedded ? "embedded-portal-settings" : "view"} hidden={!embedded && app.view !== "portal"}>
      <div className="portal-content">
        <div className="section-heading">
          <div>
            {!embedded && <h1>Portal 设置</h1>}
            <p>连接这台电脑，供 Being 使用文件、命令和工具。</p>
            <p className="field-hint">本机任务需要这台电脑保持唤醒并联网；后台常驻不能让任务在关机或睡眠后继续。本地文件不会自动同步到其他设备。</p>
          </div>
        </div>
        <div className="portal-card">
          <div className="portal-card-top">
            <Icon name="monitor" className="portal-symbol" />
            <div>
              <h2 id="portal-name">
                {portalDisplayName(snapshot)}
              </h2>
              <span id="portal-message">
                {status.message || "本机 Portal 尚未启动"}
              </span>
            </div>
            <PortalStatus id="portal-phase" status={status} />
          </div>
          <div className="portal-details">
            {snapshot?.settings.portalName && portalDisplayName(snapshot) !== snapshot.settings.portalName && <div>
              <small>配置名称</small><span>{snapshot.settings.portalName}</span>
            </div>}
            <div>
              <small>工作目录</small>
              <span id="workspace-label">
                {snapshot?.settings.workspace || "—"}
              </span>
            </div>
            <div>
              <small>运行进程</small>
              <span id="portal-pid" title={state?.runtimePath || ""}>
                {state?.pid
                  ? `PID ${state.pid}${state.managed === false ? " · 外部管理" : ""}`
                  : "—"}
              </span>
            </div>
          </div>
          <div className="portal-actions">
            <button
              className="primary"
              id="start-portal"
              disabled={
                Boolean(app.portalAction) ||
                !snapshot?.settings.hasToken ||
                (!stopped && state?.managed !== false)
              }
              onClick={() => void app.changePortal("start")}
            >
              {app.portalAction === "start"
                ? "正在启动…"
                : state?.managed === false
                  ? "使用客户端 Portal"
                  : "启动 Portal"}
            </button>
            <button
              className="secondary"
              id="stop-portal"
              disabled={
                Boolean(app.portalAction) ||
                (stopped && !snapshot?.background?.enabled) ||
                state?.phase === "stopping" ||
                state?.managed === false
              }
              onClick={() => void app.changePortal("stop")}
            >
              {app.portalAction === "stop" ? "正在停止…" : "停止"}
            </button>
            <button
              className="secondary"
              id="restart-portal"
              disabled={Boolean(app.portalAction) || !snapshot?.settings.hasToken ||
                !state || state.phase === "stopped" || state.phase === "stopping" || state.managed === false}
              onClick={() => void app.changePortal("restart")}
              title="重启客户端管理的引擎并重建连接，会中断当前工具任务"
            >
              {app.portalAction === "restart" ? "正在重启…" : "重启 Portal"}
            </button>
            {!configuration && <button
              className="text-button"
              id="portal-settings"
              onClick={() => app.openConnectionSettings('portal')}
            >
              本机配置
            </button>}
            {configuration && <button type="button" className="text-button" onClick={() => void app.run(() => app.api.openWorkspace())}>打开工作目录</button>}
          </div>
          {app.api.platform === "win32" && <div className="portal-recovery">
            <button className="text-button" id="force-start-portal"
              disabled={Boolean(app.portalAction) || !snapshot?.settings.hasToken}
              onClick={() => void app.changePortal("force")}>
              {app.portalAction === "force" ? "正在强制关闭并启动…" : "强制关闭旧 Portal 并启动"}
            </button>
            <p className="field-hint">停止当前 Being 的旧 Portal 和后台守护，启动客户端内置版本。正在执行的工具任务会中断。</p>
          </div>}
          <p
            id="portal-action-error"
            className="form-error"
            role="alert"
            hidden={!app.portalError}
          >
            {app.portalError}
          </p>
        </div>
        {configuration}
        <div className="capabilities">
          <div>
            <Icon name="folder-flat" />
            <strong>文件与搜索</strong>
            <small>{snapshot?.settings.permissionMode === 'full-access' ? '始终允许读写文件' : '每次修改文件前询问'}</small>
          </div>
          <div>
            <Icon name="terminal" />
            <strong>命令执行</strong>
            <small id="exec-label">
              {!snapshot?.settings.allowExec ? '未启用' : snapshot.settings.permissionMode === 'full-access' ? '始终允许执行命令' : '每条命令执行前询问'}
            </small>
          </div>
          <div>
            <Icon name="plugin" />
            <strong>扩展工具</strong>
            <small id="kits-label">
              {snapshot?.settings.kitsEnabled
                ? snapshot.settings.permissionMode === 'full-access' ? '始终允许调用扩展工具' : '每次调用前询问'
                : "未启用"}
            </small>
          </div>
        </div>
        <div className="log-heading">
          <h2>运行日志</h2>
          <div className="portal-actions">
            <button type="button" onClick={() => void app.run(() => app.api.openLogs())}>打开日志文件夹</button>
            <button type="button" disabled={app.logsLoading || !snapshot?.settings.hasToken}
              onClick={() => void app.sharePortalLogs()}>{app.logsLoading ? "正在读取…" : "一起看日志"}</button>
          </div>
        </div>
        <details onToggle={event => setLogsOpen(event.currentTarget.open)}>
          <summary>查看最近运行日志 · 凭据已脱敏</summary>
        {logsOpen && <pre
          ref={log}
          id="portal-logs"
          role="log"
          aria-label="Portal 运行日志"
          onScroll={(event) => {
            const node = event.currentTarget;
            atBottom.current =
              node.scrollTop + node.clientHeight >= node.scrollHeight - 32;
          }}
        >
          {state?.logs.join("\n") ||
            "启动 Portal 后，连接与工具运行状态会显示在这里。"}
        </pre>}
        </details>
        <p className="portal-foot" id="background-status">
          {state?.managed === false
            ? "客户端 Portal 尚未启动；请处理上方错误后重试。"
            : snapshot?.background?.enabled
              ? `${snapshot.background.message}。点击“停止”会同时停用登录自启。`
              : "后台常驻与登录自启未开启；退出客户端时 Portal 会停止。"}
        </p>
      </div>
    </section>
  );
}
