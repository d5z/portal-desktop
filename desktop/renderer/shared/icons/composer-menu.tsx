import { Icon } from './icon';

export type ComposerMenuIconKind =
  | 'feed'
  | 'file'
  | 'ui'
  | 'image'
  | 'doc'
  | 'cloud'
  | 'computer-use'
  | 'subagent'
  | 'work'
  | 'scene'
  | 'connector'
  | 'example';
const chatIcons = {
  feed: 'lucide-message-circle-question-mark',
  file: 'chat-upload',
  ui: 'chat-spark',
  image: 'chat-image',
  doc: 'chat-file',
  cloud: 'composer-cloud',
  'computer-use': 'chat-screen',
  subagent: 'chat-agent',
  work: 'rail-work',
  scene: 'lucide-layers',
  connector: 'lucide-layout-grid',
  example: 'composer-example',
} as const;
export function ComposerMenuIcon({
  kind,
  chat = false,
}: {
  kind: ComposerMenuIconKind;
  chat?: boolean;
}) {
  return (
    <span className="composer-menu-icon" data-kind={kind} aria-hidden="true">
      <Icon
        name={
          chat ||
          kind === 'feed' ||
          kind === 'work' ||
          kind === 'scene' ||
          kind === 'connector' ||
          kind === 'computer-use'
            ? chatIcons[kind]
            : `composer-${kind}`
        }
        width="19"
        height="19"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </span>
  );
}
