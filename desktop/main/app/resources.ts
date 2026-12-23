import { app } from 'electron';
import path from 'node:path';

export function isPackagedClient() {
  // Renaming the development executable makes Electron report isPackaged even when it loads an app from an argument.
  return app.isPackaged && !process.defaultApp;
}

/** Native files live outside app.asar so child processes can open them. */
export function nativeResource(...parts: string[]) {
  return path.join(
    isPackagedClient() ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
    ...parts,
  );
}

export function bundledPnpmCLI() {
  const root = isPackagedClient()
    ? nativeResource('portal-runtime')
    : path.join(app.getAppPath(), 'node_modules');
  return path.join(root, 'pnpm/bin/pnpm.mjs');
}

export function macWindowModule(): {
  layoutWindowButtons(handle: Buffer): void;
  configureFloatingWindow(handle: Buffer): void;
  requestScreenCaptureAccess(): void;
} {
  return require(nativeResource('macos-window.node'));
}
