import { SplitChatToggle } from '../../shared/components/split-chat-toggle';
import type { ReactNode } from "react";
import { definitions } from '../../town/models/views';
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
