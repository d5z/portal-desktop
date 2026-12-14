import type { HomeState } from './home';
import type { ViewerEvent } from './home-viewer';
import type { PluginEvent, PluginHostRequest } from './plugins';
import type { ToolApprovalView } from './security';
import type { SceneTaskSnapshot } from './subagent';
import type { BrowserState, FloatingComposerPlacement, PortalState, TownLiveState, UpdateState } from './types';

/** Main-to-preload notifications. Each tuple contains only the public payload. */
export interface DesktopEvents {
  'beings:browser-state': [state: BrowserState];
  'beings:chat-sessions-changed': [endpoint: string, open: boolean];
  'beings:dsh-model-notice': [message: string];
  'beings:floating-composer-closed': [];
  'beings:floating-composer-placement': [placement: FloatingComposerPlacement];
  'beings:home-expand': [];
  'beings:home-state': [state: HomeState];
  'beings:notification-open': [];
  'beings:plugin-event': [event: PluginEvent];
  'beings:plugin-host-request': [request: PluginHostRequest];
  'beings:plugin-window-theme': [theme: 'light' | 'dark'];
  'beings:portal-state': [state: PortalState];
  'beings:scene-tasks': [snapshot: SceneTaskSnapshot];
  'beings:tool-approval': [approval: ToolApprovalView | null];
  'beings:town-live': [state: TownLiveState];
  'beings:update-state': [state: UpdateState];
  'beings:work-blockers-changed': [];
  'beings:work-changed': [endpoint: string];
  'home-viewer:event': [event: ViewerEvent];
}
