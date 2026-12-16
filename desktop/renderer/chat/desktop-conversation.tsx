import { useLocale } from '../shared/hooks/use-locale';
import { memo, useEffect, useState } from 'react';
import type { ChatHost } from '../shared/services/chat-host';
import { ChatOverlayRoot } from '../shared/components/chat-host';
import { ChatApp } from './page';
import { migrateChatStorage } from './history/migrate';
import { t } from '../locales/chat';
import { ChatStatusRow } from '../shared/components/chat-status-row';

export const DesktopConversation = memo(function DesktopConversation({ host }: { host: ChatHost }) {
  useLocale();

  const [status, setStatus] = useState<'pending' | 'ready' | 'failed'>('pending');
  useEffect(() => {
    if (status !== 'pending') return;
    let current = true;
    void migrateChatStorage().then(
      () => {
        if (current) setStatus('ready');
      },
      () => {
        if (current) setStatus('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [status]);
  if (status === 'failed')
    return (
      <ChatStatusRow
        title={t('chatDidNotFinishLoading')}
        tone="error"
        retry={{ label: t('reload'), run: () => setStatus('pending') }}
      />
    );
  return status === 'ready' ? (
    <ChatOverlayRoot.Provider value={document.getElementById('chat-frame')}>
      <ChatApp host={host} />
    </ChatOverlayRoot.Provider>
  ) : null;
});
