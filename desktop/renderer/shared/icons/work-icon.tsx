import { HugeiconsIcon } from '@hugeicons/react';
import { isWorkProjectId } from '../../../shared/work-location';
import { default as Activity01Icon } from '@hugeicons/core-free-icons/Activity01Icon';
import { default as Add01Icon } from '@hugeicons/core-free-icons/Add01Icon';
import { default as AlertCircleIcon } from '@hugeicons/core-free-icons/AlertCircleIcon';
import { default as ArrowDown01Icon } from '@hugeicons/core-free-icons/ArrowDown01Icon';
import { default as ArrowLeft01Icon } from '@hugeicons/core-free-icons/ArrowLeft01Icon';
import { default as ArrowLeft02Icon } from '@hugeicons/core-free-icons/ArrowLeft02Icon';
import { default as ArrowRight01Icon } from '@hugeicons/core-free-icons/ArrowRight01Icon';
import { default as ArrowRight02Icon } from '@hugeicons/core-free-icons/ArrowRight02Icon';
import { default as ArrowTurnForwardIcon } from '@hugeicons/core-free-icons/ArrowTurnForwardIcon';
import { default as ArrowUp02Icon } from '@hugeicons/core-free-icons/ArrowUp02Icon';
import { default as ArrowUpRight01Icon } from '@hugeicons/core-free-icons/ArrowUpRight01Icon';
import { default as Attachment01Icon } from '@hugeicons/core-free-icons/Attachment01Icon';
import { default as Calendar03Icon } from '@hugeicons/core-free-icons/Calendar03Icon';
import { default as CalendarClockIcon } from '@hugeicons/core-free-icons/CalendarClockIcon';
import { default as Cancel01Icon } from '@hugeicons/core-free-icons/Cancel01Icon';
import { default as CheckListIcon } from '@hugeicons/core-free-icons/CheckListIcon';
import { default as ClipboardListIcon } from '@hugeicons/core-free-icons/ClipboardListIcon';
import { default as Copy01Icon } from '@hugeicons/core-free-icons/Copy01Icon';
import { default as Delete02Icon } from '@hugeicons/core-free-icons/Delete02Icon';
import { default as Download01Icon } from '@hugeicons/core-free-icons/Download01Icon';
import { default as File01Icon } from '@hugeicons/core-free-icons/File01Icon';
import { default as FilterIcon } from '@hugeicons/core-free-icons/FilterIcon';
import { default as Flag01Icon } from '@hugeicons/core-free-icons/Flag01Icon';
import { default as Flowchart01Icon } from '@hugeicons/core-free-icons/Flowchart01Icon';
import { default as Folder01Icon } from '@hugeicons/core-free-icons/Folder01Icon';
import { default as GripVerticalIcon } from '@hugeicons/core-free-icons/GripVerticalIcon';
import { default as HelpCircleIcon } from '@hugeicons/core-free-icons/HelpCircleIcon';
import { default as InboxIcon } from '@hugeicons/core-free-icons/InboxIcon';
import { default as InformationCircleIcon } from '@hugeicons/core-free-icons/InformationCircleIcon';
import { default as KanbanIcon } from '@hugeicons/core-free-icons/KanbanIcon';
import { default as Layers01Icon } from '@hugeicons/core-free-icons/Layers01Icon';
import { default as Maximize01Icon } from '@hugeicons/core-free-icons/Maximize01Icon';
import { default as Minimize01Icon } from '@hugeicons/core-free-icons/Minimize01Icon';
import { default as LeftToRightListBulletIcon } from '@hugeicons/core-free-icons/LeftToRightListBulletIcon';
import { default as Link01Icon } from '@hugeicons/core-free-icons/Link01Icon';
import { default as Mail01Icon } from '@hugeicons/core-free-icons/Mail01Icon';
import { default as Message01Icon } from '@hugeicons/core-free-icons/Message01Icon';
import { default as MessageMultiple02Icon } from '@hugeicons/core-free-icons/MessageMultiple02Icon';
import { default as MessageQuestionIcon } from '@hugeicons/core-free-icons/MessageQuestionIcon';
import { default as MoreHorizontalIcon } from '@hugeicons/core-free-icons/MoreHorizontalIcon';
import { default as PanelLeftIcon } from '@hugeicons/core-free-icons/PanelLeftIcon';
import { default as PauseIcon } from '@hugeicons/core-free-icons/PauseIcon';
import { default as PencilEdit02Icon } from '@hugeicons/core-free-icons/PencilEdit02Icon';
import { default as PlayIcon } from '@hugeicons/core-free-icons/PlayIcon';
import { default as RefreshIcon } from '@hugeicons/core-free-icons/RefreshIcon';
import { default as Search01Icon } from '@hugeicons/core-free-icons/Search01Icon';
import { default as SentIcon } from '@hugeicons/core-free-icons/SentIcon';
import { default as SlidersHorizontalIcon } from '@hugeicons/core-free-icons/SlidersHorizontalIcon';
import { default as SparklesIcon } from '@hugeicons/core-free-icons/SparklesIcon';
import { default as SquareTerminalIcon } from '@hugeicons/core-free-icons/SquareTerminalIcon';
import { default as StopIcon } from '@hugeicons/core-free-icons/StopIcon';
import { default as Tag01Icon } from '@hugeicons/core-free-icons/Tag01Icon';
import { default as Target01Icon } from '@hugeicons/core-free-icons/Target01Icon';
import { default as Tick02Icon } from '@hugeicons/core-free-icons/Tick02Icon';
import { default as Time01Icon } from '@hugeicons/core-free-icons/Time01Icon';
import { default as UserIcon } from '@hugeicons/core-free-icons/UserIcon';
import { default as UserSharingIcon } from '@hugeicons/core-free-icons/UserSharingIcon';
import type { IconProps } from './icon';

