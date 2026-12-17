import './language';
import { WebFilePreviews } from './file-previews';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import { useEffect } from 'react';
import { ConnectorCardRenderer } from '../desktop/renderer/chat/components/connector-card';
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

const root = createRoot(document.getElementById('root')!);
const saved = readChatConnection();
const connection = saved && (await deploymentConnection(saved));

if (connection) {
  // Firefox can focus only the iframe on the first click after a popup closes.
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      const editor = event.target.closest<HTMLElement>('#input[contenteditable="true"]');
      if (editor && document.activeElement !== editor) editor.focus({ preventScroll: true });
    },
    true,
  );
}

function WebChat() {
  const language = useLocale();
  useEffect(() => {
    document.title = t('beingChat');
  }, [language]);
  return connection ? (
    <WebConnectorSession connection={connection}>
      <ConnectorCardRenderer.Provider value={WebConnectorCard}>
        <GenerationQueryContext.Provider value={browserGenerationQuery(connection)}>
          <WebFilePreviews connection={connection}>
            <ChatApp inlineExamples={IntelligentUIExamples} connection={connection} mobileWeb />
          </WebFilePreviews>
        </GenerationQueryContext.Provider>
      </ConnectorCardRenderer.Provider>
    </WebConnectorSession>
  ) : (
    <p role="status">{t('connectYourBeingInTheWeb')}</p>
  );
}

root.render(<WebChat />);
