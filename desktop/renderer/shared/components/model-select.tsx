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
  const selected = value ? optionKey(value) : '';
  const hasSelection = groups?.some(
    (group) =>
      group.id === (value?.provider || '') &&
      group.models.some((model) => model.id === value?.model),
  );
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
      {value && !hasSelection && (
        <option value={selected}>
          {groups ? t('unavailablePlanModel', { model: value.model }) : value.model}
        </option>
      )}
      {groups
        ?.filter((group) => group.models.length)
        .map((group) => (
          <optgroup key={group.id} label={group.name}>
            {group.models.map((model) => {
              const key = optionKey({ provider: group.id, model: model.id });
              return (
                <option key={key} value={key}>
                  {model.name || model.id}
                </option>
              );
            })}
          </optgroup>
        ))}
    </select>
  );
}
