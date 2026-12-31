import { t } from '../locales/updates';
import { sendDesktopEvent } from '../app/events';
import { clientVersion } from '../app/branding';
import { net, type BrowserWindow } from 'electron';
import type { UpdateActivity } from '../../shared/host/system';
import { type ClientErrorLog } from '../app/error-log';
import type { RegisterHandler } from '../app/ipc';
import type { Exclusive } from '../app/mutations';
import { isPackagedClient } from '../app/resources';
import { UpdateChecker } from './checker';
import { stageInstaller } from './manual-installer';
export function registerDesktopUpdates(options: {
  handle: RegisterHandler;
  exclusive: Exclusive;
  directory: string;
  errorLog: ClientErrorLog;
  window(): BrowserWindow | null;
  isQuitting(): boolean;
  shutdown(target: string, handoff?: () => Promise<void>): Promise<void>;
}) {
  const { handle, exclusive, directory, errorLog, window: getWindow, isQuitting } = options;
  const updates = new UpdateChecker(
    clientVersion(),
    net.fetch.bind(net) as typeof fetch,
    (state) => {
      const window = getWindow();
      if (window && !window.isDestroyed())
        sendDesktopEvent(window.webContents, 'beings:update-state', state);
    },
    process.platform,
    process.arch,
    (error) => {
      errorLog.report('update-check', error);
    },
  );
  let updateDownload: { controller: AbortController; pending: Promise<void> } | undefined;
  let updateHandoff: Awaited<ReturnType<typeof stageInstaller>> | undefined;
  const downloadUpdate = async (controller: AbortController, expectedVersion?: string) => {
    let progressTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const state = updates.state.phase === 'available' ? updates.state : await updates.check();
      controller.signal.throwIfAborted();
      const source = updates.downloadSource;
      if (
        state !== updates.state ||
        state.phase !== 'available' ||
        !state.latestVersion ||
        (expectedVersion !== undefined && expectedVersion !== state.latestVersion) ||
        !source
      )
        throw new Error(t('nothingToDownload'));
      const version = state.latestVersion;
      updates.setActivity({ phase: 'metadata', version });
      getWindow()?.setProgressBar(2);
      let nextProgressAt = 0;
      let latest: Omit<UpdateActivity, 'version'>;
      const publishProgress = () => {
        progressTimer = undefined;
        if (controller.signal.aborted) return;
        const { phase, received, total } = latest;
        // Only received bytes start the throttle window, never metadata or zero.
        if (phase === 'downloading' && received) nextProgressAt = performance.now() + 200;
        updates.setActivity({ ...latest, version });
        getWindow()?.setProgressBar(
          phase === 'downloading' && total ? Math.min(1, (received || 0) / total) : 2,
        );
      };
      updateHandoff = await stageInstaller(
        directory,
        version,
        source,
        process.execPath,
        net.fetch.bind(net) as typeof fetch,
        {
          signal: controller.signal,
          onProgress: (progress) => {
            latest = progress;
            const delay = nextProgressAt - performance.now();
            if (
              progress.phase === 'downloading' &&
              progress.received &&
              progress.received !== progress.total &&
              delay > 0
            ) {
              // Flush the latest count even if the stream stalls before another chunk.
              progressTimer ??= setTimeout(publishProgress, delay);
              return;
            }
            clearTimeout(progressTimer);
            publishProgress();
          },
        },
      );
      if (!getWindow() || getWindow()!.isDestroyed() || isQuitting() || controller.signal.aborted) {
        await updateHandoff.discard();
        updateHandoff = undefined;
        updates.setActivity();
        return;
      }
      updates.setActivity({ phase: 'ready', version });
    } catch (error) {
      if (controller.signal.aborted) {
        updates.setActivity();
        return;
      }
      updates.failActivity();
      throw error;
    } finally {
      clearTimeout(progressTimer);
      getWindow()?.setProgressBar(-1);
    }
  };
  const installUpdate = async () => {
    const handoff = updateHandoff;
    const activity = updates.state.activity;
    if (!handoff || activity?.phase !== 'ready') throw new Error(t('installerPending'));
    updates.setActivity({ phase: 'installing', version: activity.version });
    try {
      await exclusive(async () => {
        if (isQuitting()) throw new Error(t('quitting'));
        await options.shutdown(activity.version, handoff);
        updateHandoff = undefined;
      });
    } catch (error) {
      updates.failActivity();
      throw error;
    }
  };
  handle('beings:check-updates', (channel) => updates.check(channel));
  handle('beings:download-update', async (expectedVersion) => {
    if (updateDownload || updateHandoff || updates.state.activity) return;
    if (!isPackagedClient()) throw new Error(t('developmentBuild'));
    const controller = new AbortController();
    updateDownload = { controller, pending: downloadUpdate(controller, expectedVersion) };
    try {
      await updateDownload.pending;
    } finally {
      updateDownload = undefined;
    }
  });
  handle('beings:install-update', installUpdate);
  handle('beings:cancel-update', () => {
    updateDownload?.controller.abort();
  });
  handle('beings:update-state', () => updates.state);
  // A normal quit loses the in-memory handoff. An installer shutdown must keep it.
  const discardPending = async () => {
    if (updates.state.activity?.phase === 'installing') return;
    updateDownload?.controller.abort();
    // Metadata has no files to release. Its abort check prevents staging later.
    if (updates.state.activity) await updateDownload?.pending;
    if (updateHandoff) {
      await updateHandoff.discard();
      updateHandoff = undefined;
      updates.setActivity();
    }
  };
  return { updates, discardPending };
}
