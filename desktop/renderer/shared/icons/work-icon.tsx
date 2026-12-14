import { Icon, type IconName, type IconProps } from './icon';

const glyphs = {
  add: 'chat-plus',
  attach: 'lucide-paperclip',
  back: 'back-20',
  board: 'lucide-kanban',
  calendar: 'chat-clock',
  check: 'chat-check',
  'chevron-down': 'chat-chevron-down',
  'chevron-left': 'chevron-left-20',
  'chevron-right': 'chat-chevron-right',
  clipboard: 'rail-work',
  close: 'chat-close',
  conversation: 'rail-chat',
  copy: 'chat-copy',
  deadline: 'chat-clock',
  delegate: 'rail-contacts',
  delete: 'lucide-trash',
  display: 'work-display',
  download: 'chat-download',
  edit: 'chat-edit',
  error: 'chat-error',
  expand: 'lucide-maximize-2',
  file: 'chat-file',
  filter: 'work-filter',
  folder: 'lucide-folder',
  goal: 'rail-goal',
  grip: 'chat-grip',
  'help-circle': 'lucide-message-circle-question-mark',
  inbox: 'rail-mail',
  info: 'chat-info',
  layers: 'lucide-layers',
  link: 'web-link',
  list: 'lucide-list',
  mail: 'rail-mail',
  minimize: 'panel-expand',
  more: 'chat-more',
  move: 'forward-20',
  open: 'chat-external-link',
  'panel-left': 'panel-expand',
  pause: 'chat-pause',
  person: 'person',
  pin: 'rail-pin',
  play: 'chat-play',
  priority: 'activity-wait',
  project: 'lucide-folder',
  question: 'lucide-message-circle-question-mark',
  refresh: 'lucide-refresh-cw',
  related: 'turn-right',
  run: 'activity-think',
  search: 'lucide-search',
  send: 'chat-send',
  session: 'rail-chat',
  settings: 'lucide-sliders-horizontal',
  sparkle: 'chat-spark',
  stop: 'chat-stop',
  tag: 'work-tag',
  task: 'rail-work',
  terminal: 'terminal',
  time: 'chat-clock',
  up: 'chat-arrow-up',
  views: 'lucide-layout-grid',
  workflow: 'composer-subagent',
} as const satisfies Record<string, IconName>;

export type WorkIconName = keyof typeof glyphs;

export function WorkIcon({
  name,
  width = 16,
  height = width,
  style,
  ...props
}: Omit<IconProps, 'name'> & { name: WorkIconName }) {
  return (
    <Icon
      name={glyphs[name]}
      width={width}
      height={height}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-work-icon={name}
      style={{ flexShrink: 0, ...style }}
      {...props}
    />
  );
}
