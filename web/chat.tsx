import './language';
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

document.title = t('beingChat');
const root = createRoot(document.getElementById('root')!);
const saved = readChatConnection();
if (saved) {
  const connection = await deploymentConnection(saved);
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
  root.render(
    <WebConnectorSession connection={connection}>
      <ConnectorCardRenderer.Provider value={WebConnectorCard}>
        <GenerationQueryContext.Provider value={browserGenerationQuery(connection)}>
          <ChatApp inlineExamples={IntelligentUIExamples} connection={connection} mobileWeb />
        </GenerationQueryContext.Provider>
      </ConnectorCardRenderer.Provider>
    </WebConnectorSession>,
  );
} else root.render(<p role="status">{t('connectYourBeingInTheWeb')}</p>);
