import { TOWN_ENABLED } from '../../../shared/environment';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { SplitChatToggle } from '../../shared/components/split-chat-toggle';
import type { ReactNode } from 'react';
import { definitions } from '../../town/models/views';
import { NavigationControls } from '../../shared/components/navigation-controls';

export function PlaceHeading({
  view,
  title,
  actions,
  navigate,
  onBack,
  onForward,
  chatExpanded,
  onToggleChat,
  onClose = () => navigate('chat'),
}: {
  title?: string;
  actions?: ReactNode;
  chatExpanded?: boolean;
  onToggleChat?: () => void;
  view: string;
  navigate: (view: string) => void;
  onBack?: () => void;
  onForward?: () => void;
  onClose?: () => void;
}) {
  return (
    <header className="place-sheet-heading">
      <div className="place-sheet-title-row">
        <div className="place-sheet-title-main">
          {onToggleChat && <SplitChatToggle expanded={!!chatExpanded} onToggle={onToggleChat} />}
          <h1 id="view-title">
            {title ||
              (TOWN_ENABLED && definitions()[view]?.title) ||
              (view === 'plugins'
                ? commonText('clientPlugins')
                : view === 'portal'
                  ? commonText('portalSettings')
                  : t('chat'))}
          </h1>
          <NavigationControls back={onBack} forward={onForward} />
        </div>
        <div className="place-sheet-actions">
          {actions}
          <button
            id="back-to-chat"
            className="icon-button close"
            aria-label={t('backToChat')}
            title={t('backToChat')}
            onClick={onClose}
          />
        </div>
      </div>
    </header>
  );
}
