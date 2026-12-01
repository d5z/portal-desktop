import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import styles from './work.module.scss';

/** One line for client-runtime.log. The desktop copies console errors there; the prefix is what a later grep finds. */
export function workRenderErrorLine(name: string, error: unknown, componentStack?: string) {
  const detail = error instanceof Error ? error.stack || error.message : String(error);
  return `[work-render-error] ${name}\n${detail}${componentStack ? `\n${componentStack}` : ''}`;
}

/**
 * One region of Work. A throw stays inside it: the rest of the window keeps drawing, and 「再试一次」 mounts this region
 * again instead of reloading the window. The root boundary in `main.tsx` is still there for a throw outside every region.
 */
export function WorkPanelBoundary({ name, onHome, children }: { name: string; onHome?: () => void; children: ReactNode }) {
  const [epoch, setEpoch] = useState(0);
  return <WorkPanelCatch key={epoch} name={name} onHome={onHome} onRetry={() => setEpoch(value => value + 1)}>{children}</WorkPanelCatch>;
}

class WorkPanelCatch extends Component<{ name: string; onHome?: () => void; onRetry: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(workRenderErrorLine(this.props.name, error, info.componentStack || undefined));
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <section className={styles.panelError} role="alert" data-panel-error={this.props.name}>
      <p>这一块没显示出来</p>
      <button type="button" onClick={this.props.onRetry}>再试一次</button>
      <button type="button" onClick={this.props.onHome}>回到首页</button>
    </section>;
  }
}
