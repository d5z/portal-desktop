import { useId, useState } from 'react';
import { WorkIcon } from '../icons/work-icon';
import { t } from '../locales/common';
import styles from './work-question.module.scss';

export const answerLimit = 2000;

export function WorkAnswerField({
  options,
  descriptions,
  multiSelect,
  optionsOnly,
  label,
  value,
  onChange,
  onEnter,
  busy,
  readOnly,
}: {
  options: string[];
  descriptions?: string[];
  multiSelect?: boolean;
  optionsOnly?: boolean;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  busy: boolean;
  readOnly?: boolean;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const selected = multiSelect ? value.split('\n').filter(Boolean) : [value];
  const preset = !!value && selected.every((line) => options.includes(line));
  const editor = {
    'aria-label': label,
    maxLength: answerLimit,
    disabled: busy,
    readOnly,
    // A preset is already visible in the list. Open its full text only for editing.
    value: preset && !editing ? '' : value,
    placeholder: !options.length ? t('yourAnswer') : preset ? t('editReply') : t('orEnterYourOwn'),
    onFocus: () => setEditing(true),
  };
  return (
    <div
      className={styles.choices}
      role="group"
      aria-label={options.length ? t('answerOptions') : label}
    >
      {options.map((option, index) => {
        const checked = selected.includes(option);
        const description = descriptions?.[index];
        const detail = id + '-' + index;
        return (
          <button
            key={option}
            type="button"
            className={styles.option}
            disabled={busy || readOnly}
            aria-label={option}
            aria-describedby={description ? detail : undefined}
            aria-pressed={checked}
            onClick={() => {
              setEditing(false);
              if (!multiSelect) return onChange(option);
              const next = checked
                ? selected.filter((line) => line !== option)
                : [...selected, option];
              onChange(next.join('\n'));
            }}
          >
            <span
              className={styles.mark}
              data-multiple={multiSelect || undefined}
              aria-hidden="true"
            >
              {checked && <WorkIcon name="check" width="12" strokeWidth="2.5" />}
            </span>
            <span>
              {option}
              {description && <small id={detail}>{description}</small>}
            </span>
          </button>
        );
      })}
      {!optionsOnly && (
        <label className={styles.editor}>
          {!!options.length && <WorkIcon name="edit" width="15" aria-hidden="true" />}
          {onEnter ? (
            <input
              {...editor}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229 &&
                  value.trim() &&
                  !busy &&
                  !readOnly
                ) {
                  event.preventDefault();
                  onEnter();
                }
              }}
            />
          ) : (
            <textarea
              {...editor}
              rows={options.length ? 1 : 2}
              onChange={(event) => onChange(event.target.value)}
            />
          )}
        </label>
      )}
    </div>
  );
}
