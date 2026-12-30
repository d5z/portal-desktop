import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import type { TownModel } from '../models/town';
import { useModel } from '../../shared/hooks/use-model';
import { SettingsSurface, SettingsField } from '../../shared/components/settings-surface';
import { NavigationControls } from '../../shared/components/navigation-controls';
import { townPairPrompt } from '../../../shared/town/pair-code';
export function TownAuth({
  model,
  embedded = false,
  inline = false,
  pairPrompt = townPairPrompt(),
  returnToSettings = false,
  onReturnToSettings = () => {},
  onDismissSettingsRoute = () => {},
}: {
  model: TownModel;
  embedded?: boolean;
  inline?: boolean;
  pairPrompt?: string;
  returnToSettings?: boolean;
  onReturnToSettings?: () => void;
  onDismissSettingsRoute?: () => void;
}) {
  const town = useModel(model);
  const restoring = town.pairing.restoring;
  const summary = inline && town.pairing.configured && !town.pairing.open;
  const close = async (back: boolean) => {
    await town.pairing.close();
    if (town.pairing.open) return;
    if (back) onReturnToSettings();
    else onDismissSettingsRoute();
  };

  return (
    <SettingsSurface
      embedded={embedded}
      className={inline ? 'settings-inline-form' : undefined}
      open={inline || town.pairing.open}
      busy={town.pairing.busy && !town.pairing.autoPairId}
      onClose={() => void close(false)}
      id="town-auth-dialog"
    >
      <form
        id="town-auth-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (town.pairing.manual) void town.pairing.saveToken(false, true);
          else void town.pairing.autoPair();
        }}
      >
        {!embedded && (
          <div className="dialog-heading">
            <div className="dialog-heading-main">
              <h2>{t('connectBeingsTown')}</h2>
              <NavigationControls
                back={
                  returnToSettings && (!town.pairing.busy || Boolean(town.pairing.autoPairId))
                    ? () => void close(true)
                    : undefined
                }
              />
            </div>
            <button
              type="button"
              id="close-town-auth"
              className="close"
              aria-label={t('closeTownConnection')}
              disabled={town.pairing.busy && !town.pairing.autoPairId}
              onClick={() => void close(false)}
            ></button>
          </div>
        )}
        <div className="dialog-body">
          <p id="town-auth-error" className="form-error" role="alert">
            {town.pairing.error}
          </p>
          {!restoring && !summary && (
            <>
              <p className="connection-description">
                {town.pairing.loading
                  ? t('loadingConnectionDetails')
                  : town.pairing.manual
                    ? t('enterYourTownIdOrBeing')
                    : t('aPairingRequestWillBeSent', { authChatBeing: town.pairing.chatBeing })}
              </p>
              {!town.pairing.loading && !town.pairing.manual && (
                <p className="field-help">{t('noNeedToCopyTheCode')}</p>
              )}
              <div hidden={!town.pairing.manual}>
                <SettingsField label={t('townIdOrBeingName')} htmlFor="town-being">
                  <input
                    id="town-being"
                    autoComplete="username"
                    spellCheck={false}
                    maxLength={64}
                    placeholder={t('forExampleTPx4dutOrWeiguo')}
                    value={town.pairing.being}
                    disabled={town.pairing.busy}
                    onChange={(event) => {
                      town.pairing.being = event.target.value;
                      town.changed();
                    }}
                  />
                </SettingsField>
                <SettingsField
                  label={t('pairingCode')}
                  htmlFor="town-pair-code"
                  description={
                    !town.pairing.chatBeing
                      ? t('connectToBeingChatForAutomatic')
                      : t('youCanAlsoSendTheRequest')
                  }
                >
                  <input
                    id="town-pair-code"
                    type="password"
                    autoComplete="one-time-code"
                    spellCheck={false}
                    maxLength={6}
                    placeholder={t('label6LettersOrDigits')}
                    value={town.pairing.pairCode}
                    disabled={town.pairing.busy}
                    onChange={(event) => {
                      town.pairing.pairCode = event.target.value;
                      town.changed();
                    }}
                  />
                </SettingsField>
                <details className="town-manual-prompt">
                  <summary>
                    <span>{t('pairingCodeRequest')}</span>
                    {embedded && <Icon name="chevron-right-20" />}
                  </summary>
                  <p>{pairPrompt}</p>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      void town.api.copyText(pairPrompt).catch((error) => town.toast(error))
                    }
                  >
                    {t('copyRequest')}
                  </button>
                </details>
              </div>
              <div className="town-pair-actions">
                <button
                  type="submit"
                  disabled={town.pairing.busy || town.pairing.loading}
                  className="primary"
                >
                  {town.pairing.autoPairId
                    ? commonText('connecting')
                    : town.pairing.manual
                      ? t('confirmPairing')
                      : t('connectTownAutomatically')}
                </button>
                {town.pairing.autoPairId && (
                  <button
                    id="cancel-town-pair"
                    type="button"
                    className="secondary"
                    onClick={() => void town.pairing.cancelAutoPair()}
                  >
                    {t('cancelAutomaticPairing')}
                  </button>
                )}
                {!town.pairing.loading && (
                  <button
                    id="town-pair-mode"
                    type="button"
                    className="text-button"
                    disabled={town.pairing.busy || (town.pairing.manual && !town.pairing.chatBeing)}
                    onClick={() => {
                      town.pairing.manual = !town.pairing.manual;
                      town.pairing.clearError();
                      town.changed();
                    }}
                  >
                    {town.pairing.manual ? t('pairAutomatically') : t('pairManually')}
                  </button>
                )}
              </div>

              <details className="town-advanced-auth">
                <summary>
                  <span>{t('advancedUseExistingTownCredentials')}</span>
                  {embedded && <Icon name="chevron-right-20" />}
                </summary>
                <SettingsField
                  label={t('townCredentials')}
                  htmlFor="town-token"
                  description={t('credentialHelp')}
                >
                  <input
                    id="town-token"
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      void town.pairing.saveToken(false);
                    }}
                    type="password"
                    autoComplete="off"
                    placeholder={t('townClientToken')}
                    value={town.pairing.token}
                    disabled={town.pairing.busy}
                    onChange={(event) => {
                      town.pairing.token = event.target.value;
                      town.changed();
                    }}
                  />
                </SettingsField>
                <button
                  type="button"
                  id="save-town-token"
                  className="secondary"
                  disabled={town.pairing.busy}
                  onClick={() => void town.pairing.saveToken(false)}
                >
                  {t('saveCredentials')}
                </button>
              </details>
            </>
          )}
          <div
            className="town-connection-state"
            hidden={!town.pairing.status && !town.pairing.configured}
          >
            <p id="town-auth-state" className="field-help" role="status" aria-live="polite">
              {town.pairing.status}
            </p>
            {town.canRetryRestore && (
              <button
                type="button"
                className="secondary"
                disabled={town.pairing.busy}
                onClick={() => void town.reconnect()}
              >
                {commonText('retry')}
              </button>
            )}
            {!restoring && summary && (
              <button
                type="button"
                className="secondary"
                disabled={town.pairing.busy}
                onClick={() => void town.pairing.show()}
              >
                {t('pairAgain')}
              </button>
            )}
            {town.pairing.canUnpair && (
              <button
                type="button"
                id="clear-town-token"
                className="text-button"
                disabled={town.pairing.busy || town.pairing.loading}
                onClick={() => void town.pairing.saveToken(true)}
              >
                {t('unpairThisDevice')}
              </button>
            )}
          </div>
        </div>
      </form>
    </SettingsSurface>
  );
}
