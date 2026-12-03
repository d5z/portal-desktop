import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import type { ReactNode } from "react";
import { definitions } from "../../town/models/town";
import { NavigationControls } from "../../shared/components/navigation-controls";

export function PlaceHeading({ view, title, actions, navigate, onBack, onForward, chatExpanded, onToggleChat, onClose = () => navigate("chat") }: {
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
          <h1 id="view-title">{title || definitions[view]?.title || (view === "plugins" ? "客户端插件" : view === "portal" ? "Portal 设置" : "对话")}</h1>
          <NavigationControls back={onBack} forward={onForward} />
        </div>
        <div className="place-sheet-actions">
          {actions}
          <button id="back-to-chat" className="icon-button close" aria-label="回到对话" title="回到对话"
            onClick={onClose} />
        </div>
      </div>

    </header>
  );
}

/** Shared by place panels and the cloud computer. */
export function SplitChatToggle({ expanded, onToggle, icon = 'split-panel', subject = '对话', id = 'toggle-split-chat', showLabel }: {
  expanded: boolean; onToggle: () => void; icon?: 'split-panel' | 'rail-chat' | 'lucide-message-circle'; subject?: '对话' | 'Being'; id?: string; showLabel?: boolean;
}) {
  const label = (expanded ? '收起' : '展开') + (subject === 'Being' ? ' Being' : subject);
  return <IconButton id={id} className="split-chat-toggle" label={label} aria-expanded={expanded} aria-controls="chat-view" onClick={onToggle}>
    <Icon name={icon} />
    {showLabel && <span>{label}</span>}
  </IconButton>;
}
