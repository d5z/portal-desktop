import { messages, t } from '../../locales/work';
import { listSeparator, localeTag } from '../../../shared/i18n';
import { useId, useState } from 'react';
import type { WorkItem } from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import { WorkChoiceList, WorkPopover } from '../components/picker';
import styles from '../components/properties.module.scss';

// Labels are stored as user text. Recognize both spellings without renaming them.
const tagColors = new Map<string, string>();
for (const [names, color] of [
  [messages.personal, '#78a18b'],
  [messages.shopping, '#c5a26c'],
  [messages.photography, '#8d86b7'],
  [messages.product, '#8b92bd'],
  [messages.development, '#729ab7'],
  [messages.testing, '#b69b72'],
  [messages.design, '#b18aa6'],
  [messages.travel, '#719d98'],
  [messages.documentation, '#9697a6'],
] as const) {
  for (const name of Object.values(names)) tagColors.set(name, color);
}

export function WorkLabelMark({ name }: { name: string }) {
  return (
    <i
      className={styles.tagDot}
      aria-hidden="true"
      style={{ backgroundColor: tagColors.get(name) }}
    />
  );
}

export function WorkLabelChips({ labels }: { labels: readonly string[] }) {
  return (
    <>
      <span className={styles.tags}>
        {labels.slice(0, 2).map((name) => (
          <span key={name}>
            <WorkLabelMark name={name} />
            {name}
          </span>
        ))}
      </span>
      {labels.length > 2 && <small>+{labels.length - 2}</small>}
    </>
  );
}

type LabelChoicesProps = {
  items: readonly Pick<WorkItem, 'labels'>[];
  labels?: readonly string[];
  onSelect: (name: string, next: string[]) => void;
};

export function WorkTaskLabelChoices({
  items,
  labels,
  onSelect,
  busy,
  autoFocus,
}: LabelChoicesProps & {
  busy?: boolean;
  autoFocus?: boolean;
}) {
  const selected = new Set(labels);
  const names = new Set(items.flatMap((item) => item.labels));
  const available = [...names]
    .filter((name) => name && !selected.has(name))
    .sort((a, b) => a.localeCompare(b, localeTag));
  const atLimit = selected.size >= 20;
  return (
    <>
      <WorkChoiceList
        label={t('labels')}
        searchLabel={t('searchOrCreateALabel')}
        multiple={labels !== undefined}
        selected={labels}
        busy={busy}
        autoFocus={autoFocus}
        clearSearchOnSelect={labels !== undefined}
        options={[...selected, ...available].map((name) => ({
          value: name,
          label: name,
          icon: <WorkLabelMark name={name} />,
          disabled: atLimit && !selected.has(name),
        }))}
        createOption={(name) =>
          !atLimit && name.length <= 40 && !names.has(name) && !selected.has(name)
            ? {
                value: name,
                label: t('createName', { name }),
                icon: <WorkIcon name="add" width="14" />,
              }
            : undefined
        }
        onSelect={(name) => {
          if (selected.has(name)) selected.delete(name);
          else selected.add(name);
          onSelect(name, [...selected]);
        }}
      />
      {atLimit && <p className={styles.context}>{t('labelLimit')}</p>}
    </>
  );
}

export function WorkTaskLabelPicker({
  items,
  labels,
  onSelect,
  label,
  className,
  disabled,
}: LabelChoicesProps & {
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const description = labels?.length ? labels.join(listSeparator) : undefined;
  return (
    <>
      <WorkButton
        compact
        className={className}
        disabled={disabled}
        icon={labels?.length ? undefined : 'tag'}
        aria-label={label}
        aria-description={description}
        title={description || label}
        aria-haspopup="dialog"
        aria-expanded={open}
        popoverTarget={id}
      >
        {labels?.length ? <WorkLabelChips labels={labels} /> : <span>{label}</span>}
      </WorkButton>
      <WorkPopover
        id={id}
        label={label}
        width={240}
        className={styles.editor}
        onOpenChange={setOpen}
      >
        {open && (
          <WorkTaskLabelChoices
            items={items}
            labels={labels}
            onSelect={(name, next) => {
              if (!labels) document.getElementById(id)?.hidePopover();
              onSelect(name, next);
            }}
          />
        )}
      </WorkPopover>
    </>
  );
}
