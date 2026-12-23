import type { ComponentProps } from 'react';
import {
  Braces,
  ChevronDown,
  CircleAlert,
  Download,
  ExternalLink,
  GripVertical,
  Kanban,
  ListRestart,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Minimize2,
  MessageCircleQuestionMark,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  RotateCcw,
  ShieldCheck,
  Trash,
  Wrench,
  Zap,
} from 'lucide-react';
import { beingGlyphs } from './being-glyphs';
import { controlsGlyphs } from './controls-glyphs';
import { navigationGlyphs } from './navigation-glyphs';
import { contentGlyphs } from './content-glyphs';

// Keep the client's semantic names stable when switching icon providers.
const glyphs = {
  ...controlsGlyphs,
  ...navigationGlyphs,
  ...contentGlyphs,
  'chat-agent': beingGlyphs.user,
  'chat-json': Braces,
  'chat-busy': LoaderCircle,
  'chat-check': beingGlyphs.check,
  'chat-chevron-down': ChevronDown,
  'chat-chevron-right': beingGlyphs.chev,
  'chat-clock': beingGlyphs.clock,
  'chat-close': beingGlyphs.x,
  'chat-copy': beingGlyphs.copy,
  'chat-download': Download,
  'chat-edit': beingGlyphs.edit,
  'chat-reply': beingGlyphs.quote,
  'panel-right-open': PanelRightOpen,
  'panel-right-close': PanelRightClose,
  'chat-error': CircleAlert,
  'chat-external-link': ExternalLink,
  'chat-file': beingGlyphs.file,
  'chat-flash': Zap,
  'chat-grip': GripVertical,
  'chat-image': beingGlyphs.image,
  'chat-more': beingGlyphs.more,
  'chat-pause': Pause,
  'chat-plus': beingGlyphs.plus,
  'chat-retry': beingGlyphs.retry,
  'chat-screen': beingGlyphs.monitor,
  'chat-spark': beingGlyphs.spark,
  'chat-upload': beingGlyphs.upload,
  'chat-wrench': Wrench,
  'lucide-folder': beingGlyphs.folder,
  'lucide-kanban': Kanban,
  'lucide-layers': beingGlyphs.layers,
  'lucide-layout-grid': beingGlyphs.grid,
  'lucide-list': beingGlyphs.list,
  'lucide-list-restart': ListRestart,
  'lucide-lock-keyhole': LockKeyhole,
  'lucide-rotate-ccw': RotateCcw,
  'lucide-maximize-2': Maximize2,
  'lucide-minimize-2': Minimize2,
  'lucide-message-circle': beingGlyphs.chat,
  'lucide-message-circle-question-mark': MessageCircleQuestionMark,
  'lucide-refresh-cw': beingGlyphs.refresh,
  'lucide-search': beingGlyphs.search,
  'lucide-shield-check': ShieldCheck,
  'lucide-sliders-horizontal': beingGlyphs.sliders,
  'lucide-sun': beingGlyphs.sun,
  'lucide-trash': Trash,
  'chat-arrow-up': beingGlyphs.up,
  'chat-composer-stop': beingGlyphs.stop,
  'permission-shield': beingGlyphs.shield,
  'web-chat': beingGlyphs.navchat,
  'web-refresh': beingGlyphs.refresh,
  'web-search': beingGlyphs.search,
  'web-sliders': beingGlyphs.sliders,
  'web-moon': beingGlyphs.moon,
  'web-sun': beingGlyphs.sun,
  'web-grid': beingGlyphs.grid,
  'web-chevron': beingGlyphs.chev,
  more: beingGlyphs.more,
  close: beingGlyphs.close,
  person: beingGlyphs.user,
  monitor: beingGlyphs.monitor,
  sparkles: beingGlyphs.spark,
  refresh: beingGlyphs.refresh,
  expand: beingGlyphs.expand,
  plus: beingGlyphs.plus,
  copy: beingGlyphs.copy,
  search: beingGlyphs.search,
  sliders: beingGlyphs.sliders,
  'chat-task': beingGlyphs.ptask,
  'rail-work': beingGlyphs.task,
  'rail-chat': beingGlyphs.navchat,
  'rail-search': beingGlyphs.search,
  'chat-table': beingGlyphs.table,
  back: beingGlyphs.chevL,
  'chevron-left-20': beingGlyphs.chevL,
  'chevron-right-20': beingGlyphs.chev,
  'edit-20': beingGlyphs.edit,
  'copy-16': beingGlyphs.copy,
  'check-16': beingGlyphs.check,
} as const;

export type IconName = keyof typeof glyphs;
export type IconProps = Omit<ComponentProps<'svg'>, 'children'> & { name: IconName };

export function Icon({ name, ...props }: IconProps) {
  const Glyph = glyphs[name];
  if (!('viewBox' in Glyph)) return <Glyph aria-hidden="true" {...props} />;
  const dimensions = 'size' in Glyph ? { width: Glyph.size, height: Glyph.size } : {};
  const lineStyle =
    'strokeWidth' in Glyph || name.startsWith('chat-') || name.startsWith('lucide-')
      ? {
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 'strokeWidth' in Glyph ? Glyph.strokeWidth : 2,
          strokeLinecap: 'round' as const,
          strokeLinejoin: 'round' as const,
        }
      : {};
  return (
    <svg viewBox={Glyph.viewBox} aria-hidden="true" {...dimensions} {...lineStyle} {...props}>
      {Glyph.content}
    </svg>
  );
}
