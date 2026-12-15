import type { WorkModelGroup } from '../../../shared/work/types';
import type { WorkModelSelection } from '../../../shared/work/domain';
import { t } from '../locales/common';

const optionKey = ({ provider, model }: WorkModelSelection) =>
  JSON.stringify([provider || '', model]);

export function ModelSelect({
  value,
  groups,
  onChange,
  disabled,
  label,
  defaultLabel,
  title,
}: {
  value?: WorkModelSelection | null;
  groups?: WorkModelGroup[];
  onChange(value: WorkModelSelection | null): void;
  disabled?: boolean;
  label: string;
  defaultLabel: string;
  title?: string;
}) {
  // Multiple saved endpoints can share a section while keeping distinct route IDs.
  const sections = new Map<string, { key: string; name: string }[]>();
  for (const group of groups ?? []) {
    if (!group.models.length) continue;
    const options = sections.get(group.name) ?? [];
    for (const model of group.models) {
      options.push({
        key: optionKey({ provider: group.id, model: model.id }),
        name: model.name || model.id,
      });
    }
    sections.set(group.name, options);
  }
  const group =
    value &&
    groups?.find((group) =>
      group.models.some(
        (model) =>
          model.id === value.model &&
          (group.id === (value.provider || '') ||
            (value.provider && model.savedProvider === value.provider)),
      ),
    );
  const selected = value
    ? optionKey({ provider: group?.id ?? value.provider, model: value.model })
    : '';
  return (
    <select
      aria-label={label}
      title={title}
      value={selected}
      disabled={disabled}
      onChange={(event) => {
        const key = event.target.value;
        if (!key) {
          onChange(null);
          return;
        }
        const [provider, model] = JSON.parse(key) as [string, string];
        onChange(provider ? { provider, model } : { model });
      }}
    >
      <option value="">{defaultLabel}</option>
      {value && !group && (
        <option value={selected}>
          {groups ? t('unavailablePlanModel', { model: value.model }) : value.model}
        </option>
      )}
      {[...sections].map(([name, options]) => (
        <optgroup key={name} label={name}>
          {options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
