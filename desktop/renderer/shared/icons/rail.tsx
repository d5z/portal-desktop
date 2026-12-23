import { Icon } from './icon';

const paths = {
  more: 'M3.75 2.5H7.08333C7.77369 2.5 8.33333 3.05964 8.33333 3.75V7.08333C8.33333 7.77369 7.77369 8.33333 7.08333 8.33333H3.75C3.05964 8.33333 2.5 7.77369 2.5 7.08333V3.75C2.5 3.05964 3.05964 2.5 3.75 2.5Z M12.9167 2.5H16.25C16.9404 2.5 17.5 3.05964 17.5 3.75V7.08333C17.5 7.77369 16.9404 8.33333 16.25 8.33333H12.9167C12.2263 8.33333 11.6667 7.77369 11.6667 7.08333V3.75C11.6667 3.05964 12.2263 2.5 12.9167 2.5Z M3.75 11.6667H7.08333C7.77369 11.6667 8.33333 12.2263 8.33333 12.9167V16.25C8.33333 16.9404 7.77369 17.5 7.08333 17.5H3.75C3.05964 17.5 2.5 16.9404 2.5 16.25V12.9167C2.5 12.2263 3.05964 11.6667 3.75 11.6667Z M12.9167 11.6667H16.25C16.9404 11.6667 17.5 12.2263 17.5 12.9167V16.25C17.5 16.9404 16.9404 17.5 16.25 17.5H12.9167C12.2263 17.5 11.6667 16.9404 11.6667 16.25V12.9167C11.6667 12.2263 12.2263 11.6667 12.9167 11.6667Z',
  settings: 'M3.33333 7.5H16.6667M3.33333 12.5H16.6667',
};

export function RailIcon({ name }: { name: keyof typeof paths | 'chat' | 'work' | 'search' }) {
  if (name === 'chat' || name === 'work' || name === 'search') {
    return (
      <Icon name={`rail-${name}`} data-navigation-icon={`rail-${name}`} width="20" height="20" />
    );
  }
  return (
    <svg
      aria-hidden="true"
      data-navigation-icon={`rail-${name}`}
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path className="rail-icon-line" d={paths[name]} />
    </svg>
  );
}
