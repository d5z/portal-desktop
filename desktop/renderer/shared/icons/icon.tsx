import type { ComponentProps } from 'react';
import {
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FileText,
  Folder,
  GripVertical,
  Image,
  Kanban,
  Layers,
  LayoutGrid,
  List,
  ListRestart,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Minimize2,
  MessageCircle,
  MessageCircleQuestionMark,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Pencil,
  Plus,
  RefreshCw,
  Reply,
  RotateCcw,
  RotateCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash,
  Upload,
  UserRound,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { controlsGlyphs } from './controls-glyphs';
import { navigationGlyphs } from './navigation-glyphs';
import { contentGlyphs } from './content-glyphs';

// Keep the client's semantic names stable when switching icon providers.
const glyphs = {
  ...controlsGlyphs,
  ...navigationGlyphs,
  ...contentGlyphs,
  'chat-agent': UserRound,
  'chat-json': Braces,
  'chat-busy': LoaderCircle,
  'chat-check': Check,
  'chat-chevron-down': ChevronDown,
  'chat-chevron-right': ChevronRight,
  'chat-clock': Clock,
  'chat-close': X,
  'chat-copy': Copy,
  'chat-download': Download,
  'chat-edit': Pencil,
  'chat-reply': Reply,
  'panel-right-open': PanelRightOpen,
  'panel-right-close': PanelRightClose,
  'chat-error': CircleAlert,
  'chat-external-link': ExternalLink,
  'chat-file': FileText,
  'chat-flash': Zap,
  'chat-grip': GripVertical,
  'chat-image': Image,
  'chat-more': Ellipsis,
  'chat-pause': Pause,
  'chat-plus': Plus,
  'chat-retry': RotateCw,
  'chat-screen': Monitor,
  'chat-spark': Sparkles,
  'chat-upload': Upload,
  'chat-wrench': Wrench,
  'lucide-folder': Folder,
  'lucide-kanban': Kanban,
  'lucide-layers': Layers,
  'lucide-layout-grid': LayoutGrid,
  'lucide-list': List,
  'lucide-list-restart': ListRestart,
  'lucide-lock-keyhole': LockKeyhole,
  'lucide-rotate-ccw': RotateCcw,
  'lucide-maximize-2': Maximize2,
  'lucide-minimize-2': Minimize2,
  'lucide-message-circle': MessageCircle,
  'lucide-message-circle-question-mark': MessageCircleQuestionMark,
  'lucide-refresh-cw': RefreshCw,
  'lucide-search': Search,
  'lucide-shield-check': ShieldCheck,
  'lucide-sliders-horizontal': SlidersHorizontal,
  'lucide-sun': Sun,
  'lucide-trash': Trash,
} as const;

export type IconName = keyof typeof glyphs;
export type IconProps = Omit<ComponentProps<'svg'>, 'children'> & { name: IconName };

export function Icon({ name, ...props }: IconProps) {
  const Glyph = glyphs[name];
  if (!('viewBox' in Glyph)) return <Glyph aria-hidden="true" {...props} />;
  const lineStyle =
    name.startsWith('chat-') || name.startsWith('lucide-')
      ? {
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round' as const,
          strokeLinejoin: 'round' as const,
        }
      : {};
  return (
    <svg viewBox={Glyph.viewBox} aria-hidden="true" {...lineStyle} {...props}>
      {Glyph.content}
    </svg>
  );
}
