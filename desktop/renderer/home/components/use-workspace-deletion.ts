import { useState, useEffect, useRef } from 'react';
import type { HomeAPI, HomeFileEntry, HomeState } from '../../../shared/home/api';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { t } from '../../locales/privacy';
import { t as common } from '../../shared/locales/common';
import { PrivacyError, privacyRequest } from '../services/privacy';
import { homeRecentFiles } from '../../shared/models/home-recent-files';
import type { HomeLibrary } from '../models/home-library';

export function useWorkspaceDeletion(
  api: Pick<HomeAPI, 'connectorResources'>,
  store: HomeLibrary,
  active: boolean,
  home?: HomeState,
) {
  const { confirm, cancel, dialog } = useConfirmation();
  const [deleting, setDeleting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const owner = useRef(0);
  // Hiding the retained tab cancels prompts, but an accepted deletion still updates its library.
  const visible = useRef(active);
  useEffect(() => {
    visible.current = active;
    if (!active) cancel();
  }, [active, cancel]);
  useEffect(() => {
    const version = owner.current;
    setFeedback('');
    setDeleting(false);
    return () => {
      owner.current = version + 1;
      cancel();
    };
  }, [cancel, home?.contextVersion, home?.binding, home?.lifecycle?.filesystem]);
  const remove = async (entry: HomeFileEntry) => {
    const context = home?.contextVersion;
    if (!context || deleting) return;
    const current = owner.current;
    const directory = entry.type === 'directory';
    const ask = (recursive: boolean) =>
      visible.current &&
      confirm({
        title: t('remove'),
        message: recursive ? t('recursive') : t('removeMessage'),
        detail: entry.path,
        buttons: [common('cancel'), t('remove')],
      });
    if (!home.canWriteFiles) {
      setFeedback(t('permission'));
      return;
    }
    if (!(await ask(false)) || current !== owner.current) return;
    setDeleting(true);
    setFeedback('');
    const send = (recursive: boolean) =>
      privacyRequest(
        api,
        context,
        directory ? 'delete_directory' : 'delete_file',
        directory ? { path: entry.path, recursive: String(recursive) } : { path: entry.path },
      );
    try {
      let result;
      try {
        result = await send(false);
      } catch (error) {
        if (!directory || !(error instanceof PrivacyError) || error.code !== 'directory_not_empty')
          throw error;
        if (current !== owner.current || !(await ask(true)) || current !== owner.current) return;
        result = await send(true);
      }
      if (current !== owner.current) return;
      homeRecentFiles.removeCloudPath(entry.path);
      store.closePreview();
      setFeedback(
        t(result.usage_refreshed === false ? 'usagePending' : 'removed', {
          count: result.deleted_count ?? 1,
        }),
      );
    } catch (error) {
      if (current === owner.current)
        setFeedback(error instanceof PrivacyError ? error.message : t('unknown'));
    } finally {
      if (current === owner.current) {
        setDeleting(false);
        await store.load();
      }
    }
  };
  return {
    dialog,
    feedback: deleting ? t('removing') : feedback,
    action: (entry: HomeFileEntry) =>
      !!api.connectorResources &&
      !!home?.contextVersion &&
      !deleting && {
        label: t('remove'),
        icon: 'lucide-trash' as const,
        run: () => void remove(entry),
      },
  };
}
