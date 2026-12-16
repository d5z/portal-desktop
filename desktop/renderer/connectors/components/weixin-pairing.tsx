import { localized, listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { createPortal } from 'react-dom';
import { Dialog } from '../../shared/components/dialog';
import { Icon } from '../../shared/icons/icon';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import type { HomeConnectorEnableState, HomeConnectorPreview } from '../../../shared/home/api';
import type {
  ConnectorContext,
  ConnectorResources,
  WeixinQR,
} from '../../../shared/home/connectors';
import { publicErrorMessage } from '../../../shared/errors';

const labels = localized((): Record<WeixinQR['state'], string> => ({
  waiting: t('scanWithWechatOnYourPhone'),
  scanned: t('scannedConfirmOnYourPhone'),
  needs_verification: t('pairingCodeHint'),
  connecting: t('preparingConnectionAndTools'),
  ready: t('scanConfirmedCheckingToolStatus'),
  expired: t('qrCodeExpiredReconnect'),
  cancelled: t('connectionCanceled'),
  failed: t('connectionFailedScanAgain'),
}));
export function WeixinPairing({
  resources,
  releaseId,
  initialPreview,
  onReady,
  onClose,
}: {
  resources: ConnectorResources;
  releaseId: string;
  initialPreview?: HomeConnectorPreview;
  onReady: (enable: HomeConnectorEnableState, context: ConnectorContext) => Promise<void>;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<HomeConnectorPreview>();
  const [qr, setQR] = useState<WeixinQR>();
  const [image, setImage] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true),
    committed = useRef(false),
    locked = useRef(false),
    cancelledIntent = useRef(false);
  const started = useRef(false);
  const intent = useRef<string | undefined>(undefined);
  const binding = useRef<ConnectorContext | undefined>(undefined);
  const controller = useRef(new AbortController());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const requestPath = () =>
    `/v1/me/kit-connector-enables/${encodeURIComponent(intent.current!)}/weixin-qr`;
  const cancel = () => {
    controller.current.abort();
    clearTimeout(timer.current);
    setCode('');
    if (!committed.current && !cancelledIntent.current && intent.current && binding.current) {
      cancelledIntent.current = true;
      void resources
        .request(
          binding.current,
          started.current
            ? requestPath()
            : `/v1/me/kit-connector-enables/${encodeURIComponent(intent.current)}/cancel`,
          started.current ? 'DELETE' : 'POST',
        )
        .catch(() => {});
    }
  };
  const start = useEffectEvent((value: HomeConnectorPreview) => submit(false, value));
  const stop = useEffectEvent(() => cancel());
  const hide = useEffectEvent(() => {
    if (document.hidden) {
      cancel();
      onClose();
    }
  });
  useEffect(() => {
    let cancelled = false;
    alive.current = true;
    controller.current = new AbortController();
    void (async () => {
      const next = await resources.context();
      if (cancelled) return;
      binding.current = next;
      const value =
        initialPreview && Date.parse(initialPreview.expires_at) > Date.now()
          ? initialPreview
          : await resources.request<HomeConnectorPreview>(
              next,
              `/v1/me/kit-releases/${encodeURIComponent(releaseId)}/connector-preview`,
              'POST',
              { method: 'custom_credential' },
            );
      if (cancelled) {
        void resources
          .request(
            next,
            `/v1/me/kit-connector-enables/${encodeURIComponent(value.id)}/cancel`,
            'POST',
          )
          .catch(() => {});
        return;
      }
      intent.current = value.id;
      cancelledIntent.current = false;
      setPreview(value);
      if (!value.requires_adoption) await start(value);
    })().catch((e) => {
      if (!cancelled) setError(publicErrorMessage(e, t('couldntPrepareTheWechatConnection')));
    });
    document.addEventListener('visibilitychange', hide);
    return () => {
      cancelled = true;
      alive.current = false;
      stop();
      document.removeEventListener('visibilitychange', hide);
    };
  }, [resources, releaseId, initialPreview]);
  const consume = async (value: WeixinQR, creating = false) => {
    if (!alive.current || controller.current.signal.aborted) return;
    clearTimeout(timer.current);
    const enable = value.enable;
    if (enable && (enable.id !== intent.current || enable.release_id !== releaseId))
      throw new Error(t('connectionDoesntMatchTheCurrentApp'));
    const awaitingScan = value.state === 'waiting' || value.state === 'scanned';
    if (creating && awaitingScan && !value.qr_content) throw new Error(t('missingQrCode'));
    if (value.qr_content && awaitingScan) {
      try {
        const matrix = qrcode(0, 'M');
        matrix.addData(value.qr_content, 'Byte');
        matrix.make();
        setImage(matrix.createDataURL(5, 20));
      } catch {
        throw new Error(t('theAppCouldntEncodeTheQr'));
      }
    } else if (value.state !== 'waiting' && value.state !== 'scanned') setImage('');
    setQR(value);
    setError('');
    if (enable?.status === 'ready') {
      if (!enable.connection_id || !enable.installation_id)
        throw new Error(t('connectionReadyButTheServerReturned'));
      committed.current = true;
      clearTimeout(timer.current);
      setImage('');
      setCode('');
      await onReady(enable, binding.current!);
      return;
    }
    if (enable && ['failed', 'expired', 'cancelled', 'needs_auth'].includes(enable.status)) {
      setQR({ ...value, state: 'failed' });
      setImage('');
      return;
    }
    if (['expired', 'cancelled', 'failed'].includes(value.state)) {
      setImage('');
      return;
    }
    if (
      !['connecting', 'ready'].includes(value.state) &&
      Date.parse(value.expires_at) <= Date.now()
    ) {
      setQR({ ...value, state: 'expired' });
      setImage('');
      return;
    }
    if (value.state === 'needs_verification') {
      timer.current = setTimeout(
        () => {
          setCode('');
          setQR({ ...value, state: 'expired' });
          setImage('');
        },
        Math.max(0, Date.parse(value.expires_at) - Date.now()),
      );
    } else {
      timer.current = setTimeout(() => void advance(value), 1500);
    }
  };
  const advance = async (previous: WeixinQR) => {
    if (!alive.current || locked.current) return;
    locked.current = true;
    try {
      const current = await resources.context();
      if (
        current.session !== binding.current?.session ||
        current.endpoint !== binding.current?.endpoint
      ) {
        cancel();
        onClose();
        return;
      }
      const next =
        previous.enable && (previous.state === 'connecting' || previous.state === 'ready')
          ? {
              ...previous,
              enable: await resources.request<HomeConnectorEnableState>(
                binding.current!,
                `/v1/me/kit-connector-enables/${encodeURIComponent(intent.current!)}/advance`,
                'POST',
                undefined,
                controller.current.signal,
              ),
            }
          : await resources.request<WeixinQR>(
              binding.current!,
              requestPath() + '/advance',
              'POST',
              undefined,
              controller.current.signal,
            );
      await consume(next);
    } catch (e) {
      if (alive.current && !controller.current.signal.aborted)
        setError(publicErrorMessage(e, t('couldntRefreshScanStatusTryAgain')));
    } finally {
      locked.current = false;
    }
  };
  const resume = async () => {
    if (!binding.current || locked.current) return;
    if (qr && !committed.current && qr.state !== 'needs_verification') {
      setError('');
      await advance(qr);
      return;
    }
    locked.current = true;
    setError('');
    clearTimeout(timer.current);
    try {
      await consume(
        await resources.request<WeixinQR>(
          binding.current,
          requestPath(),
          'GET',
          undefined,
          controller.current.signal,
        ),
      );
    } catch (e) {
      if (alive.current && !controller.current.signal.aborted)
        setError(publicErrorMessage(e, t('couldntResumeTheScanSessionReconnect')));
    } finally {
      locked.current = false;
    }
  };
  const submit = async (verify: boolean, currentPreview = preview) => {
    const context = binding.current;
    if (
      locked.current ||
      !context ||
      !currentPreview ||
      (verify && qr?.state !== 'needs_verification')
    )
      return;
    locked.current = true;
    setBusy(true);
    setError('');
    clearTimeout(timer.current);
    const submittedCode = code;
    setCode('');
    const recovering = !verify && started.current;
    try {
      if (!verify && Date.parse(currentPreview.expires_at) <= Date.now())
        throw new Error(t('previewExpired'));
      started.current = true;
      await consume(
        await resources.request<WeixinQR>(
          context,
          requestPath() + (verify ? '/verify' : ''),
          recovering ? 'GET' : 'POST',
          recovering
            ? undefined
            : verify
              ? { code: submittedCode }
              : { adopt: currentPreview.requires_adoption },
          controller.current.signal,
        ),
        !verify && !recovering,
      );
    } catch (e) {
      if (alive.current && !controller.current.signal.aborted) {
        const status = e instanceof Error && 'status' in e ? e.status : undefined;
        const step = verify
          ? t('couldntVerifyTheWechatPairingCode')
          : recovering
            ? t('couldntReadWechatScanStatus')
            : t('couldntGetTheWechatQrCode');
        setError(`${step} · ${publicErrorMessage(e, t('tryAgain'))}`);
        if (!verify && !recovering && [400, 401, 403, 404, 405, 422].includes(Number(status))) {
          started.current = false;
        } else if (!verify && !recovering && typeof status === 'number' && status >= 500) {
          try {
            await consume(
              await resources.request<WeixinQR>(
                context,
                requestPath(),
                'GET',
                undefined,
                controller.current.signal,
              ),
            );
          } catch {
            /* Keep the explicit error; never repeat a possibly accepted start automatically. */
          }
        }
      }
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const close = () => {
    cancel();
    onClose();
  };
  const requiresConfirmation = preview?.requires_adoption && !started.current && !qr;
  return createPortal(
    <Dialog
      open
      className="connector-weixin-dialog"
      aria-labelledby="connector-weixin-title"
      onClose={close}
    >
      <div className="dialog-heading">
        <h2 id="connector-weixin-title">{t('scanToConnectWechat')}</h2>
        <button
          className="icon-button"
          type="button"
          aria-label={t('closeQrCodeDialog')}
          onClick={close}
        >
          <Icon name="chat-close" />
        </button>
      </div>
      <div className="dialog-body connector-weixin-body">
        {!qr && !error && !requiresConfirmation && <p role="status">{t('gettingQrCode')}</p>}
        {requiresConfirmation && <p>{t('takingOverDisablesTheOldTool')}</p>}
        {qr && <p role="status">{labels()[qr.state]}</p>}
        {preview && <p>{t('autoRepliesOnConnect')}</p>}
        {image && (
          <img className="connector-weixin-qr" src={image} alt={t('wechatBotPairingQrCode')} />
        )}
        {preview && (
          <details
            className="connector-weixin-permissions"
            open={requiresConfirmation || undefined}
          >
            <summary>{t('permissionsAndToolAccess')}</summary>
            <p>
              {t('readOnlyToolsEnabledInitially')}
              {preview.read_actions.join(listSeparator) || t('none')}
            </p>
            <p>{t('homeRetrievesMessagesAndSendsText')}</p>
            <p>
              {t('writeToolsHelp')}
              {preview.write_actions
                .filter((action) => action !== 'weixin_bot.send_message')
                .join(listSeparator) || t('none')}
            </p>
            <p>
              {t('thirdPartyPermissions')}
              {preview.scopes.join(listSeparator) || t('noAdditionalPermissions')}
            </p>
            {preview.permission_notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </details>
        )}
        {qr?.state === 'needs_verification' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(true);
            }}
          >
            <label className="connector-field">
              {t('phonePairingCode')}
              <input
                type="password"
                autoComplete="off"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={busy}
              />
            </label>
            <div className="connector-action-row">
              <button className="primary" disabled={busy || !code.trim()} type="submit">
                {t('confirmPairingCode')}
              </button>
            </div>
          </form>
        )}
        {qr?.error_code && <p role="alert">{qr.error_code}</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="dialog-footer connector-action-row">
        <button type="button" onClick={close}>
          {committed.current ? commonText('close') : t('cancelConnection')}
        </button>
        {requiresConfirmation && (
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => void submit(false)}
          >
            {t('acceptTakeoverAndScan')}
          </button>
        )}
        {error && preview && !requiresConfirmation && !started.current && (
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => void submit(false)}
          >
            {t('retryQrCode')}
          </button>
        )}
        {error &&
          started.current &&
          intent.current &&
          (!qr || !['expired', 'cancelled', 'failed'].includes(qr.state) || committed.current) && (
            <button type="button" disabled={busy} onClick={() => void resume()}>
              {t('retryStatusUpdate')}
            </button>
          )}
      </div>
    </Dialog>,
    document.body,
  );
}
