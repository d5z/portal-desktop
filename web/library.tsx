import { useEffect, useState } from 'react';
import { BeingLibrary } from '../desktop/renderer/home/components/home-library';
import { homeRecentFiles } from '../desktop/renderer/shared/models/home-recent-files';
import type { HomeState } from '../desktop/shared/home/api';
import type { WebConnection } from './connection';
import { fileBlob, identity, listFiles, readFile, type HomeIdentity } from './home';
import { t } from './locales';

export default function WebLibrary({
  connection,
  onConnect,
}: {
  connection: WebConnection;
  onConnect(): void;
}) {
  const [session] = useState(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let owner: HomeIdentity | undefined;
    let failure = '';
    let initial = true;
    async function state(): Promise<HomeState> {
      try {
        owner = await identity(connection, signal);
        return {
          authenticated: true,
          authenticating: false,
          viewer: 'closed',
          binding: 'matched',
          lifecycle: owner.lifecycle,
          username: JSON.stringify([owner.user.id, owner.being!.id]),
        };
      } catch (error) {
        owner = undefined;
        failure =
          error instanceof Error && error.message === t('homeMismatch')
            ? error.message
            : t('homeUnavailable');
        return { authenticated: false, authenticating: false, viewer: 'closed', error: failure };
      }
    }
    const files = {
      async list(path: string) {
        if (!initial && !owner) {
          const next = await state();
          signal.throwIfAborted();
          homeRecentFiles.setIdentity(next);
        }
        initial = false;
        if (!owner) throw Error(failure);
        if (owner.lifecycle && owner.lifecycle.filesystem !== 'enabled')
          throw Error(t('homeUnavailable'));
        const listing = await listFiles(path, signal);
        const after = await identity(connection, signal);
        if (after.user.id !== owner.user.id || after.being?.id !== owner.being?.id) {
          owner = undefined;
          homeRecentFiles.setIdentity({
            authenticated: false,
            authenticating: false,
            viewer: 'closed',
          });
          throw Error(t('homeMismatch'));
        }
        return listing;
      },
      async preview(path: string) {
        if (!owner) throw Error(t('homeMismatch'));
        return readFile(connection, path, signal, owner);
      },
      async download(path: string) {
        if (!owner) throw Error(t('homeMismatch'));
        const file = await fileBlob(connection, path, signal, owner, false);
        signal.throwIfAborted();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(file.blob);
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        return true;
      },
    };
    return { api: { state, files }, controller };
  });
  useEffect(
    () => () => {
      session.controller.abort();
      homeRecentFiles.setIdentity({
        authenticated: false,
        authenticating: false,
        viewer: 'closed',
      });
    },
    [session],
  );
  return <BeingLibrary api={session.api} onConnect={onConnect} />;
}
