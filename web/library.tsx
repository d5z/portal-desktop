import { useEffect, useState } from 'react';
import { BeingLibrary } from '../desktop/renderer/home/components/home-library';
import { homeRecentFiles } from '../desktop/renderer/shared/models/home-recent-files';
import type { HomeState } from '../desktop/shared/home/api';
import type { WebConnection } from './connection';
import { appIdentity, fileBlob, listFiles, readFile, type WorkspaceOwner } from './home';
import { t } from './locales';

export default function WebLibrary({
  connection,
  active,
  onConnect,
}: {
  connection: WebConnection;
  active: boolean;
  onConnect(): void;
}) {
  const [session] = useState(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let owner: WorkspaceOwner | undefined;
    let failure = '';
    let initial = true;
    async function state(): Promise<HomeState> {
      try {
        const current = await appIdentity(connection, signal);
        if (!current.being?.id) throw Error(t('homeMismatch'));
        owner = current;
        return {
          authenticated: true,
          authenticating: false,
          viewer: 'closed',
          binding: 'matched',
          lifecycle: owner.lifecycle,
          username: JSON.stringify([current.user.id, current.being.id]),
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
        const expected = owner;
        const listing = await listFiles(connection, path, signal);
        const after = await appIdentity(connection, signal);
        if (owner !== expected) throw Error(t('homeMismatch'));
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
  return <BeingLibrary active={active} api={session.api} onConnect={onConnect} />;
}
