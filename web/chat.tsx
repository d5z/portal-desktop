import './language';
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
  root.render(
    <ChatApp
      inlineExamples={IntelligentUIExamples}
      connection={connection}
      keywordNavigation={false}
      mobileWeb
    />,
  );
} else root.render(<p role="status">{t('connectYourBeingInTheWeb')}</p>);
