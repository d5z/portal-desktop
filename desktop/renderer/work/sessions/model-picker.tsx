import { t } from '../../locales/work';
import type { WorkModelSelection } from '../../../shared/work/domain';
import { ModelSelect } from '../../shared/components/model-select';
import { useExecutorModels } from '../hooks/use-executor-models';

export function WorkModelPicker({
  endpoint,
  executor,
  value,
  onChange,
  disabled,
}: {
  endpoint: string;
  executor: string;
  value?: WorkModelSelection | null;
  onChange: (value: WorkModelSelection | null) => void;
  disabled?: boolean;
}) {
  const { groups, failed } = useExecutorModels(endpoint, executor);
  const defaultLabel = failed
    ? t('modelListFailed')
    : groups
      ? t('defaultModel')
      : t('modelListLoading');
  return (
    <ModelSelect
      groups={groups}
      label={t('model')}
      defaultLabel={defaultLabel}
      title={executor === 'deepseek' ? t('deepseekModelNotice') : undefined}
      value={value}
      onChange={onChange}
      disabled={disabled}
    />
  );
}
