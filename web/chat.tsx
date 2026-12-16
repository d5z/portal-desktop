import './language';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import { useEffect } from 'react';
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

function WebChat() {
  const language = useLocale();
  useEffect(() => {
    document.title = t('beingChat');
  }, [language]);
  return connection ? (
    <ChatApp
      inlineExamples={IntelligentUIExamples}
      connection={connection}
      keywordNavigation={false}
      mobileWeb
    />
  ) : (
    <p role="status">{t('connectYourBeingInTheWeb')}</p>
  );
}
root.render(<WebChat />);
