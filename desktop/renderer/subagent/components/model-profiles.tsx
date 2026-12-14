import { useState } from 'react';
import type { SubagentProfile } from '../../../shared/subagent/tasks';
import { t } from '../../locales/portal';
import { Icon } from '../../shared/icons/icon';
import { t as commonText } from '../../shared/locales/common';
import {
  modelDraft,
  modelPatch,
  thinkingLabels,
  type ModelEditorTarget,
  type ModelPatch,
} from '../models/model-profiles';
import styles from './model-profiles.module.scss';

export function ModelProfiles({
  profiles,
  endpoint,
  busy,
  onOpen,
  onSave,
}: {
  profiles: SubagentProfile[];
  endpoint: string;
  busy: boolean;
  onOpen: (target: ModelEditorTarget) => void;
  onSave: (patch: ModelPatch) => void;
}) {
  const [removing, setRemoving] = useState('');
  return (
    <section className={styles.profiles} aria-label={t('verifiedModels')}>
      <header>
        <h3>{t('verifiedModels')}</h3>
        <button
          type="button"
          id="subagent-add-model"
          disabled={busy}
          onClick={() => onOpen({ action: 'add' })}
        >
          <Icon name="chat-plus" width={14} height={14} />
          {t('addModel')}
        </button>
      </header>
      {!profiles.length && <p className="model-empty">{t('noVerifiedModels')}</p>}
      <ul className={styles.list}>
        {profiles.map((profile) => {
          const { id, name, model, provider, selfHosted, isDefault, thinking } = profile;
          const route = selfHosted
            ? t('selfHosted')
            : provider === 'portal-custom'
              ? profile.base_url
              : provider;
          return (
            <li key={id} aria-label={name}>
              <div className={styles.summary}>
                <div className={styles.name}>
                  <strong>{name}</strong>
                  {isDefault && <span>{t('defaultModel')}</span>}
                </div>
                <ul className={styles.facts}>
                  {name !== model && <li>{model}</li>}
                  {route && <li>{route}</li>}
                  {thinkingLabels[thinking] && (
                    <li>{t('reasoningEffortValue', { value: thinkingLabels[thinking] })}</li>
                  )}
                </ul>
              </div>
              {removing === id && !isDefault ? (
                <div className={styles.confirm}>
                  <p>{t('removeModelConfirm', { name })}</p>
                  <button type="button" disabled={busy} onClick={() => setRemoving('')}>
                    {commonText('cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className={styles.danger}
                    onClick={() => {
                      onSave({ subagentProfile: { action: 'remove', id, endpoint } });
                      setRemoving('');
                    }}
                  >
                    {commonText('confirmDeletion')}
                  </button>
                </div>
              ) : (
                <div className={styles.actions}>
                  <button
                    type="button"
                    id={'subagent-edit-' + id}
                    disabled={busy}
                    onClick={() => onOpen({ action: 'edit', profile })}
                  >
                    {t('edit')}
                  </button>
                  {!isDefault && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onSave({
                            ...modelPatch(modelDraft(profile)),
                            subagentProfile: { action: 'default', id, name, endpoint },
                          })
                        }
                      >
                        {t('makeDefault')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className={styles.danger}
                        onClick={() => setRemoving(id)}
                      >
                        {t('remove')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
