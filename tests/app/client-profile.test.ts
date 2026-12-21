import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clientUserData, rememberClientProfile } from '../../desktop/main/app/profile';

describe('client profile compatibility', () => {
  const appData = path.resolve('fixture-app-data');
  const legacy = path.join(appData, 'Beings');
  const current = path.join(appData, 'portal-desktop');

  it('keeps an explicit isolated profile for tests and development', () => {
    const exists = vi.fn();
    expect(clientUserData('C:\\Users\\fixture\\AppData\\Roaming', '.\\profile', exists)).toBe(
      path.resolve('.\\profile'),
    );
    const unavailable = vi.fn(() => {
      throw new Error("Failed to get 'appData' path");
    });
    expect(clientUserData(unavailable, '.\\profile', exists)).toBe(path.resolve('.\\profile'));
    expect(unavailable).not.toHaveBeenCalled();
    expect(() => clientUserData(unavailable)).toThrow("Failed to get 'appData' path");
    expect(exists).not.toHaveBeenCalled();
  });

  it('prefers the current profile once it has its own connection', () => {
    const exists = (file: unknown) => path.basename(String(file)) === 'connection.json';
    expect(clientUserData(appData, undefined, exists)).toBe(current);
  });

  it.each([
    'chat-scene.json',
    'chat-sessions.json',
    'home-session.json.desktop-login',
    'client-install.json',
    'connection.json',
  ])('keeps a Beings profile with %s when the new directory is empty', (file) => {
    const exists = (p: unknown) => p === path.join(legacy, file);
    expect(clientUserData(appData, undefined, exists)).toBe(legacy);
  });

  it('defaults to portal-desktop on a fresh install', () => {
    expect(clientUserData(appData, undefined, () => false)).toBe(current);
  });

  it.each(['home-session.json', 'home-session.json.desktop-login', 'chat-scene.json'])(
    'keeps the current profile with %s even when only Beings has named rooms',
    (file) => {
      const files = new Set([path.join(legacy, 'chat-sessions.json'), path.join(current, file)]);
      expect(clientUserData(appData, undefined, (p) => files.has(String(p)))).toBe(current);
    },
  );

  it.each([false, true])('uses the same Home files as login (dev=%s)', async (dev) => {
    vi.resetModules();
    vi.stubGlobal('PORTAL_DESKTOP_HOME_DEV', dev);
    try {
      const { clientUserData: select } = await import('../../desktop/main/app/profile');
      const home = dev ? 'home-session-dev.json' : 'home-session.json';
      const other = dev ? 'home-session.json' : 'home-session-dev.json';
      for (const suffix of ['', '.desktop-login']) {
        const files = new Set([path.join(legacy, other + suffix)]);
        expect(select(appData, undefined, (p) => files.has(String(p)))).toBe(current);
        files.add(path.join(legacy, home + suffix));
        expect(select(appData, undefined, (p) => files.has(String(p)))).toBe(legacy);
      }
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it.each([
    ['Beings', 'connection.json'],
    ['portal-desktop', 'connection.json'],
    ['Beings', 'client-install.json'],
  ])('keeps the 0.1.21 profile %s after removing %s', async (name, file) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'client-profile-'));
    const selected = path.join(root, name);
    const other = path.join(root, name === 'Beings' ? 'portal-desktop' : 'Beings');
    try {
      await mkdir(other);
      await mkdir(selected);
      await writeFile(path.join(other, 'chat-sessions.json'), '{}');
      const signal = path.join(selected, file);
      await writeFile(signal, '{}');
      expect(clientUserData(root)).toBe(selected);
      await rememberClientProfile(selected);
      await rm(signal);
      await writeFile(path.join(other, 'connection.json'), '{}');
      expect(clientUserData(root)).toBe(selected);
      await rememberClientProfile(selected);
      expect(clientUserData(root, other)).toBe(other);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
