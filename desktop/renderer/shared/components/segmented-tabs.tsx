import type { ReactNode } from 'react';
import { navigateTabs } from '../lib/tab-navigation';

interface Segment<Value extends string | number> {
  value: Value;
  label: ReactNode;
  id?: string;
  controls?: string;
  disabled?: boolean;
  ariaLabel?: string;
  describedBy?: string;
  title?: string;
}

export function SegmentedTabs<Value extends string | number>({
  id,
  className,
  label,
  value,
  options,
  onChange,
  onReselect,
  choice = false,
  hidden,
}: {
  id?: string;
  className?: string;
  label: string;
  value: NoInfer<Value>;
  options: readonly Segment<Value>[];
  onChange: (value: Value) => void;
  onReselect?: (value: Value) => void;
  choice?: boolean;
  hidden?: boolean;
}) {
  const tabbable =
    options.find((option) => option.value === value && !option.disabled) ??
    options.find((option) => !option.disabled);
  return (
    <div
      id={id}
      className={className ? `ui-segments ${className}` : 'ui-segments'}
      role={choice ? 'radiogroup' : 'tablist'}
      aria-label={label}
      hidden={hidden || !options.length}
      onKeyDown={navigateTabs}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            id={option.id}
            type="button"
            role={choice ? 'radio' : 'tab'}
            aria-label={option.ariaLabel}
            aria-describedby={option.describedBy}
            title={option.title}
            aria-controls={option.controls}
            aria-selected={choice ? undefined : selected}
            aria-checked={choice ? selected : undefined}
            disabled={option.disabled}
            tabIndex={option === tabbable ? 0 : -1}
            onClick={() => {
              if (selected) onReselect?.(option.value);
              else onChange(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
