import { useSwipe } from './swipe';
import { applyInitialWebTheme } from './appearance';
import { inspectPortal, portalConnection, sessionChannel } from './portal';
import { bindBrowserAttachments } from '../desktop/renderer/shared/services/attachment-transport';
import { loadDeployment } from './deployment';
import './language';
import { WebFilePreviews } from './file-previews';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import { LetterArchive, type LetterEntry } from '../desktop/renderer/chat/components/letter-card';
import { useEffect, useState } from 'react';
import { ConnectorCardRenderer } from '../desktop/renderer/chat/components/connector-card';
import { webConnectorCards } from './connector-replies';
import { WebConnectorCard, WebConnectorSession } from './connector-cards';
import { GenerationQueryContext } from '../desktop/renderer/chat/components/image-generation';
import { browserGenerationQuery } from './generation';
import { t } from './locales';
import { createRoot } from 'react-dom/client';
import { IntelligentUIExamples } from '../desktop/renderer/chat/components/intelligent-ui-examples';
import { ChatApp } from '../desktop/renderer/chat/page';
import { readChatConnection, deploymentConnection } from './connection';
import '../desktop/renderer/chat/document.scss';
import 'highlight.js/styles/github-dark.min.css';
import './chat.scss';

applyInitialWebTheme();
const connectorRenderer = { Card: WebConnectorCard, prepare: webConnectorCards };
const root = createRoot(document.getElementById('root')!);
const { portal } = await loadDeployment();
async function chatConnection() {
  if (!portal) {
    const saved = readChatConnection();
    return saved && deploymentConnection(saved);
  }
  const notify = () => {
    const channel = new BroadcastChannel(sessionChannel(portal));
    channel.postMessage('changed');
    channel.close();
  };
  const session = await inspectPortal(portal, AbortSignal.timeout(30000)).catch(() => null);
  if (session?.access.stage !== 'ready') {
    notify();
    return null;
  }
  const connection = portalConnection(portal, session.user, session.access, notify);
  const url = new URL(location.href);
  if (url.searchParams.get('history_scope') !== connection.endpoint) {
    notify();
    return null;
  }
  url.searchParams.set('portal_session', '1');
  history.replaceState(null, '', url);
  return connection;
}
const connection = await chatConnection();

if (!portal && connection && new URL(connection.endpoint).origin === 'https://echo.beings.town') {
  const deployment = await loadDeployment();
  if (deployment.mode === 'server' || deployment.apiBase) {
    const base = deployment.apiBase || location.origin;
    bindBrowserAttachments({
      endpoint: connection.endpoint,
      request(path, init) {
        const current = readChatConnection();
        if (current?.endpoint !== connection.endpoint || current.token !== connection.token)
          return Promise.reject(new Error(t('homeMismatch')));
        const headers = new Headers(init.headers);
        headers.set('Authorization', 'Bearer ' + connection.token);
        headers.set('X-Being-Id', connection.name);
        return fetch(base + '/attachment-api' + path, {
          ...init,
          headers,
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        });
      },
    });
  }
}

const revision = new URL(location.href).searchParams.get('revision');
// Reuse the direct connection's existing Home identity check without another request.
function reportProfileName(name: string) {
  if (revision && parent !== window && typeof name === 'string')
    parent.postMessage({ type: 'beings:home-profile-name', revision, name }, location.origin);
}

if (connection) {
  // Firefox can focus only the iframe on the first click after a popup closes.
  document.addEventListener(
    'pointerdown',
    (event) => {
      // The parent document cannot light-dismiss its popovers from an iframe click.
      if (revision && parent !== window)
        parent.postMessage({ type: 'beings:chat-pointerdown', revision }, location.origin);
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      const editor = event.target.closest<HTMLElement>('#input[contenteditable="true"]');
      if (editor && document.activeElement !== editor) editor.focus({ preventScroll: true });
    },
    true,
  );
}

function WebChat() {
  useSwipe('#messages', !!revision && parent !== window, () => {
    // Only the host knows whether navigation is a drawer or a permanent rail.
    parent.postMessage({ type: 'beings:mobile-navigation', revision }, location.origin);
  });
  const [entry, setEntry] = useState<LetterEntry | null>(null);
  useEffect(() => {
    if (!portal || !revision || parent === window) return;
    const receive = (event: MessageEvent) => {
      const data = event.data;
      if (
        event.source !== parent ||
        event.origin !== location.origin ||
        data?.revision !== revision ||
        data.type !== 'beings:letter'
      )
        return;
      const next = data.entry;
      if (next === null) setEntry(null);
      else if (
        Number.isSafeInteger(next?.at) &&
        next.at > 0 &&
        next.at <= 8.64e15 &&
        typeof next.unread === 'boolean'
      )
        setEntry({ at: next.at, unread: next.unread });
    };
    window.addEventListener('message', receive);
    parent.postMessage({ type: 'beings:letter-request', revision }, location.origin);
    return () => window.removeEventListener('message', receive);
  }, []);

  const language = useLocale();
  useEffect(() => {
    document.title = t('beingChat');
  }, [language]);
  return connection ? (
    <LetterArchive.Provider
      value={
        entry === null
          ? null
          : {
              ...entry,
              open: () =>
                parent.postMessage(
                  { type: 'beings:open-letter', revision, ...entry },
                  location.origin,
                ),
            }
      }
    >
      <WebConnectorSession connection={connection} onProfileName={reportProfileName}>
        <ConnectorCardRenderer.Provider value={connectorRenderer}>
          <GenerationQueryContext.Provider value={browserGenerationQuery(connection)}>
            <WebFilePreviews connection={connection}>
              <ChatApp inlineExamples={IntelligentUIExamples} connection={connection} mobileWeb />
            </WebFilePreviews>
          </GenerationQueryContext.Provider>
        </ConnectorCardRenderer.Provider>
      </WebConnectorSession>
    </LetterArchive.Provider>
  ) : (
    <p role="status">{t('connectYourBeingInTheWeb')}</p>
  );
}

root.render(<WebChat />);
