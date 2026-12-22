import { Icon } from './icon';

const icons = {
  settings: 'menu-settings',
  help: 'menu-help',
  feedback: 'lucide-message-circle-question-mark',
  signOut: 'menu-sign-out',
} as const;

export function OptionsIcon({ action }: { action: keyof typeof icons }) {
  return <Icon name={icons[action]} className="options-icon" />;
}
