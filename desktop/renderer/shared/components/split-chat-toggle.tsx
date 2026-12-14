import { t } from '../locales/common';
import { IconButton } from './icon-button';
import { Icon } from '../icons/icon';
import type { ReactElement } from 'react';

/** Shared by place panels and the cloud computer. */
export function SplitChatToggle({
  expanded,
  onToggle,
  icon = 'split-panel',
}: {
  expanded: boolean;
  onToggle: () => void;
  icon?: 'split-panel' | 'rail-chat' | ReactElement;
}) {
  return (
    <IconButton
      id="toggle-split-chat"
      className="split-chat-toggle"
      label={expanded ? t('collapseConversation') : t('expandConversation')}
      aria-expanded={expanded}
      aria-controls="chat-view"
      onClick={onToggle}
    >
      {typeof icon === 'string' ? <Icon name={icon} /> : icon}
    </IconButton>
  );
}
