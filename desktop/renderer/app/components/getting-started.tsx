import type { AppModel } from '../models/app';
import { Dialog } from '../../shared/components/dialog';
import { PortalStatus, portalStatus } from '../../portal/status';
import styles from './getting-started.module.scss';

export function GettingStarted({ app, onClose }: { app: AppModel; onClose(): void }) {
  return <Dialog open onClose={onClose} aria-labelledby="getting-started-title" className={styles.guide}>
    <div className="dialog-heading">
      <h2 id="getting-started-title">连接与使用指南</h2>
      <button type="button" className="close" aria-label="关闭使用指南" onClick={onClose} />
    </div>
    <div className={`dialog-body ${styles.body}`}>
      <p>先连接 Being，再按任务需要接入本机文件或第三方应用。</p>
      <section>
        <h3>1. 连接你的 Being</h3>
        <p>从创建 Being 的页面或管理员处取得完整 Loom 连接地址，地址需要包含 token。普通聊天网址或 Being 名称不能代替连接凭据；不要公开分享该地址。</p>
        <p>{app.snapshot?.settings.hasToken ? '已保存连接凭据。若无法对话，可检查连接或模型设置。' : '尚未保存连接凭据。连接后，先发送一个简单问题确认能收到回复。'}</p>
        <div className={styles.actions}>
          <button type="button" onClick={() => { onClose(); app.openConnectionSettings(); }}>Being 连接</button>
          <button type="button" onClick={() => { onClose(); app.openModelSettings(); }}>模型设置</button>
        </div>
      </section>
      <section>
        <h3>2. 使用这台电脑上的文件和工具</h3>
        <p>Portal 是 Being 使用这台电脑的连接程序。检查本机名称、工作目录和权限；只有“已连接”表示本机 Portal 的云端连接已确认。</p>
        <p className={styles.status}>本机 Portal：<PortalStatus status={portalStatus(app.snapshot)} /></p>
        <p>执行本机任务时，电脑需要保持唤醒并联网。后台常驻不等于云端运行，本地文件也不会自动同步到另一台设备。</p>
        <button type="button" onClick={() => { onClose(); app.openPortalSettings(); }}>检查本机连接</button>
      </section>
      <section>
        <h3>3. 连接飞书等应用</h3>
        <p>在“应用”中选择需要的服务，按该应用提供的方式完成登录或填写凭据。Being 的连接地址不能代替飞书等应用的授权。接入后，先验证能否读取一份你有权访问的资料。</p>
        <button type="button" onClick={() => { onClose(); app.openAppSettings(); }}>管理应用连接</button>
      </section>
      <section>
        <h3>任务没有进展时</h3>
        <p>展开对话中的执行过程，查看工具结果和子任务状态；“状态待确认”不能当作完成。需要改变方向时，可使用输入区的停止、引导或排队入口。</p>
        <p>换设备后先确认文件在哪台电脑、任务由哪个执行器运行。切换对话场景不代表清空 Being 的记忆。</p>
        <button type="button" onClick={() => { onClose(); app.openDiagnostics(); }}>连接诊断</button>
      </section>
    </div>
  </Dialog>;
}
