import { t } from './locales/app';
import { localeRuntime, syncDocumentLanguage } from '../shared/i18n';
import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/page';
import { AppModel } from './app/models/app';
import { PluginWindow } from './plugins/window';
import './app/styles.scss';
import caption from './app/windows-caption.module.scss';
import { dshRuntime } from './plugins/dsh/runtime';

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <section className="startup-screen">
          <div className="startup-content">
            <p role="alert">{t('pageLoadFailed')}</p>
            <button className="secondary" onClick={() => location.reload()}>
              {t('reload')}
            </button>
          </div>
        </section>
      );
    return this.props.children;
  }
}
const stopDocumentLanguage = syncDocumentLanguage(document);
const stopFullscreen = window.beings?.onWindowFullscreen((fullscreen) => {
  document.documentElement.toggleAttribute('data-fullscreen', fullscreen);
});
const stopLocale = (window.beingsPluginWindow ?? window.beings).onLocaleChanged?.((_, state) => {
  localeRuntime.adoptHost(state);
});
const model = window.beingsPluginWindow ? undefined : new AppModel(window.beings);
const root = createRoot(document.getElementById('root')!);
function render() {
  root.render(
    <StrictMode>
      <ErrorBoundary>
        {window.beingsPluginWindow ? (
          <PluginWindow api={window.beingsPluginWindow} />
        ) : (
          <App model={model!} />
        )}
      </ErrorBoundary>
      {/* Electron applies drag regions in document order. Keep the caption after no-drag overlays. */}
      {model && window.beings.platform === 'win32' && (
        <header className={caption.bar} aria-hidden="true">
          {document.title}
        </header>
      )}
    </StrictMode>,
  );
  // Town must remain usable while third-party resources or lifecycle hooks wait.
  // The compatibility runtime still orders each plugin's styles before scripts.
  if (model)
    void dshRuntime.start().then(() => {
      const notice = dshRuntime.startupNotice;
      if (notice) model.toast(notice);
    });
}
void render();
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    stopDocumentLanguage();
    stopFullscreen?.();
    stopLocale?.();
    root.unmount();
  });