const glyphs = {
  add: Add01Icon,
  attach: Attachment01Icon,
  back: ArrowLeft02Icon,
  board: KanbanIcon,
  calendar: Calendar03Icon,
  check: Tick02Icon,
  'chevron-down': ArrowDown01Icon,
  'chevron-left': ArrowLeft01Icon,
  'chevron-right': ArrowRight01Icon,
  clipboard: ClipboardListIcon,
  close: Cancel01Icon,
  conversation: Message01Icon,
  copy: Copy01Icon,
  deadline: CalendarClockIcon,
  delegate: UserSharingIcon,
  delete: Delete02Icon,
  download: Download01Icon,
  edit: PencilEdit02Icon,
  error: AlertCircleIcon,
  expand: Maximize01Icon,
  file: File01Icon,
  filter: FilterIcon,
  folder: Folder01Icon,
  goal: Target01Icon,
  grip: GripVerticalIcon,
  'help-circle': HelpCircleIcon,
  inbox: InboxIcon,
  info: InformationCircleIcon,
  link: Link01Icon,
  list: LeftToRightListBulletIcon,
  mail: Mail01Icon,
  minimize: Minimize01Icon,
  more: MoreHorizontalIcon,
  move: ArrowRight02Icon,
  open: ArrowUpRight01Icon,
  'panel-left': PanelLeftIcon,
  pause: PauseIcon,
  person: UserIcon,
  play: PlayIcon,
  priority: Flag01Icon,
  project: Layers01Icon,
  question: MessageQuestionIcon,
  refresh: RefreshIcon,
  related: ArrowTurnForwardIcon,
  run: Activity01Icon,
  search: Search01Icon,
  send: SentIcon,
  session: MessageMultiple02Icon,
  settings: SlidersHorizontalIcon,
  sparkle: SparklesIcon,
  stop: StopIcon,
  tag: Tag01Icon,
  task: CheckListIcon,
  terminal: SquareTerminalIcon,
  time: Time01Icon,
  up: ArrowUp02Icon,
  workflow: Flowchart01Icon,
} as const;

export type WorkIconName = keyof typeof glyphs;
type WorkIconProps = Omit<IconProps, 'name' | 'strokeWidth' | 'fill' | 'stroke' | 'strokeLinecap' | 'strokeLinejoin'>
  & { name: WorkIconName };

export const workIconNames = Object.keys(glyphs) as WorkIconName[];

export function workReferenceIcon(id?: string) {
  return id?.startsWith('goal_') ? 'goal' : id && isWorkProjectId(id) ? 'project'
    : !id || id.startsWith('work_') ? 'task' : 'session';
}

/** The dimensions on a work icon describe CSS pixels, including absolute stroke weight. */
export function WorkIcon({ name, width = 16, height = width, style, ...props }: WorkIconProps) {
  const size = Math.min(Number(width), Number(height));
  const stroke = size <= 14 ? 1.4 : size <= 16 ? 1.5 : size <= 20 ? 1.6 : 1.7;

  return <HugeiconsIcon icon={glyphs[name]} width={width} height={height} size={size}
    strokeWidth={stroke} absoluteStrokeWidth data-work-icon={name} aria-hidden="true"
    style={{ flexShrink: 0, ...style }} {...props} />;
}
